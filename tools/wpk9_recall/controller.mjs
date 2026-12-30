// A study can toggle only the observer for an otherwise unchanged seat.
// There is one independent state per playing seat. No live client involved.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {Worker} from '../wepoker9_worker.mjs'
import {balancedSeat} from '../wpk9_balance/controller.mjs'
import {engines} from '../wpk9_pool/controller.mjs'
import {memory} from '../wpk9_fusion/controller.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const binary=join(root,'build/wpk2_recall')
const folder=join(root,'versions/wpk9-v2/recall')
const weights=join(folder,'calibrated.wpm')
const check=(x,msg)=>{if(!x)throw Error(msg)}
let ready=false
export function reader(middle=false){
  const fit=JSON.parse(readFileSync(join(folder,'revised.json'),'utf8'))
  check(fit.weights===createHash('sha256').update(readFileSync(weights)).digest('hex'),
    'temporal mixture weights changed')
  const env={...Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined])),WPK9_CLOCKS_FILE:weights}
  if(middle)env.WPK9_MIDDLE_ONLY='1'
  if(!ready){
    // First launch may involve macOS checks. No cards are dealt during
    // setup. The update process still has the normal 250 ms limit.
    execFileSync(binary,[],{env:{WPK9_CLOCKS_FILE:weights},stdio:'ignore',timeout:8000})
    execFileSync(join(root,'build/wpk2_memory'),[],{env:{},stdio:'ignore',timeout:8000})
    ready=true
  }
  return new Worker({binary,env,timeoutMs:250})
}
function make(seat,table,history){
  check(/^(river|memory)[12]$/.test(table.id),'adaptive seats only')
  return balancedSeat(seat,table,history,table.cfg.river?'balance':'fusion',table.cfg.response)
}
export function lane(id){
  const table=engines(id),learned=reader(),original=memory(),medium=reader(true)
  let player
  return {
    primary:{decide:(q,l)=>player.decide(q,l)},
    session(mode,seat){
      check(!player&&['original','learned','medium'].includes(mode),'invalid comparison')
      const p=make(seat,table,{original,learned,medium}[mode])
      player=p
      let sequence=1
      return {observe(x){p.observe(x);sequence++},stats:p.stats,
        async decide({q,base,sequence:hand}){
          check(player===p&&q.seat===seat&&base.actor===seat&&hand===sequence,'invalid hand')
          return {action:base.action}
        },
        close(){player=null;p.close()}}
    },
    close(){player?.close();original.close();medium.close();learned.close();table.close()}}
}
export function seatPlayer(seat,id,shared=null){
  const jobs=shared??engines(id)
  check(jobs.id===id,'wrong policy')
  const state=reader()
  const p=make(seat,jobs,state)
  return {decide:p.decide,observe:p.observe,stats:p.stats,
    async analyze(q){
      const {action,actions,prob,initial,known,limited,route,iterations,fusion,
        balance,priorAction,balanceSkip,fallback}=await p.analyze(q)
      return {mode:id,history:'learned',action,actions,prob,initial,known,limited,route,iterations,
        fusion,balance,priorAction,balanceSkip,fallback}
    },
    close(){p.close();state.close();if(!shared)jobs.close()}}
}
