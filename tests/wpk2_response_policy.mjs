import assert from 'node:assert/strict'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {guardSeat} from '../tools/wpk9_guard/controller.mjs'
import {contextLineup} from '../tools/wpk9_context/controller.mjs'
import {advance,evidence,blend,responseSeat} from '../tools/wpk9_response/controller.mjs'

const stack=Array(9).fill(600)
const open=[[2,'r18'],...[3,4,5,6,7].map(i=>[i,'f'])]
const heads=[...open,[8,'f'],[0,'f'],[1,'c'],[1,'x']]
const flop=[...open,[8,'c'],[0,'f'],[1,'c'],[1,'x']]
const slow=[...flop,[2,'x'],[8,'x'],[1,'r24'],[2,'f'],[8,'f']]
const fast=[...open,[8,'r60'],[0,'f'],[1,'c'],[2,'c'],[1,'x'],[2,'x'],[8,'r90'],[1,'f'],[2,'f']]
const q=(actions,hole='AcJd',seed=3388444)=>snapshot({
  ...rules[0],seat:2,button:8,stack,seed,actions,board:actions.length?'Js2h9d':'',hole})
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,x+' differs from '+y)
const tv=(a,b)=>a.reduce((s,p,i)=>s+Math.abs(p-b[i]),0)/2
const hidden=()=>assert.fail('read private field')

// One decay per eligible preflop opportunity, no aging on later streets
// or missed hands. A high signal in a folded seat or hero must not count.
const held=Object.freeze([0,.25,1,0,0,0,0,1,.75])
const rows=Array.from(held,(_,i)=>({signal:0,quality:i===1?.5:1,postQuality:0}))
const turn={street:0,seat:8,call:6,can_raise:true}
const once=advance(held,rows,[turn])
near(once[8],.94*held[8])
assert.deepEqual(once,advance(held,rows,[turn,turn]))
assert.deepEqual(advance(held,rows,[{...turn,street:1}]),held)
assert.equal(advance(held,rows.with(8,{...rows[8],signal:.95}),[turn])[8],.95)
assert.deepEqual(evidence(q(heads),rows,held),{signal:.25,quality:.5})
assert.deepEqual(evidence(q(heads),rows,held.with(1,0)),{signal:0,quality:0})
const unreliable=rows.with(8,{signal:1,quality:0,postQuality:1})
near(evidence(q(flop),unreliable,held).quality*evidence(q(flop),unreliable,held).signal,.125)

function verify(r,seed){
  const f=r.fusion
  assert.ok(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&f.weight<=.93*f.confidence+1e-7)
  near(r.prob.reduce((a,b)=>a+b,0),1)
  let u=seed/2**31,pick
  for(const [i,p] of r.prob.entries()){
    assert.ok(p>=0&&p<=1&&p+1e-6>=.07*f.reference[i])
    near(p,(1-f.weight)*f.reference[i]+f.weight*f.response[i])
    if(p>0&&u>=0){pick=r.actions[i];u-=p}
  }
  assert.equal(pick,r.action)
}
const ref=new Worker({binary:'build/wpk2_public'})
const v4=guardSeat(2),v5=responseSeat(2),v2=contextLineup({version:2,exclude:2})
async function pair(req,locked){
  const a=await v4.analyze(req),b=await v5.analyze(req),g=b.fusion.response5
  assert.equal(g.error,false,g.reason)
  assert.equal(b.fusion.observed,v5.stats().hands)
  assert.deepEqual(a.actions,b.actions)
  verify(b,req.seed)
  if(locked){
    assert.deepEqual(b.prob,a.prob)
    assert.equal(b.action,a.action)
    assert.deepEqual(g,a.fusion.guard4)
  }else{
    assert.ok(g.attempted&&g.accepted&&g.signal>0&&g.quality>0&&g.mix>0&&g.mix<=1)
    assert.equal(g.moved,b.action!==a.action)
    assert.ok(tv(a.prob,b.prob)<=.12+1e-6)
    const c=await v2.players[2].analyze(req)
    near(g.mix,Math.min(.65*g.signal*g.quality,.12/tv(a.prob,c.prob)))
    for(const [i,p] of b.prob.entries())near(p,(1-g.mix)*a.prob[i]+g.mix*c.prob[i])
    return {a,b,c}
  }
}
try{
  await pair(q([]),true)
  const lines=[]
  for(const actions of [slow,fast])lines.push(await ref.request({op:'complete',button:8,stack,actions}))
  for(let sequence=1;sequence<=94;sequence++){
    const r={...lines[+(sequence>88)],sequence}
    v4.observe(r);v2.complete(r)
    v5.observe({...r,get net(){return hidden()},get privateCards(){return hidden()}})
  }
  assert.throws(()=>v5.observe({...lines[0],sequence:94}))
  assert.equal(v5.stats().hands,94)
  for(const line of [heads,flop])await pair(q(line),true)
  const {a,b,c}=await pair(q([],'5h5c'),false)
  const other=await pair(q([],'5h5c',1987634220),false)
  assert.deepEqual(b.prob,other.b.prob)
  const full=blend(a,c,1,0)
  assert.ok(tv(a.prob,c.prob)>.12)
  near(tv(a.prob,full.decision.prob),.12)
  assert.equal(blend(a,a,1,0).decision,a)
  assert.equal(blend(a,c,0,0).mix,0)
  assert.throws(()=>blend(a,c,NaN,0))
  assert.throws(()=>blend(a,{...c,limited:true},.5,0))
  assert.throws(()=>blend(a,{...c,actions:c.actions.toReversed()},.5,0))
  assert.throws(()=>blend(a,{...c,fusion:{...c.fusion,observed:0}},.5,0))
  assert.throws(()=>blend(a,{...c,fusion:{...c.fusion,reference:c.prob}},.5,0))
  await assert.rejects(v5.analyze({...q([]),seat:0}))
  assert.equal(v5.stats().hands,94)
  assert.equal(v5.stats().errors,0)
  console.log('PASS V5 preflop mixture, bounded movement, V4 postflop parity, public observation and exclusions')
}finally{v5.close();v4.close();v2.close();ref.close()}
