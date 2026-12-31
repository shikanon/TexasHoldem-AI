import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,read} from '../tools/wpk9/config.mjs'
import {fit,replay,validate} from '../tools/wpk9_focus/calibrate.mjs'
import {tail} from '../tools/wpk9_focus/tail.mjs'

const m=read(join(root,'tools/wpk9_focus/model.json'))
const r=read(join(root,'reports/wpk9-focus-calibration.json'))
validate(m,r)
assert.equal(tail(m,m.cutoff),m.alpha)
let last=1
for(let i=0;i<=10000;i++){
  const x=i/10000,p=tail(m,x)
  assert.ok(p>=0&&p<=last)
  assert.equal(p<m.alpha,x>m.cutoff)
  last=p
}
assert.throws(()=>tail(m,NaN))
assert.throws(()=>fit(Array(7999).fill(0)))
assert.throws(()=>fit(Array(8000).fill(0).with(0,Infinity)))
const maxima=[...Array(700).fill(.9),...Array(7300).fill(.3)]
const tied=fit(maxima)
assert.equal(tied.cutoff,.3)
assert.equal(tail(tied,.3),1)
assert.ok(tail(tied,.31)<.1)
assert.equal(maxima[0],.9)
for(const mutate of [
  (a,b)=>a.quantiles[90]++,
  (a,b)=>b.training.exceed++,
  (a,b)=>b.panels.Abrupt.early.changing.rate++,
  (a,b)=>b.panels.Gradual.post.newStyle.n++,
  (a,b)=>b.stableBlocks.pop(),
  (a,b)=>{b.controlsHash='unrelated'}
]){
  const a=structuredClone(m),b=structuredClone(r)
  mutate(a,b)
  assert.throws(()=>validate(a,b))
}

// An action cannot affect its own hand-start feature. No private cards,
// outcomes or hero observations can contribute to a member's score.
const hidden=()=>assert.fail('read hidden state')
async function series(change){
  const ledger=Array.from({length:105},(_,j)=>({get net(){return hidden()},
    request:{button:8,actions:[[2,'c'],[3,j<88||!change?'f':'r24']]}}))
  const reader={async request(req){
    return {get net(){return hidden()},actions:req.actions.map(([seat,action])=>({
      seat,action,street:0,call:6,pot:42,can_raise:true,get hole(){return hidden()}
    }))}
  }}
  const scores=[]
  await replay({ledger},0,reader,(hand,v)=>{
    assert.equal(hand,scores.length+1)
    assert.deepEqual(v.slice(1),Array(7).fill(0))
    scores.push(v[0])
  })
  return scores
}
const old=await series(false),fresh=await series(true)
assert.deepEqual(old.slice(0,89),fresh.slice(0,89))
assert.ok(fresh.slice(89).some((v,k)=>v>old[89+k]))
console.log('PASS V6 stable calibration, empirical tails, held-out counts and causal prefix isolation')
