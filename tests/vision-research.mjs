// Serial cold-path timing, independent of the sustained fast-policy run.
// Only public opponent actions before the hero's first turn are scripted.
import assert from 'node:assert/strict'
import {distribution,run} from '../vision/run.mjs'
const base={split:'fixture',access:'auto',allowAllIn:true,paired:true,profile:'research',
  ponder:false,budget:2300,policySeed:29}
const limps=n=>Array.from({length:8},(_,i)=>[(2+i)%9,i<n-1?'c':'f'])
const tasks=[
  {hero:2,hole:'AcKh',mode:'flop_only',iterations:3380,script:[]},
  {hero:8,hole:'QdQh',mode:'fixed100',iterations:6400,
    script:[[2,'r18'],[3,'f'],[4,'f'],[5,'f'],[6,'f'],[7,'c']]},
  ...[3,4,9].map((seats,i)=>({hero:1,hole:'7c2h',mode:['every_hand','fixed100','flop_only'][i],
    seats,iterations:seats===9?1600:2400,script:limps(seats)}))
]
const rows=[]
for(const [k,{hero,hole,mode,iterations,script,seats}] of tasks.entries()){
  const fixtures=[{holes:{[hero]:hole},script,board:'7d8h2d4sQc'}]
  const {report:r,hands:[h]}=await run({...base,seed:7981+k,hero,mode,iterations,fixtures})
  const evidence={id:r.id,hero,mode,iterations,requestedFlopSeats:seats,
    steps:r.steps,verified:r.summary.verified,complete:r.complete,error:r.error,referenceError:r.referenceError,comparison:r.comparison,
    latencyMs:r.summary.latencyMs,engineMs:r.timing.engine,perStreet:r.perStreet}
  if(h){
    const flop=h.sources.findIndex(s=>s.street===1)
    evidence.flopSeats=flop<0?0:9-h.actions.slice(0,flop).filter(([,v])=>v==='f').length
    evidence.moves=h.intents.map(i=>({street:h.sources[i.index].street,source:i.source,ms:i.latencyMs}))
  }
  console.log(JSON.stringify(evidence))
  rows.push(evidence)
}
const times=rows.flatMap(r=>r.moves?.map(x=>x.ms)??[])
console.log(JSON.stringify({cold:distribution(times)}))
for(const r of rows){
  assert.equal(r.complete,true,r.error)
  assert.equal(r.comparison?.frozenVerified,true,r.referenceError)
  assert.equal(r.comparison.firstDivergence,null)
  if(r.requestedFlopSeats){
    assert.equal(r.flopSeats,r.requestedFlopSeats)
    assert.ok(r.perStreet[1]>0)
  }
}
assert.ok(distribution(times).p95<3000&&Math.max(...times)<10000)
