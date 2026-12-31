// Compare the V6 live-seat screen with/without its price-role weights.
// Keep the V4 postflop guard and the same capped V5 proposal sampler.
import {readFileSync} from 'node:fs'
import {decisionInput} from '../wepoker9_worker.mjs'
import {contextLineup} from '../wpk9_context/controller.mjs'
import {guardSeat} from '../wpk9_guard/controller.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'
import {advance,blend} from '../wpk9_response/controller.mjs'
import {focusEvidence,relevance} from '../wpk9_focus/controller.mjs'
import {tail} from '../wpk9_focus/tail.mjs'

const ref=JSON.parse(readFileSync(new URL('../wpk9_focus/model.json',import.meta.url)))
const check=(ok,s)=>{if(!ok)throw Error('Selective: '+s)}
const validate=mode=>check(mode==='roles'||mode==='screen','unknown screen')

export function selectiveEvidence(q,rows,held,mode){
  validate(mode)
  if(mode==='roles')return focusEvidence(q,rows,held)
  // Keep the same set of eligible players, including short stacks.
  // Treat each as one unweighted candidate for the maximum.
  let signal=0,quality=0,strength=0,target=null
  for(const [i,w] of relevance(q).entries()){
    if(!w)continue
    const rank=Math.max(0,1-tail(ref,held[i]*rows[i].quality)/ref.alpha)
    if(rank>strength){
      signal=held[i]
      quality=rows[i].quality
      strength=rank
      target=i
    }
  }
  return {signal,quality,strength,target}
}

export function developmentSeat(seat,mode){
  validate(mode)
  const core=guardSeat(seat),book=new DriftBook({hero:seat}),proposal=contextLineup({version:2,exclude:seat})
  let rows=book.snapshot(),held=Array(9).fill(0),busy=false,closed=false
  const count={fallbacks:0,changed:0,attempted:0,priced:0,accepted:0,moved:0,errors:0}
  const ready=()=>check(!busy&&!closed,'busy or closed')
  async function analyze(input,legal){
    ready()
    const start=performance.now(),q=decisionInput(input)
    busy=true
    try{
      const base=await core.analyze(q,legal)
      check(base.fusion.observed===book.completed&&seat===base.actor,'unsynchronized observer')
      const trace={...base.fusion.guard4,priced:base.fusion.guard4.samples>=16}
      let result=base
      if(!q.board&&base.fusion.weight>0&&!base.limited){
        const {signal,quality,strength}=selectiveEvidence(q,rows,held,mode)
        Object.assign(trace,{signal,quality,strength})
        if(strength>0){
          trace.attempted=true
          try{
            const budget_ms=Math.floor(q.budget_ms-(performance.now()-start))-5
            check(budget_ms>0,'proposal deadline')
            const other=await proposal.players[seat].analyze({...q,budget_ms},legal)
            check(performance.now()-start<q.budget_ms,'proposal exceeded deadline')
            const {decision,mix}=blend(base,other,strength,q.seed)
            result=decision
            Object.assign(trace,{mix,accepted:mix>0,moved:result.action!==base.action})
          }catch(e){
            trace.error=true
            trace.reason=e.message
          }
        }
      }
      result.fusion.selective7=trace
      for(const k of ['attempted','priced','accepted','moved'])count[k]+=Number(trace[k])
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
  },stats(){return {...core.stats(),...count,kind:'selective7'}},
  close(){if(!closed){closed=true;core.close();proposal.close()}}}
}
