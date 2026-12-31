// Synthetic examples only. No exam or player history is opened here.
import assert from 'node:assert/strict'
import {head} from '../tools/wpk9_capacity/heads.mjs'
import {fit,predict} from '../tools/wpk9_full/model.mjs'
import {example} from '../tools/wpk9_offline/train.mjs'

const prior={paid:.5,raise:.25,weights:[.25,.25,.25,.25]}
const hand=(ys,pos,forecast=prior)=>Float64Array.from(ys.flatMap(y=>example(forecast,pos,y)))
const smallBlind=hand([0,0,0,0,1,2,2,2],1),early=hand([0,0,0,0,1,1,1,2],3)
const data=Array.from({length:100},(_,i)=>i%2?smallBlind:early)
const original=fit(data)
assert.equal(original.validation.rounds,20)
const input=example(prior,1)
const noLabel=[...input]
Object.defineProperty(noLabel,'0',{get(){throw Error('label leaked into prediction')}})
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,a+' != '+b)
for(const n of [1,6,20,80]){
  const h=await head(2,n),model=h.fit(data)
  assert.equal(model.trees.length,n)
  // Compare every shared tree exactly, including ties and split bins.
  assert.deepEqual(model.trees.slice(0,20),original.model.trees.slice(0,n))
  if(n===20){
    assert.deepEqual(model,original.model)
    for(const row of [input,example(prior,3),example(prior,8)])
      assert.deepEqual(h.predict(model,row),predict(original.model,row))
  }
  const p=h.predict(model,input)
  assert.deepEqual(h.predict(model,noLabel),p)
  assert.deepEqual(h.predict(model,Float64Array.from(input).with(0,NaN)),p)
  assert.deepEqual(h.predict(null,noLabel),{paid:.5,raise:.25})
  assert.ok(p.raise>h.predict(model,example(prior,3)).raise)
  const restored=JSON.parse(JSON.stringify(model))
  assert.deepEqual(h.predict(restored,input),p)
  assert.throws(()=>{restored.trees[0][2][0]=2},TypeError)
  assert.throws(()=>{model.trees.push([0,0])},TypeError)
}

// Exact one-leaf Newton step on 800 actions. Omitting the final fifth of
// hands would incorrectly yield zero, because only those labels differ.
const plain=hand([0,0,0,0,1,1,2,2],4),raises=hand(Array(8).fill(2),4)
const one=await head(2,1)
const changed=one.fit([...Array(80).fill(plain),...Array(20).fill(raises)])
const [a,b]=changed.trees[0],det=156*156-50*50
near(a,.22*(-40*156+120*50)/det)
near(b,.22*(-40*50+120*156)/det)
assert.deepEqual(one.fit([new Float64Array()]).trees,[[0,0]])

// Adjacent bins alternate labels, creating sufficient residual structure
// for both depth limits to bind. Verify all leaf and relative-odds caps.
const varied=Array.from({length:400},(_,i)=>{
  const k=i%32,w=((k+.5)/32)**2
  return hand(Array(8).fill(k%3),3,{...prior,weights:[w,1-w,0,0]})
})
function level(t){
  if(t.length===2){
    assert.ok(t.every(x=>Number.isFinite(x)&&Math.abs(x)<=.18))
    return 0
  }
  return 1+Math.max(level(t[2]),level(t[3]))
}
for(const d of [2,5]){
  const h=await head(d,80),model=h.fit(varied)
  assert.equal(model.trees.length,80)
  assert.equal(Math.max(...model.trees.map(level)),d)
  for(const frame of varied.slice(0,32)){
    const {paid,raise}=h.predict(model,frame.subarray(0,13))
    assert.ok(0<=raise&&raise<=paid&&paid<1)
    for(const mass of [raise,paid-raise]){
      const ratio=mass/(1-paid)/.5
      assert.ok(.5-1e-10<=ratio&&ratio<=2+1e-10)
    }
  }
  if(d===5){
    const shallow=await head(2,80)
    assert.throws(()=>shallow.predict(model,input))
  }
}

for(const pair of [[2,0],[2,3],[2,12],[2,81],[3,20],[5,1],[6,80],['2',1],[2,'20'],[2,Infinity]])
  await assert.rejects(head(...pair),RangeError)
for(const variant of [{trees:[[0,.181]]},{trees:[[0,NaN]]},{trees:[null]},
  {trees:[[0,0],[0,0]]},{version:2},{type:'unknown'}])
  assert.throws(()=>one.predict({...changed,...variant},input))
assert.throws(()=>one.predict(changed,input.with(1,.1)))
assert.throws(()=>one.fit([smallBlind.with(0,3)]))
assert.throws(()=>one.fit([new Float64Array(14)]))
assert.throws(()=>one.fit([new Float64Array(130)]))
console.log('PASS fixed-capacity heads, exact production parity, full-history step, depth and odds caps, label isolation')
