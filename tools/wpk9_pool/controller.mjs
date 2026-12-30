// The match host chooses one policy at the start of a session. The policies
// see only the active seat's current private cards and public observations.
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {Worker} from '../wepoker9_worker.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {assets,seatAgent} from '../wpk9_combined/controller.mjs'
import {memory,policies} from '../wpk9_fusion/controller.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {balancedSeat} from '../wpk9_balance/controller.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const version=join(root,'versions/wpk9-v2')
const file=k=>join(version,k)
const read=k=>JSON.parse(readFileSync(file(k),'utf8'))
const hash=k=>createHash('sha256').update(readFileSync(file(k))).digest('hex')
const check=(v,msg)=>{if(!v)throw Error(msg)}
const base='models/t7pd.wpk',first='sparring/both.wpk',second='pool/both2.wpk'
export const options=Object.freeze(['origin','fixed1','fixed2','memory1','memory2','river1','river2'])
export function settings(id){
  check(options.includes(id),'unknown population policy')
  const index=id==='origin'?0:Number(id.at(-1))
  return {model:[base,first,second][index],
    layer:['history/history.wph','pool/first.wph','pool/second.wph'][index],
    fixed:id.startsWith('fixed'),river:id.startsWith('river'),response:currentMode()}
}
function validated(id){
  const cfg=settings(id),snap=read('pool/snapshots.json')
  const prior=assets('full')
  check(snap.format==='wpk9-pool-snapshots-1'&&policies.includes(cfg.response),'invalid population snapshot')
  const expected=k=>k===base?loadRoom(0).spec.sha256:
    k===first?read('sparring/counter.json').files['both.wpk']:
    k==='history/history.wph'?prior.history:snap.files[k.slice('pool/'.length)]
  for(const k of [cfg.model,cfg.layer])check(expected(k)===hash(k),'different population weights')
  return {...cfg,pricing:prior.pricing}
}
export function engines(id){
  const cfg=validated(id)
  const env={...Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined])),
    WPK9_PREFLOP_FILE:file(cfg.model),WPK9_HISTORY_FILE:file(cfg.layer),
    WPK9_TABLE_FILE:file('table/table.wpt'),WPK9_TABLE_PRICING:JSON.stringify(cfg.pricing)}
  const decision=new Worker({binary:join(root,'build/wpk2_retry_fusion'),env,timeoutMs:2630})
  const tree=cfg.river?new Worker({binary:join(root,'build/wpk2_balance'),env,timeoutMs:2200}):null
  return {cfg,id,decision,tree,close(){decision.close();tree?.close()}}
}

function agent(seat,shared,reader){
  const {cfg,decision}=shared
  if(!cfg.fixed)return balancedSeat(seat,shared,reader,cfg.river?'balance':'fusion',cfg.response)
  // Keep every seat's history disabled for a matched comparison to its
  // own network. This is the same worker, with no conditional computation.
  return seatAgent(seat,{mode:'plain',request(q){
    return decision.request({...q,op:'fusion',policy:policies.indexOf(cfg.response),
      counts:Array.from({length:9},()=>Array(24).fill(0)),trust:Array(9).fill(0),completed:0})
  }})
}
let ready=false
function warm(){
  if(!ready){
    execFileSync(join(root,'build/wpk2_memory'),[],{env:{},timeout:2500,stdio:'ignore'})
    ready=true
  }
}
export function seatPlayer(seat,id,shared=null){
  warm()
  const jobs=shared??engines(id)
  check(jobs.id===id,'mismatched population lane')
  const reader=memory()
  const a=agent(seat,jobs,reader)
  return {decide:a.decide,observe:a.observe,stats:a.stats,
    async analyze(q){
      const {action,actions,prob,initial,known,limited,route,iterations,fusion,
        balance,priorAction,balanceSkip,fallback}=await a.analyze(q)
      return {mode:id,action,actions,prob,initial,known,limited,route,iterations,
        fusion,balance,priorAction,balanceSkip,fallback}
    },
    close(){
      a.close()
      reader.close()
      if(!shared)jobs.close()
    }}
}
export function players(ids){
  warm()
  const group=new Map(ids.map(id=>[id,engines(id)])),reader=memory()
  let current
  return {primary:{decide:(q,l)=>current.decide(q,l)},
    session(id,seat){
      check(!current&&group.has(id),'overlapping population sessions')
      const p=agent(seat,group.get(id),reader)
      current=p
      let sequence=1
      return {observe(x){p.observe(x);sequence++},stats:p.stats,
        async decide({q,base,sequence:expected}){
          check(current===p&&q.seat===seat&&base.actor===seat&&expected===sequence,'out of sequence')
          return {action:base.action}
        },
        close(){current=null;p.close()}}
    },
    close(){current?.close();reader.close();for(const w of group.values())w.close()}}
}
export function available(){return existsSync(file('pool/selected.json'))}
export function selected(kind){
  const x=read('pool/selected.json')
  check(['fixed','memory','river'].includes(kind)&&x.format==='wpk9-pool-selected-1'&&
    x.response===currentMode()&&x.weights===hash('pool/snapshots.json')&&
    x.plan===hash('pool/design.json')&&x.source===hash('../../tools/wpk9_pool/controller.mjs'),
    'invalid population choice')
  const id=x.ids[kind]
  check(options.includes(id)&&id.startsWith(kind),'wrong candidate type')
  return id
}
