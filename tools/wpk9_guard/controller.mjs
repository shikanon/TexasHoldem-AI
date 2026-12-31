// V4 changes only the distribution of existing multiway postflop searches.
// Use a separate model and random stream for the out-of-sample price check.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {engineFusion,fusedSeat,memory} from '../wpk9_fusion/controller.mjs'
import {contextLineup} from '../wpk9_context/controller.mjs'
import {DriftBook} from './drift.mjs'
import {gate} from './edge.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const check=(ok,msg)=>{if(!ok)throw Error('Guard: '+msg)}
const equal=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i])
function evaluator(){
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(root,'versions/wpk9-v2/history/history.wph')
  return new Worker({binary:join(root,'build/wpk2_guard4'),env,timeoutMs:2540})
}

// Weight reliability by the same opponents who actually triggered the
// change. Folded opponents cannot authorize or finance a departure.
export function evidence(q,rows){
  const out=new Set(q.actions.filter(x=>x[1]==='f').map(x=>x[0]))
  out.add(q.seat)
  const change=rows.map(({signal},i)=>out.has(i)?0:signal)
  const mass=change.reduce((a,b)=>a+b,0)
  const quality=mass?change.reduce((a,d,i)=>a+d*rows[i].postQuality,0)/mass:0
  return {change,signal:Math.max(...change),quality:Math.min(1,quality)}
}
function sample(actions,prob,seed){
  let u=seed/2**31,pick
  for(const [i,p] of prob.entries())if(p>0&&u>=0){pick=actions[i];u-=p}
  check(pick,'empty final menu')
  return pick
}

// The two protected distributions share the same anchor. The convex
// combination is still protected by the interpolated risk budgets.
export function applyGate(base,other,study,ev,seed){
  const {actions,fusion:a}=base,b=other.fusion
  check(equal(actions,other.actions)&&equal(actions,study.actions)&&equal(a.reference,b.reference)&&
    a.base===b.base&&a.observed===b.observed,'unmatched proposal')
  const g=gate({actions,active:base.prob,proposal:other.prob,scores:study.scores,errors:study.errors,
    signal:ev.signal,quality:ev.quality,confidence:Math.min(a.confidence,b.confidence)})
  if(!g.accepted)return {decision:base,g}
  const lerp=key=>(1-g.mix)*a[key]+g.mix*b[key]
  const weight=lerp('weight')
  check(weight>0&&weight<=.93*lerp('confidence')+1e-7,'invalid blend')
  const response=a.response.map((v,i)=>((1-g.mix)*a.weight*v+g.mix*b.weight*b.response[i])/weight)
  const tv=g.prob.reduce((v,x,i)=>v+.5*Math.abs(x-a.reference[i]),0)
  check(tv<=lerp('tvBudget')+1e-6&&lerp('cost')<=lerp('costBudget')+1e-5&&
    g.prob.every((x,i)=>x+1e-6>=.07*a.reference[i]&&
      Math.abs(x-((1-weight)*a.reference[i]+weight*response[i]))<1e-6),'lost risk budget')
  const fusion={...a,weight,tv,response,confidence:lerp('confidence'),tvBudget:lerp('tvBudget'),
    cost:lerp('cost'),costBudget:lerp('costBudget'),protected:a.protected||b.protected||g.mix<1}
  return {decision:{...base,fusion,prob:g.prob,action:sample(actions,g.prob,seed)},g}
}

export function guardLineup({hero=null}={}){
  check(hero===null||Number.isInteger(hero)&&hero>=0&&hero<9,'wrong hero')
  const drift=new DriftBook({hero}),v2=contextLineup({version:2,exclude:hero})
  const native=engineFusion(),judge=evaluator(),readers=[],agents=[]
  let busy=false,closed=false,rows=drift.snapshot()
  function ready(){check(!closed&&!busy,'busy or closed')}
  const players=Array.from({length:9},(_,seat)=>{
    if(hero!==null&&seat!==hero)return null
    const reader=memory()
    let inputs=null
    const active=fusedSeat(seat,{request(q){
      inputs={counts:q.counts,trust:q.trust}
      return native.request(q)
    }},reader,'active')
    readers.push(reader)
    agents.push(active)
    const count={changed:0,attempted:0,accepted:0,moved:0,errors:0}
    async function analyze(input,legal){
      ready()
      const q=decisionInput(input)
      const started=performance.now()
      const left=()=>Math.floor(q.budget_ms-(performance.now()-started))-5
      busy=true
      try{
        const base=await active.analyze(q,legal)
        check(base.actor===seat&&base.fusion.observed===drift.completed,'unaligned memory')
        const trace={signal:0,quality:0,mix:0,edge:0,attempted:false,accepted:false,
          moved:false,error:false,samples:0,original:base.action}
        let result=base
        if(q.board&&base.route==='multi'&&base.fusion.weight>0){
          const ev=evidence(q,rows)
          trace.signal=ev.signal
          trace.quality=ev.quality
          if(ev.signal>0&&ev.quality>0){
            trace.attempted=true
            try{
              check(left()>0,'no proposal budget')
              const other=await v2.players[seat].analyze({...q,budget_ms:left()},legal)
              check(!other.limited&&other.route==='multi','missing proposal')
              if(!equal(base.prob,other.prob)){
                const modeAction=base.actions[base.prob.indexOf(Math.max(...base.prob))]
                delete q.continuation
                const budget_ms=left()
                check(budget_ms>0,'no evaluation budget')
                const study=await judge.request({...q,budget_ms,op:'guard',...inputs,change:ev.change,modeAction})
                check(!study.limited&&study.samples>=16&&left()>=0,'incomplete evaluation')
                const {decision,g}=applyGate(base,other,study,ev,q.seed)
                result=decision
                Object.assign(trace,{mix:g.mix,edge:g.edge,accepted:g.accepted,
                  moved:result.action!==base.action,samples:study.samples})
              }
            }catch(err){
              // A failed or exhausted secondary check cannot displace the
              // legal, completed active action. This still fails acceptance.
              result=base
              trace.error=true
              trace.reason=err.message
            }
          }
        }
        for(const k of ['attempted','accepted','moved'])count[k]+=Number(trace[k])
        count.errors+=Number(trace.error)
        count.changed+=Number(result.action!==result.fusion.base)
        result.fusion.guard4=trace
        result.elapsed_ms=performance.now()-started
        return result
      }finally{busy=false;inputs=null}
    }
    let fallbacks=0
    return {analyze,async decide(q,legal){
      check(Number.isInteger(legal?.call)&&legal.call>=0,'missing legal call')
      try{return await analyze(q,legal)}
      catch(e){fallbacks++;return {action:legal.call?'f':'x',fallback:e.message}}
    },stats(){return {...active.stats(),...count,kind:'guard4',fallbacks}}}
  })
  return {players,profiles:i=>v2.profiles(i),complete(receipt){
    ready()
    check(receipt.sequence===drift.completed+1,'unexpected receipt')
    v2.complete(receipt)
    drift.observe(receipt)
    for(const a of agents)a.observe(receipt)
    rows=drift.snapshot()
  },close(){
    if(closed)return
    closed=true
    for(const a of agents)a.close()
    for(const r of readers)r.close()
    native.close();judge.close();v2.close()
  }}
}

export function guardSeat(seat){
  const t=guardLineup({hero:seat})
  return {...t.players[seat],observe:r=>t.complete(r),close:t.close}
}
