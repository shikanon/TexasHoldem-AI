// Reuse the full-range public games from development. One queried
// holding retrieves public plan statistics, which do not depend on it.
import {join} from 'node:path'
import {dir,evidence} from './trial.mjs'
import {read,sha,sum,check,freeze} from '../wpk9/config.mjs'
import {snapshot,rules} from '../wpk9_v2/engine.mjs'
import {solver,validate} from './controller.mjs'
const src=read(join(dir,'../fusion/defense.json'))
const out=join(dir,'measure.json')
const names=['lower','upper','worst','budget','model','modelAnchor','weight','proposed','trust','tests']
const select=r=>Object.fromEntries(names.map(k=>[k,r[k]]))
function summarize(rows){
  const mean=f=>sum(rows.map(f))/rows.length
  const impact=m=>{
    const delta=(i,upper)=>{
      const x=src.rows[i].out.cases[m].protected
      const v=m==='pressure'?rows[i].worst:(rows[i].worst+rows[i].model)/2
      return (v-(upper?x.lower:x.upper))/6
    }
    return {lower:mean((_,i)=>delta(i,false)),upper:mean((_,i)=>delta(i,true)),
      better:rows.filter((_,i)=>delta(i,false)>1e-6).length,worse:rows.filter((_,i)=>delta(i,true)< -1e-6).length}
  }
  return {cases:rows.length,pressure:impact('pressure'),mixture:impact('mixture'),
    weight:mean(t=>t.weight),adjusted:rows.filter(x=>x.weight>0).length,
    capped:rows.filter(x=>x.weight+1.e-7<x.proposed).length,
    meanAllowance:mean(x=>x.budget/6),meanSpent:mean(x=>(x.lower-x.worst)/6),
    modelGain:mean(x=>(x.model-x.modelAnchor)/6),
    guardGap:mean(x=>(x.upper-x.lower)/6),finalGap:mean(x=>(x.upper-x.worst)/6),
    largestGap:Math.max(...rows.map(x=>(x.upper-x.worst)/6))}
}
function verify(r){
  const lock=read(join(dir,'plan.json'))
  check(r.format==='wpk9-balance-protection-1'&&r.rows.length===80&&r.design===sha(lock)&&
    sha(lock.inputs)===sha(evidence(lock.inputs.binary))&&sha(summarize(r.rows))===sha(r.summary),'inconsistent plan')
  for(const [i,x] of r.rows.entries()){
    const a=src.rows[i],full=a.out.cases.pressure.free
    check(Object.keys(x).join()===names.join()&&names.every(k=>Number.isFinite(x[k]))&&
      x.trust>=0&&x.trust<=1&&x.weight>=0&&x.weight<=x.proposed+1e-7&&
      Math.abs(x.proposed-.93*x.trust)<1e-6&&Math.abs(x.budget-x.trust*Math.min(12,.035*a.pot))<1e-6&&
      x.lower<=full.upper+.00001&&x.upper>=full.lower-.00001&&x.worst<=full.upper+.00001&&
      x.worst>=x.lower-x.budget-1e-6&&x.upper>=x.worst-1e-6&&x.upper>=x.lower-1e-6&&
      x.worst<=x.model+1e-6&&x.lower<=x.modelAnchor+1e-6,'inconsistent value against best response')
  }
  console.log('PASS',r.rows.length,'public river certificates')
}
async function collect(test=false){
  const worker=solver(),rows=[]
  const deck=[...'shdc'].flatMap(s=>[...'23456789TJQKA'].map(v=>v+s))
  try{
    for(const {view,trust,counts,completed} of src.rows){
      const cards=deck.filter(c=>!view.board.includes(c))
      let row
      for(const hole of [cards[0]+cards[1],cards[45]+cards[46]]){
        const q=snapshot({...rules[0],...view,hole,seed:1948337})
        delete q.continuation
        const ask={...q,op:'balance',trust,counts,completed,policy:1}
        const reply=await worker.request(ask)
        validate(ask,reply,reply.actions)
        check(reply.priorActions===0&&(!row||sha(select(reply))===sha(row)),'hand-dependent public bound')
        row=select(reply)
      }
      rows.push(row)
    }
  }finally{worker.close()}
  if(test){
    console.log('PASS hold cards separate from public values',rows.length)
    return
  }
  const lock=read(join(dir,'plan.json'))
  check(sha(lock.inputs)===sha(evidence()),'wrong research build')
  const data={format:'wpk9-balance-protection-1',design:sha(lock),rows,summary:summarize(rows)}
  verify(data)
  freeze(out,data)
}
const [op]=process.argv.slice(2)
if(op==='verify')verify(read(out))
else if(op==='run'||op==='smoke')await collect(op==='smoke')
else throw Error('measure.mjs run | verify | smoke')

