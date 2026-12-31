// V5. Keep V4 intact after the flop. Before the flop carry change evidence
// across a player's own opportunities, always repricing its reliability.
import {readFileSync} from 'node:fs'
import {decisionInput} from '../wepoker9_worker.mjs'
import {contextLineup} from '../wpk9_context/controller.mjs'
import {guardSeat} from '../wpk9_guard/controller.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'

const cfg=Object.freeze(JSON.parse(readFileSync(new URL('./model.json',import.meta.url))))
const check=(ok,s)=>{if(!ok)throw Error('Response: '+s)}
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i])
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
check(cfg.format==='wpk9-response-v5'&&[cfg.retention,cfg.maxMix,cfg.maxTV].every(x=>unit(x)&&x>0&&x<1),
  'invalid prior')

// Fixed anonymous lineup for one match only. Multiple preflop actions in
// the same hand count only once. A player with no action keeps their state.
export function advance(held,rows,actions){
  const seen=new Set(actions.filter(x=>x.street===0).map(x=>x.seat))
  return held.map((v,i)=>seen.has(i)?Math.max(rows[i].signal,cfg.retention*v):v)
}

export function evidence(q,rows,held){
  const out=new Set(q.actions.filter(a=>a[1]==='f').map(a=>a[0]))
  out.add(q.seat)
  // Pool bounded evidence, not a probability that the table has changed.
  // A strong signal on an unreliable seat cannot borrow another's quality.
  let miss=1,unsupported=1
  held.forEach((v,i)=>{
    if(out.has(i))return
    miss*=1-v
    unsupported*=1-v*rows[i].quality
  })
  const signal=1-miss
  return {signal,quality:signal?Math.min(1,(1-unsupported)/signal):0}
}

const distance=(a,b)=>a.reduce((s,x,i)=>s+.5*Math.abs(x-b[i]),0)
export function blend(base,other,alpha,seed){
  const {actions,fusion:a}=base,b=other.fusion
  check(unit(alpha)&&same(actions,other.actions)&&same(a.reference,b.reference)&&a.base===b.base&&
    a.observed===b.observed&&base.route===other.route&&!base.limited&&!other.limited,'incompatible proposal')
  const tv0=distance(base.prob,other.prob)
  if(!tv0||!alpha)return {decision:base,mix:0}
  const mix=Math.min(alpha,cfg.maxMix,cfg.maxTV/tv0)
  const avg=(x,y)=>(1-mix)*x+mix*y
  const prop=k=>avg(a[k],b[k])
  const weight=prop('weight')
  check(weight>0&&weight<=.93*prop('confidence')+1e-7,'invalid anchor')
  const prob=base.prob.map((x,i)=>avg(x,other.prob[i]))
  const response=a.response.map((v,i)=>avg(a.weight*v,b.weight*b.response[i])/weight)
  const tv=distance(prob,a.reference)
  check(tv<=prop('tvBudget')+1e-6&&prop('cost')<=prop('costBudget')+1e-5&&
    prob.every((x,i)=>unit(x)&&x+1e-6>=.07*a.reference[i]&&
      Math.abs(x-((1-weight)*a.reference[i]+weight*response[i]))<1e-6)&&
    Math.abs(prob.reduce((s,p)=>s+p,0)-1)<1e-6,'unprotected proposal')
  const fusion={...a,weight,tv,response,confidence:prop('confidence'),tvBudget:prop('tvBudget'),
    cost:prop('cost'),costBudget:prop('costBudget'),protected:true}
  let u=seed/2**31,action
  for(const [i,p] of prob.entries())if(p>0&&u>=0){action=actions[i];u-=p}
  check(action,'empty action menu')
  return {decision:{...base,action,prob,fusion},mix}
}

export function responseSeat(seat){
  const core=guardSeat(seat),book=new DriftBook({hero:seat}),proposal=contextLineup({version:2,exclude:seat})
  let rows=book.snapshot(),held=Array(9).fill(0),busy=false,closed=false
  const count={fallbacks:0,changed:0,attempted:0,accepted:0,moved:0,errors:0}
  const ready=()=>check(!busy&&!closed,'busy or closed')
  async function analyze(input,legal){
    ready()
    const start=performance.now(),q=decisionInput(input)
    busy=true
    try{
      const base=await core.analyze(q,legal)
      check(base.fusion.observed===book.completed&&seat===base.actor,'unsynchronized observer')
      const trace={...base.fusion.guard4}
      let result=base
      if(!q.board&&base.fusion.weight>0&&!base.limited){
        const ev=evidence(q,rows,held)
        Object.assign(trace,ev)
        const strength=ev.signal*ev.quality
        if(strength>0){
          trace.attempted=true
          try{
            const budget_ms=Math.floor(q.budget_ms-(performance.now()-start))-5
            check(budget_ms>0,'proposal deadline')
            const other=await proposal.players[seat].analyze({...q,budget_ms},legal)
            check(performance.now()-start<q.budget_ms,'proposal exceeded deadline')
            const {decision,mix}=blend(base,other,cfg.maxMix*strength,q.seed)
            result=decision
            Object.assign(trace,{mix,accepted:mix>0,moved:result.action!==base.action})
          }catch(e){
            trace.error=true
            trace.reason=e.message
          }
        }
      }
      result.fusion.response5=trace
      for(const k of ['attempted','accepted','moved'])count[k]+=Number(trace[k])
      count.errors+=Number(trace.error)
      count.changed+=Number(result.action!==result.fusion.base)
      result.elapsed_ms=performance.now()-start
      return result
    }finally{busy=false}
  }
  return {analyze,async decide(q,legal){
    check(Number.isInteger(legal?.call)&&legal.call>=0,'missing legal call')
    try{return await analyze(q,legal)}
    catch(e){count.fallbacks++;return {action:legal.call?'f':'x',fallback:e.message}}
  },observe(receipt){
    ready()
    check(receipt.sequence===book.completed+1,'unexpected settlement')
    core.observe(receipt)
    proposal.complete(receipt)
    book.observe(receipt)
    rows=book.snapshot()
    held=advance(held,rows,receipt.actions)
  },stats(){return {...core.stats(),...count,kind:'response5'}},
  close(){if(!closed){closed=true;core.close();proposal.close()}}}
}
