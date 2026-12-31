// Offline V6. Compare one live opponent at a time with a reference
// distribution of maxima on stationary tables. Do not pool weak changes.
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'
import {engineFusion,memory,fusedSeat} from '../wpk9_fusion/controller.mjs'
import {contextLineup} from '../wpk9_context/controller.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'
import {applyGate,evidence} from '../wpk9_guard/controller.mjs'
import {advance,blend} from '../wpk9_response/controller.mjs'
import {tail} from './tail.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const model=JSON.parse(readFileSync(new URL('./model.json',import.meta.url)))
const check=(x,msg)=>{if(!x)throw Error('Focus: '+msg)}
const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i])
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
check(model.format==='wpk9-focus-v6'&&model.alpha===.1&&model.quantiles.length===101&&
  model.quantiles.every((v,i,a)=>unit(v)&&(!i||v>=a[i-1]))&&model.cutoff===model.quantiles[90],
  'invalid calibration')

// A short all-in can provide evidence about its range but can cover
// only a fraction of the current price. Weight a live price setter, a
// player who called that price, and seats yet to respond separately.
export function relevance(q){
  check(!q.board&&roomOf(q)===0,'requires room 0 preflop')
  const folded=new Set(),called=new Set()
  let price=q.bb,raiser=null
  for(const [i,a] of q.actions){
    if(a==='f')folded.add(i)
    if(a[0]==='r'){
      price=Number(a.slice(1))
      raiser=i
      called.clear()
    }else if(a==='c')called.add(i)
  }
  return q.stack.map((v,i)=>{
    if(i===q.seat||folded.has(i))return 0
    const role=raiser===i?1:called.has(i)?.75:.5
    return role*Math.min(1,Math.max(0,v-q.sb)/price)
  })
}

export function focusEvidence(q,rows,held){
  const roles=relevance(q),change=roles.map((w,i)=>w?held[i]:0)
  let signal=0,quality=0,strength=0,target=null
  for(const [i,role] of roles.entries()){
    if(!role)continue
    const score=held[i]*rows[i].quality
    const rank=Math.max(0,1-tail(model,score)/model.alpha)
    if(rank*role>strength){
      signal=held[i]
      quality=rows[i].quality
      strength=rank*role
      target=i
    }
  }
  return {change,signal,quality,strength,target}
}

// Same-world utility differences to the mode have correlated errors.
// Summing |delta| * SE bounds the empirical SE of the linear contrast.
// This margin cannot account for bias in the simulated opponent model.
export function price(base,other,study,strength,seed){
  const {actions,scores,errors}=study
  const vec=(a,p)=>Array.isArray(a)&&a.length===actions.length&&Array.from(a).every(p)
  const sum=a=>a.reduce((s,v)=>s+v,0)
  const prob=a=>vec(a,unit)&&Math.abs(sum(a)-1)<1e-6
  check(same(base.actions,actions)&&same(other.actions,actions)&&!study.limited&&
    Number.isSafeInteger(study.samples)&&study.samples>=16&&unit(strength)&&
    vec(scores,Number.isFinite)&&vec(errors,x=>Number.isFinite(x)&&x>=0)&&
    prob(base.prob)&&prob(other.prob),'invalid reprice')
  const a=sum(base.prob),b=sum(other.prob)
  let gain=0,margin=0
  for(let i=0;i<actions.length;i++){
    const delta=other.prob[i]/b-base.prob[i]/a
    gain+=delta*(scores[i]-scores[0])
    margin+=Math.abs(delta)*errors[i]
  }
  const edge=gain-margin
  check(Number.isFinite(edge),'invalid gain')
  const alpha=edge>1e-12?strength*edge/gain:0
  // V5 blending enforces matched references, TV <= .12, mix <= .65,
  // and the interpolated cost, confidence and minimum reference mass.
  return {...blend(base,other,alpha,seed),gain,margin,edge}
}

function evaluator(binary){
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(root,'versions/wpk9-v2/history/history.wph')
  return new Worker({binary:join(root,'build',binary),env,timeoutMs:2540})
}

