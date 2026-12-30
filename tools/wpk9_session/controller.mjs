// A standalone optional runtime for anonymous sessions at a single
// synthetic table. Keep in lock-step with the pilot observer's public counts.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {observations} from '../wepoker9_stats.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const folder=join(root,'versions/wpk9-v2')
const check=(v,msg)=>{if(!v)throw Error(msg)}
const digest=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const clean=()=>Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
export const config=Object.freeze({room:0,weight:850,minHands:10,minObservations:7,decay:.976,
  baseBudget:1200,historyBudget:1000,baseTimeout:1550,historyTimeout:1150})

function blank(){return Array(24).fill(0)}
export function countEvents({button,bb,actions,live,saw_flop}){
  const events=Array.from(actions,({seat,street,action,pot,bet,call,to_call,can_raise})=>
    ({seat,street,action,pot,bet,call,to_call,can_raise}))
  check(bb===6,'different game')
  observations({button,bb,actions:events,live:Array.from(live),saw_flop})
  const now=Array.from({length:9},blank)
  let raised=false,limp=false
  for(const {seat,street,call,action,bet,pot} of events){
    const values=now[seat]
    const add=(j,v)=>{values[2*j]++;values[2*j+1]+=Number(v)}
    const r=action[0]==='r'
    const ratio=r?(Number(action.slice(1))-bet-call)/(pot+call):0
    if(!street){
      if(!values[0]){add(0,r||action==='c');add(1,r)}
      if(!raised&&!limp)add(2,r)
      if(raised&&call){add(3,action==='f');add(4,r)}
      if(r)add(5,ratio>=.97)
      if(action==='c')limp=true
      if(r)raised=true
    }else{
      if(!call)add(6,r)
      else{add(7,action==='f');add(8,r)}
      if(r){add(9,ratio>=.97);add(10,ratio<=.4);add(11,Math.min(1,ratio/2))}
    }
  }
  return now
}
export function engines(){
  const room=loadRoom(config.room)
  const layer=join(folder,'history/history.wph')
  const policy=JSON.parse(readFileSync(join(folder,'session/policy.json'),'utf8'))
  check(JSON.stringify(config)===JSON.stringify(policy.config)&&room.spec.sha256===policy.weights&&
    digest(layer)===policy.history,'invalid session artifacts')
  const common={...clean(),WPK9_PREFLOP_FILE:room.file}
  const base=new Worker({binary:room.binary,timeoutMs:config.baseTimeout,env:common})
  const extra=new Worker({binary:join(root,'build/wpk2_history'),timeoutMs:config.historyTimeout,
    env:{...common,WPK9_HISTORY_FILE:layer}})
  const primary=Object.freeze({
    async decide(q,legal){
      return base.decide({...q,budget_ms:Math.min(config.baseBudget,q.budget_ms)},legal)
    },
    async analyze(q){
      return base.request({...q,budget_ms:Math.min(config.baseBudget,q.budget_ms)})
    }
  })
  return {primary,extra,close(){base.close();extra.close()}}
}
function permitted(action,legal){
  if(!legal)return true
  if(action==='x')return legal.call===0
  if(action==='c'||action==='f')return legal.call>0
  return legal.raise&&/^r[1-9][0-9]*$/.test(action)&&
    +action.slice(1)>=legal.min&&+action.slice(1)<=legal.max
}

export function tracker(seat,worker,control='actual'){
  check(Number.isInteger(seat)&&seat>=0&&seat<9&&['actual','pooled','permuted'].includes(control),
        'invalid session seat or control')
  const memory=Array.from({length:9},blank)
  const counts={kind:'session',seat,hands:0,decisions:0,adjusted:0,changed:0,fallbacks:0,
    max_weight:config.weight/1000,reasons:{},signals:{}}
  let pending=false,closed=false
  const peers=memory.map((_,i)=>(seat+1+i)%9).slice(0,8)
  const evidence=opponent=>{
    if(control==='actual')return memory[opponent].slice()
    if(control==='permuted')return memory[peers[(peers.indexOf(opponent)+3)%8]].slice()
    return blank().map((_,j)=>peers.reduce((s,k)=>s+memory[k][j]/8,0))
  }
  return Object.freeze({
    observe(receipt){
      check(!pending&&!closed&&receipt.sequence===counts.hands+1,'invalid settlement order')
      const now=countEvents(receipt)
      for(const k of peers)for(let i=0;i<24;i++)
        memory[k][i]=config.decay*memory[k][i]+now[k][i]
      counts.hands++
    },
    async decide({q,base,sequence,legal}){
      check(!pending&&!closed&&sequence===counts.hands+1,'invalid decision order')
      const view=decisionInput(q)
      check(view.seat===seat&&roomOf(view)===0&&base.actor===seat&&permitted(base.action,legal)&&
        (!legal||base.call===legal.call),'unexpected session decision')
      counts.decisions++
      const keep=why=>{
        counts.reasons[why]=(counts.reasons[why]??0)+1
        return {action:base.action,prob:base.prob,adapted:false,reason:why}
      }
      const live=new Set(memory.map((_,k)=>k))
      for(const [k,a] of view.actions)if(a==='f')live.delete(k)
      check(live.delete(seat),'acting player folded')
      if(live.size!==1)return keep('multiway')
      const [opponent]=live
      if(!base.experiment?.adopted||base.limited||base.fallback)return keep('no_search')
      if(counts.hands<config.minHands||memory[opponent][0]<config.minObservations)return keep('early')
      delete view.continuation
      pending=true
      try{
        const response=await worker.request({...view,op:'duel',opponent,weight:config.weight,
          budget_ms:Math.min(config.historyBudget,view.budget_ms),counts:evidence(opponent)})
        const r=response
        check(r.actor===seat&&r.opponent===opponent&&r.call===base.call&&r.pot===base.pot&&
          JSON.stringify(r.actions)===JSON.stringify(base.actions)&&r.actions.includes(r.action)&&
          r.prob.length===r.actions.length&&r.prob.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
          Math.abs(r.prob.reduce((a,v)=>a+v,0)-1)<1e-6&&permitted(r.action,legal)&&
          r.accepted&&!r.limited,'inconsistent observed model')
        counts.adjusted++
        counts.changed+=Number(base.action!==r.action)
        const group=r.field>.75?'field':r.field<.25?'learned':'mixed'
        counts.signals[group]=(counts.signals[group]??0)+1
        return {action:r.action,prob:r.prob,adapted:true,opponent,field:r.field,samples:r.samples}
      }catch(e){
        counts.fallbacks++
        const fallback=e.message==='timeout'?'timeout':'history_failed'
        return {...keep(fallback),fallback}
      }finally{pending=false}
    },
    stats(){return structuredClone(counts)},
    close(){closed=true}
  })
}
