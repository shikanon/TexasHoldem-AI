import assert from 'node:assert/strict'
import {fit,predict,validModel} from '../tools/wpk9_full/model.mjs'
import {example,width} from '../tools/wpk9_offline/train.mjs'

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' != '+b)
const prior={paid:.5,raise:.25,weights:[.25,.25,.25,.25]}
const frame=(ys,position=3)=>Float64Array.from(ys.flatMap(y=>example(prior,position,y)))
const balanced=frame([0,0,0,0,1,1,2,2])
const raises=frame(Array(8).fill(2)),folds=frame(Array(8).fill(0))
const repeat=(n,f)=>Array(n).fill(f)
const input=example(prior,3)
const blank=new Float64Array()
assert.deepEqual(predict(null,input),{paid:.5,raise:.25})
assert.deepEqual(predict(undefined,Float64Array.from(input)),{paid:.5,raise:.25})

// The first 80 hands match the prior exactly. Every provisional tree
// must have zero updates, even though all 20 unseen hands are raises.
const data=[...repeat(80,balanced),...repeat(20,raises)]
const result=fit(data),{model,validation:v}=result
assert.deepEqual([v.trainHands,v.trainRows,v.holdHands,v.holdRows,result.fitHands,result.fitRows],
  [80,640,20,160,100,800])
assert.deepEqual(fit(data),result)
near(v.loss,Math.log(4))
near(v.baseline,Math.log(4))
assert.equal(v.rounds,1)
for(const entry of v.scores)near(entry.loss,v.baseline)
// Independently solve the regularized one-leaf system on 800 rows.
// The 160 formerly held-out labels must participate exactly once.
const [dc,dr]=model.trees[0]
const det=156*156-50*50
near(dc,.22*(-40*156+120*50)/det)
near(dr,.22*(-40*50+120*156)/det)
assert.ok(predict(model,input).raise>.25)
const hidden=[...input]
Object.defineProperty(hidden,'0',{get(){throw Error('read current label')}})
const saved=JSON.parse(JSON.stringify(model))
assert.equal(validModel(saved),true)
assert.deepEqual(predict(saved,hidden),predict(model,input))
assert.deepEqual(predict(saved,Float64Array.from(input).with(0,NaN)),predict(model,input))

// Changing the oldest 101 hands while keeping the last 5000 identical
// must change the fitted model. Hand counts include zero-opportunity rows.
const long=fit([...repeat(101,raises),...repeat(5000,balanced)])
const opposite=fit([...repeat(101,folds),...repeat(5000,balanced)])
assert.equal(long.fitRows,5101*8)
assert.ok(predict(long.model,input).raise>predict(opposite.model,input).raise)
const uneven=fit([balanced,blank,balanced,blank,raises])
assert.deepEqual([uneven.validation.trainRows,uneven.validation.holdRows,uneven.fitRows],[16,8,24])
for(const frames of [[],[blank],[raises],repeat(100,blank),[balanced,balanced,balanced,balanced,blank]]){
  const r=fit(frames)
  assert.ok(validModel(r.model))
  assert.ok(Number.isFinite(r.validation.loss))
  assert.equal(r.validation.loss,r.validation.baseline)
}
const tiny=fit([frame([2])])
assert.ok(predict(tiny.model,input).raise<.27)

// The minority class changes with relative position only. Check a real
// split, out-of-time loss selection, and the log-odds movement bounds.
const pair=Float64Array.from([...frame([2,2,2,2],1),...frame([0,0,0,0],3)])
const position=fit(repeat(100,pair))
assert.ok(position.validation.loss<position.validation.baseline)
assert.ok(position.model.trees.some(node=>node.length===4))
assert.equal(position.validation.loss,Math.min(...position.validation.scores.map(s=>s.loss)))
const left=predict(position.model,example(prior,1)),right=predict(position.model,input)
assert.ok(left.raise>right.raise)
for(const p of [left,right]){
  assert.ok(0<p.raise&&p.raise<=p.paid&&p.paid<1)
  for(const mass of [p.raise,p.paid-p.raise]){
    const ratio=(mass/(1-p.paid))/(.25/.5)
    assert.ok(ratio>=.5-1e-10&&ratio<=2+1e-10)
  }
}
for(const [paid,raise] of [[0,0],[1,0],[1,1],[.5,.5],[.5,0]]){
  const q=example({...prior,paid,raise},0)
  const p=predict(position.model,q)
  assert.ok(p.raise>=0&&p.raise<=p.paid&&p.paid<=1)
}

const bad=[null,{},[],{...saved,version:2},{...saved,type:'invalid'},
  {...saved,extra:null},{...saved,trees:[]},{...saved,trees:new Array(1)},
  ...[[.181,0],[NaN,0],[0,Infinity],[0,0,0],[11,0,[0,0],[0,0]],
    [0,31,[0,0],[0,0]],[7,1,[0,0],[0,0]],[0,0,null,null],
    [0,0,[0,0],[0,0,[0,0],[0,0,[0,0],[0,0]]]]].map(t=>({...saved,trees:[t]}))]
for(const candidate of bad)assert.equal(validModel(candidate),false)
for(const row of [new Float64Array(width-1),new Float64Array(10*width),[...folds],
  folds.with(0,-1),folds.with(1,.2),folds.with(width+2,.9),folds.with(7,Infinity)])
  assert.throws(()=>fit([...data,row]))
assert.throws(()=>predict(saved,input.with(2,.8)))
assert.throws(()=>predict({...saved,trees:[null]},input))
console.log('PASS full-history GBDT, temporal validation, exact refit, missing hands, restored models and bounded odds')
