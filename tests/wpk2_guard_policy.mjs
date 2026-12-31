import assert from 'node:assert/strict'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {fusedSeat,engineFusion,memory} from '../tools/wpk9_fusion/controller.mjs'
import {guardSeat,evidence,applyGate} from '../tools/wpk9_guard/controller.mjs'

const old=engineFusion(),reader=memory(),active=fusedSeat(2,old,reader,'active')
const guard=guardSeat(2),ref=new Worker({binary:'build/wpk2_public'})
const stack=Array(9).fill(600)
const heads=[[2,'r18'],...[3,4,5,6,7,8,0].map(i=>[i,'f']),[1,'c'],[1,'x']]
const open=[[2,'r18'],...[3,4,5,6,7].map(i=>[i,'f'])]
const flop=[...open,[8,'c'],[0,'f'],[1,'c'],[1,'x']]
const pre=[]
const q=(actions,board='Js2h9d',hole='AcJd',seed=3388444)=>snapshot({
  ...rules[0],seat:2,button:8,stack,seed,actions,board,hole})
const rows=Array.from({length:9},(_,i)=>({signal:i===2||i===7?1:i===1?.25:0,postQuality:i===1?.5:1}))
assert.deepEqual(evidence(q(flop),rows),{signal:.25,quality:.5,change:[0,.25,0,0,0,0,0,0,0]})
let attempted=0,accepted=0
async function compare(req,locked){
  const a=await active.analyze(req),b=await guard.analyze(req)
  const g=b.fusion.guard4
  assert.equal(g.original,a.action)
  assert.equal(g.error,false,g.reason)
  if(locked)assert.equal(g.attempted,false)
  if(!g.accepted){
    assert.equal(g.mix,0)
    assert.deepEqual(b.prob,a.prob)
    assert.equal(b.action,a.action)
  }else{
    assert.ok(g.mix>0&&g.edge>0&&g.samples>=16&&g.attempted)
    assert.equal(b.route,'multi')
    assert.ok(req.board)
    accepted++
  }
  if(g.attempted)attempted++
  assert.equal(g.moved,b.action!==a.action)
  const f=b.fusion
  assert.equal(f.observed,guard.stats().hands)
  assert.ok(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5)
  assert.ok(b.prob.every((v,i)=>Math.abs(v-(1-f.weight)*f.reference[i]-f.weight*f.response[i])<1e-6))
  return b
}
try{
  for(const state of [q(pre,''),q(heads),q(flop)])await compare(state,true)
  const slow=[...flop,[2,'x'],[8,'x'],[1,'r24'],[2,'f'],[8,'f']]
  const fast=[...open,[8,'r60'],[0,'f'],[1,'c'],[2,'c'],[1,'x'],[2,'x'],[8,'r90'],[1,'f'],[2,'f']]
  const lines=[]
  for(const actions of [slow,fast])lines.push(await ref.request({op:'complete',button:8,stack,actions}))
  for(let j=1;j<=94;j++){
    const r={...lines[+(j>88)],sequence:j}
    active.observe(r)
    guard.observe({...r,net:[100,-20],privateCards:['never','used']})
  }
  assert.throws(()=>guard.observe({...lines[0],sequence:94}))
  await compare(q(pre,''),true)
  await compare(q(heads),true)
  for(const hole of ['AcJd','5h5c','AsKd','4c6h','9h9s','Tc8d']){
    const b=await compare(q(flop,'Js2h9d',hole),false)
    const c=await compare(q(flop,'Js2h9d',hole,1987634220),false)
    assert.deepEqual(b.prob,c.prob)
    assert.equal(b.fusion.guard4.edge,c.fusion.guard4.edge)
  }
  assert.ok(attempted>0)
  assert.equal(guard.stats().errors,0)
  assert.equal(guard.stats().accepted,accepted)
  await assert.rejects(guard.analyze({...q(flop),seat:0}))
  console.log('PASS V4 preflop/heads-up parity, drift activation, independent paired pricing',attempted,accepted)
}finally{
  guard.close();ref.close();active.close();reader.close();old.close()
}

// An intentionally large test edge exercises both interpolation and rejection
// independent of how often the realistic fixtures accept a change.
const base={actions:['x','r40'],action:'x',prob:[.8,.2],fusion:{
  weight:.5,base:'x',observed:10,reference:[.8,.2],response:[.8,.2],
  confidence:.9,tvBudget:.5,costBudget:.09,cost:0}}
const other=structuredClone(base)
other.prob=[.6,.4];other.fusion.response=[.4,.6]
const study={actions:base.actions,scores:[0,.4],errors:[0,.01]}
const ev={signal:1,quality:1}
const r=applyGate(base,other,study,ev,Math.floor(.79*2**31))
assert.ok(r.g.accepted&&r.g.mix>0&&r.decision.action==='r40')
assert.equal(base.action,'x')
assert.equal(applyGate(base,other,{...study,scores:[0,0]},ev,0).decision,base)
assert.throws(()=>applyGate(base,other,{...study,actions:['r40','x']},ev,0))
