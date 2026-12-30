// The original single-rival controller handles heads-up decisions unchanged.
// When two to five rivals are still live we issue at most one further search,
// with a separate public observation vector for each of those seats.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {config,countEvents,engines as original,tracker} from '../wpk9_session/controller.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const ensure=(v,msg)=>{if(!v)throw Error(msg)}
const all=Array.from({length:9},(_,i)=>i)
export function engines(){
  const core=original()
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(root,'versions/wpk9-v2/history/history.wph')
  const field=new Worker({binary:join(root,'build/wpk2_field'),timeoutMs:config.historyTimeout,env})
  return {primary:core.primary,extra:core.extra,field,close(){core.close();field.close()}}
}
export function createAgent(seat,workers,kind='both'){
  ensure(Number.isInteger(seat)&&all.includes(seat)&&['both','multi','zero'].includes(kind),
         'invalid multiway settings')
  const memory=all.map(()=>Array(24).fill(0))
  const solo=kind==='multi'?null:tracker(seat,workers.extra)
  let pending=false,closed=false
  const w=kind==='zero'?0:config.weight
  const stats={kind:'field',seat,decisions:0,hands:0,adjusted:0,changed:0,fallbacks:0,
    max_weight:w/1000,reasons:{},signals:{}}
  const add=(map,name)=>{map[name]=(map[name]??0)+1}
  return Object.freeze({
    observe(receipt){
      ensure(!closed&&!pending&&receipt.sequence===stats.hands+1,'invalid settlement order')
      const events=countEvents(receipt)
      solo?.observe(receipt)
      for(const i of all)if(i!==seat)for(let j=0;j<24;j++)
        memory[i][j]=memory[i][j]*config.decay+events[i][j]
      stats.hands++
    },
    async decide(input){
      ensure(!closed&&!pending&&input.sequence===stats.hands+1,'invalid decision order')
      const {base,legal}=input
      const q=decisionInput(input.q)
      ensure(q.seat===seat&&base.actor===seat&&roomOf(q)===0&&base.actions?.includes(base.action)&&
        (!legal||legal.call===base.call),'invalid public decision')
      stats.decisions++
      const keep=reason=>{
        add(stats.reasons,reason)
        return {action:base.action,prob:base.prob,adapted:false,reason}
      }
      const rivals=new Set(all)
      for(const [s,a] of q.actions)if(a==='f')rivals.delete(s)
      ensure(rivals.delete(seat)&&rivals.size,'invalid remaining seats')
      if(base.limited||base.fallback||!base.experiment?.adopted)return keep('no_search')
      if(rivals.size===1){
        if(!solo)return keep('heads_up')
        pending=true
        try{
          const r=await solo.decide(input)
          if(r.adapted){
            stats.adjusted++
            add(stats.signals,'heads_up')
            stats.changed+=Number(r.action!==base.action)
          }else add(stats.reasons,r.reason)
          if(r.fallback)stats.fallbacks++
          return r
        }finally{pending=false}
      }
      const known=all.filter(i=>rivals.has(i)&&memory[i][0]>=config.minObservations)
      if(stats.hands<config.minHands||!known.length)return keep('early')
      const counts=all.map(i=>rivals.has(i)?[...memory[i]]:null)
      delete q.continuation
      pending=true
      try{
        const r=await workers.field.request({...q,op:'field',counts,weight:w,
          budget_ms:Math.min(q.budget_ms,config.historyBudget)})
        ensure(r.accepted&&!r.limited&&r.actor===seat&&r.pot===base.pot&&r.call===base.call&&
          r.known===(w?known.length:0)&&r.field.length===rivals.size&&
          r.samples===base.iterations&&JSON.stringify(r.actions)===JSON.stringify(base.actions)&&
          r.actions.includes(r.action)&&r.prob.length===r.actions.length&&
          r.prob.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
          Math.abs(r.prob.reduce((s,x)=>s+x,0)-1)<1e-6,'field result mismatch')
        if(!w)ensure(JSON.stringify(r.prob)===JSON.stringify(base.prob)&&r.action===base.action,
                     'zero-weight drift')
        stats.adjusted++
        stats.changed+=Number(r.action!==base.action)
        const label=(q.board?'post':'pre')+'_'+rivals.size
        add(stats.signals,label)
        if(base.action!==r.action)add(stats.signals,label+'_changed')
        return {action:r.action,prob:r.prob,adapted:true,opponents:[...rivals],known:r.known,samples:r.samples}
      }catch(e){
        stats.fallbacks++
        const fallback=e.message==='timeout'?'timeout':'multiway_failed'
        return {...keep(fallback),fallback}
      }finally{pending=false}
    },
    stats(){return structuredClone(stats)},
    close(){closed=true;solo?.close()}
  })
}