export function focusSeat(seat){
  check(Number.isInteger(seat)&&seat>=0&&seat<9,'invalid seat')
  const drift=new DriftBook({hero:seat}),v2=contextLineup({version:2,exclude:seat})
  const native=engineFusion(),reader=memory(),pre=evaluator('wpk2_focus'),post=evaluator('wpk2_guard4')
  let inputs=null,rows=drift.snapshot(),held=Array(9).fill(0),busy=false,closed=false
  const active=fusedSeat(seat,{request(q){
    inputs={counts:q.counts,trust:q.trust}
    return native.request(q)
  }},reader,'active')
  const count={fallbacks:0,changed:0,attempted:0,priced:0,accepted:0,moved:0,errors:0}
  const ready=()=>check(!busy&&!closed,'busy or closed')
  async function analyze(input,legal){
    ready()
    const start=performance.now(),q=decisionInput(input)
    const left=()=>Math.floor(q.budget_ms-(performance.now()-start))-5
    busy=true
    try{
      const base=await active.analyze(q,legal)
      check(base.actor===seat&&base.fusion.observed===drift.completed,'unaligned observation')
      const trace={signal:0,quality:0,mix:0,edge:0,attempted:false,priced:false,
        accepted:false,moved:false,error:false,original:base.action,samples:0}
      let result=base
      const preflop=!q.board
      if(!base.limited&&base.fusion.weight>0&&(preflop||base.route==='multi')){
        const ev=preflop?focusEvidence(q,rows,held):evidence(q,rows)
        trace.signal=ev.signal
        trace.quality=ev.quality
        if(preflop?ev.strength>0:ev.signal>0&&ev.quality>0){
          trace.attempted=true
          try{
            check(left()>0,'no proposal budget')
            const other=await v2.players[seat].analyze({...q,budget_ms:left()},legal)
            check(!other.limited&&other.route===base.route,'unavailable proposal')
            if(!same(base.prob,other.prob)){
              delete q.continuation
              const modeAction=base.actions[base.prob.indexOf(Math.max(...base.prob))]
              const budget_ms=left()
              check(budget_ms>0,'no price budget')
              const study=await (preflop?pre:post).request({...q,budget_ms,...inputs,modeAction,
                op:preflop?'focus':'guard',change:ev.change})
              check(!study.limited&&study.samples>=16&&left()>=0,'unfinished valuation')
              trace.priced=true
              trace.samples=study.samples
              if(preflop){
                const x=price(base,other,study,ev.strength,q.seed)
                result=x.decision
                Object.assign(trace,{mix:x.mix,edge:x.edge,gain:x.gain,margin:x.margin})
              }else{
                // Preserve the V4/V5 postflop decision rule at any given state.
                const {decision,g}=applyGate(base,other,study,ev,q.seed)
                result=decision
                Object.assign(trace,{mix:g.mix,edge:g.edge})
              }
              trace.accepted=trace.mix>0
              trace.moved=result.action!==base.action
            }
          }catch(e){
            result=base
            trace.error=true
            trace.reason=e.message
          }
        }
      }
      for(const k of ['attempted','priced','accepted','moved'])count[k]+=Number(trace[k])
      count.changed+=Number(result.action!==result.fusion.base)
      count.errors+=Number(trace.error)
      result.fusion.focus6=trace
      result.elapsed_ms=performance.now()-start
      return result
    }finally{busy=false;inputs=null}
  }
  return {analyze,async decide(q,legal){
    check(Number.isInteger(legal?.call)&&legal.call>=0,'missing legal call')
    try{return await analyze(q,legal)}
    catch(e){count.fallbacks++;return {action:legal.call?'f':'x',fallback:e.message}}
  },observe(receipt){
    ready()
    check(receipt.sequence===drift.completed+1,'unexpected settlement')
    v2.complete(receipt)
    drift.observe(receipt)
    active.observe(receipt)
    rows=drift.snapshot()
    held=advance(held,rows,receipt.actions)
  },stats(){return {...active.stats(),...count,kind:'focus6'}},
  close(){if(!closed){closed=true;active.close();reader.close();native.close();v2.close();pre.close();post.close()}}}
}
