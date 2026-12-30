import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {lanes,dual,witness,request} from '../tools/wpk9_envelope/ranges.mjs'
import {certify,engines,seatPlayer} from '../tools/wpk9_envelope/controller.mjs'
import {verify} from '../tools/wpk9_envelope/study.mjs'
import {difference,verify as checkMatch} from '../tools/wpk9_envelope/trial.mjs'
import {Session} from '../tools/wpk9_session/cli.mjs'
const file=k=>'versions/wpk9-v2/envelope/'+k+'.json'
const data=k=>JSON.parse(readFileSync(file(k),'utf8'))
const near=(a,b)=>assert(Math.abs(a-b)<1e-7)
function enumerate(p,x,c){
  let peak=-Infinity
  for(let j=0;j<p.length;j++)for(let bits=0;bits<2**p.length;bits++){
    let got=0,value=0
    for(let i=0;i<p.length;i++)if(i!==j&&(bits>>i&1)){
      got+=p[i]*c
      value+=p[i]*c*x[i]
    }
    if(got<=1+1e-9&&got+p[j]*c>=1-1e-9)peak=Math.max(peak,value+x[j]*(1-got))
  }
  return peak
}
for(const p of [[.02,.04,.7,.24],[0,.3,.1,.6],[.25,.25,.25,.25],[0,1,0,0]]){
  for(const x of [[-3,-4,0,0],[.01,0,.01,0],[-2.123,-.1,-.2,-.3],[4,-3,1,6]]){
    for(const cap of [1,1.01,1.5,2,2.95,4,50])near(dual(p,x,cap),enumerate(p,x,cap))
  }
}
assert.throws(()=>dual([.8,.1],[1,2],2))
assert.throws(()=>dual([1],[NaN],2))
assert.throws(()=>dual([1],[1],.99))
const historic=data('development')
verify(historic,'development')
for(const mutate of [
  r=>r.rows[0].generations[1].e.after.bound+=.1,
  r=>r.rows[2].counts[0][0]++,
  r=>r.rows[3].generations[0].transfer[0][0]=1e8,
  r=>r.result.all.river1.base.miss++,
  r=>r.rows[2].generations[1].fit[0]=Infinity
]){
  const bad=structuredClone(historic)
  mutate(bad)
  assert.throws(()=>verify(bad,'development'))
}
const lab=lanes()
try{
  for(const i of [0,9,45,79]){
    const {generations,...q}=historic.rows[i]
    const next=await lab.measure(q)
    assert.deepEqual(next.generations,generations)
  }
}finally{lab.close()}
const proof=engines('river1',true)
try{
  const q=request(historic.rows[0])
  const r=await proof.tree.request(q)
  witness(r.envelope)
  for(const change of [
    x=>x.proof.cards[1]=x.proof.cards[0],
    x=>x.proof.hero[1]=-.1,
    x=>x.proof.prior[0][0]=1,
    x=>x.proof.after[0]=1e8,
    x=>x.proof.before[42]=1e8,
    x=>x.after.stress4++,
    x=>x.before.bound+=1
  ]){
    const e=structuredClone(r.envelope)
    change(e)
    assert.throws(()=>{
      witness(e)
      certify(e,r.lower,r.worst,r.budget,r.weight,r.model)
    })
  }
  // Cold observations must agree exactly with pure defense.
  q.policy=0
  const cold=await proof.tree.request(q)
  assert.equal(cold.envelope.extra,0)
  assert.equal(cold.weight,0)
  near(cold.envelope.after.bound,0)
  witness(cold.envelope)
  await assert.rejects(proof.tree.request({...q,opponent_cards:'2c3s'}))
}finally{proof.close()}
const example=readFileSync('versions/wpk9-v2/examples/balance.jsonl','utf8').trim().split('\n').map(JSON.parse)
for(const id of ['river1','river2']){
  const s=new Session(example[0].seat,seat=>seatPlayer(seat,id))
  try{
    let r
    for(const item of example.slice(1))r=await s.accept(item)
    assert(r.balance&&r.balance.envelope&&!r.balance.envelope.proof&&!r.fallback&&!r.limited)
    assert(r.actions.includes(r.action))
    const t=r.balance
    assert(t.envelope.after.bound<t.budget+1e-6)
    const shot=example.at(-1)
    const next=await s.accept({...shot,actions:[...shot.actions,[2,'x'],[4,'r73']]})
    const k=r.actions.indexOf('x')
    assert.equal(next.balance.priorActions,2)
    assert.deepEqual(next.balance.envelope,t.envelope)
    near(next.balance.posterior,r.prob[k]>0?t.weight*t.target[k]/r.prob[k]:0)
  }finally{s.close()}
}
const t={street:'river',live:2,method:'wpk2_resolve',limited:false}
const hand=(act,x)=>({request:{actions:[[2,act]]},turns:[t],net:[0,-x,x]})
const root={cards:'same',rot:0,chips:5,ledger:[hand('x',0),hand('x',3),hand('x',2)]}
const opp={...root,chips:8,ledger:[hand('x',0),hand('r21',7),hand('f',1)]}
assert.deepEqual(difference(root,root),[5,5,0,0,0,0])
assert.deepEqual(difference(root,opp),[5,8,2,4,-1,0])
const fail=structuredClone(opp)
fail.ledger[1].turns[0].street='turn'
assert.deepEqual(difference(root,fail),[5,8,2,4,-1,1])
assert.throws(()=>difference(root,{...opp,cards:'other'}))
if(existsSync(file('holdout')))verify(data('holdout'),'holdout')
if(existsSync(file('match'))){
  const r=data('match')
  checkMatch(r)
  r.panels[1].paths[0][0][0]++
  assert.throws(()=>checkMatch(r))
}
console.log('PASS independent risk checks, 112 finite optimizations, three generations, warm and cold controls')
