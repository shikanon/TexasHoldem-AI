import assert from 'node:assert/strict'
import {gate} from '../tools/wpk9_guard/edge.mjs'

const sum=a=>a.reduce((s,v)=>s+v,0)
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-11,a+' != '+b)
const fixture={
  actions:['c','r36','f'],active:[.5,.25,.25],proposal:[.25,.5,.25],
  scores:[0,.5,0],errors:[0,.1,.8],signal:1,quality:1,confidence:1
}
const run=opts=>gate({...fixture,...opts})
function stopped(opts){
  const r=run(opts),p=opts.active??fixture.active
  assert.deepEqual(r.prob,p)
  assert.notEqual(r.prob,p)
  assert.equal(r.mix,0)
  assert.equal(r.accepted,false)
}
for(const key of ['signal','confidence','quality'])stopped({[key]:0})
stopped({proposal:fixture.active})
stopped({scores:[0,-.5,0]})
stopped({scores:[.2,.2,.2],errors:[0,0,0]})
stopped({errors:[0,.5,.8]})
stopped({actions:['f'],active:[1],proposal:[1],scores:[0],errors:[0]})

// The values come from a common set of worlds. Treating these paired
// errors as independent would give .0707 < .075 and admit the proposal.
const noisy={active:[.6,.1,.3],proposal:[.1,.6,.3],scores:[.1,.25,0],errors:[.1,.1,0]}
stopped(noisy)
near(run(noisy).edge,-.025)
// Only shifted atoms contribute to uncertainty, not the unchanged fold.
const r=run()
assert.ok(r.accepted)
near(r.edge,.1)
near(r.mix,.75*.8)
near(run({errors:[0,.1,0]}).mix,r.mix)
near(run({signal:.5}).mix,r.mix/2)
near(run({confidence:.25}).mix,r.mix/2)
near(run({quality:.25}).mix,r.mix/2)
near(run({scores:[20,20.5,20]}).edge,r.edge)
near(run({errors:[0,.2,1.6],scores:[0,1,0]}).mix,r.mix)
const swapped=run({actions:['f','c','r36'],active:[.25,.5,.25],proposal:[.25,.25,.5],
  scores:[0,0,.5],errors:[.8,0,.1]})
near(swapped.mix,r.mix)
assert.deepEqual(swapped.prob,[r.prob[2],r.prob[0],r.prob[1]])

// Proposing a move from deterministic check to all raise can consume
// at most the reserved mass for actions with no baseline support.
const free={actions:['x','r90'],active:[1,0],proposal:[0,1],scores:[0,1],errors:[0,0]}
near(run(free).prob[1],.05)
const far=run({...free,active:[.6,.4],proposal:[.2,.8]})
near(far.prob[1]-.4,.2)
for(const invalid of [
  {actions:['c','c','f']},{actions:['c','r0','f']},{scores:[0,NaN,0]},
  {scores:[.1,.2]},{errors:[0,-1,0]},{errors:[Infinity,0,0]},
  {active:[.2,.2,.2]},{proposal:[1,-.1,.1]},{proposal:Array(3)},
  {signal:1.001},{quality:NaN},{confidence:-.1}
])assert.throws(()=>run(invalid),/Guard edge/)

// Exercise six-action menus, sparse support and positive/negative values.
let seed=41,admitted=0
const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/2**32)
const draw=f=>Array.from({length:6},f)
function distribution(){
  const p=draw((_,i)=>i===0||random()<.7?random():0),total=sum(p)
  return p.map(x=>x/total)
}
for(let j=0;j<2000;j++){
  const active=distribution(),proposal=distribution()
  const o={actions:['c','r30','r60','r90','r120','f'],active,proposal,
    errors:draw((_,i)=>i===0?0:random()/8),scores:draw((_,i)=>i===5?0:random()*2-1),
    signal:random(),quality:random(),confidence:random()}
  const {prob,mix,accepted,edge}=gate(o)
  if(accepted)admitted++
  assert.equal(accepted,mix>0)
  assert.ok(!accepted||edge>0)
  assert.ok(mix>=0&&mix<=.75)
  near(sum(prob),1)
  for(const [k,p] of prob.entries()){
    near(p,(1-mix)*active[k]+mix*proposal[k])
    assert.ok(p>=.25*active[k]&&p<=1)
  }
  assert.ok(sum(prob.map((p,k)=>Math.abs(p-active[k])))/2<=.20+1e-12)
  assert.ok(sum(prob.map((p,k)=>Math.max(0,p-2*active[k])))<=.05+1e-12)
  assert.ok(gate({...o,errors:o.errors.map(x=>2*x)}).mix<=mix)
}
assert.ok(admitted>0&&admitted<2000)
console.log('PASS paired utility, uncertainty rejection, sparse support caps, 2000 convex mixtures')
