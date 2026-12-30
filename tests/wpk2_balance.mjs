import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {BalanceSession,player} from '../tools/wpk9_balance/play.mjs'
import {solver,validate,balancedSeat} from '../tools/wpk9_balance/controller.mjs'
import {engineFusion,memory} from '../tools/wpk9_fusion/controller.mjs'
import {snapshot} from '../tools/wpk9_v2/engine.mjs'
const dir='versions/wpk9-v2/'
const demo=readFileSync(dir+'examples/balance.jsonl','utf8').trim().split('\n').map(JSON.parse)
const q=demo.at(-1)
const practice=new BalanceSession(2)
try{
  for(const item of demo.slice(1,-1))await practice.accept(item)
  const a=await practice.accept(q)
  assert.equal(a.balance.observed,14)
  assert.equal(a.route,'balance')
  assert.ok(a.balance.trust>0&&a.balance.weight>0)
  assert.equal(a.balance.posterior,a.balance.weight)
  assert.ok(a.actions.includes(a.action)&&!a.limited&&!a.fallback)
  const b=await practice.accept({...q,actions:[...q.actions,[2,'x'],[4,'r73']]})
  assert.equal(b.balance.priorActions,2)
  for(const k of ['weight','model','worst','upper','lower'])assert.equal(a.balance[k],b.balance[k])
  const j=a.actions.indexOf('x')
  const next=a.balance.weight*a.balance.target[j]/a.prob[j]
  assert.ok(Math.abs(b.balance.posterior-next)<1.e-10&&Math.abs(next-a.balance.weight)>1e-5)
  await assert.rejects(practice.accept({...q,hole:'AsAc'}))
}finally{practice.close()}

const {hand,...input}=q
const cold=player(2)
const ask=snapshot(input)
try{
  const r=await cold.analyze(ask)
  assert.equal(r.balance.weight,0)
  assert.equal(r.balance.lower,r.balance.worst)
  assert.deepEqual(r.balance.anchor,r.prob)
  const miss=await cold.analyze({...ask,actions:[...ask.actions,[2,'x'],[4,'r91']]})
  assert.equal(miss.balanceSkip,'off_tree')
  assert.ok(miss.fusion&&!miss.balance&&!miss.limited)
  const c=await cold.analyze({...ask,actions:[],seat:2,button:8,board:''})
  assert.ok(c.fusion&&!c.balance&&!c.limited)
}finally{cold.close()}

const missing=memory(),original=engineFusion()
const candidate=balancedSeat(2,{decision:original,tree:{async request(){return {skip:'timeout'}}}},
  missing,'balance','active')
try{
  const r=await candidate.analyze(ask)
  assert.ok(r.limited&&r.balanceSkip==='timeout'&&r.fusion&&r.actions.includes(r.action))
  assert.equal(candidate.stats().signals.balance.failed,1)
}finally{candidate.close();missing.close();original.close()}

const worker=solver()
const cards=[...'shdc'].flatMap(s=>[...'23456789TJQKA'].map(v=>v+s))
const histories=JSON.parse(readFileSync(dir+'fusion/defense.json')).rows
const sent=[]
try{
  for(const {view,counts,trust,completed} of histories.slice(0,9)){
    const deck=cards.filter(c=>!view.board.includes(c))
    const send=i=>{
      const z=snapshot({...input,...view,seed:41742+i,hole:deck[i]+deck[i+1]})
      delete z.continuation
      return {...z,op:'balance',policy:1,counts,trust,completed}
    }
    const state=send(0)
    const base=await worker.request(state)
    validate(state,base,base.actions)
    const other=await worker.request(send(4))
    for(const k of ['lower','upper','worst','weight','budget','model','modelAnchor'])
      assert.equal(base[k],other[k])
    const guarded=await worker.request({...state,policy:0})
    assert.equal(guarded.worst,base.lower)
    assert.deepEqual(guarded.prob,base.anchor)
    assert.throws(()=>validate(state,{...base,worst:base.lower-base.budget-1},base.actions))
    assert.throws(()=>validate(state,{...base,prob:base.prob.map(()=>1.2)},base.actions))
    sent.push(state)
  }
  const a=sent[0]
  for(const f of [x=>x.op='solve',x=>x.secret='AsAd',x=>x.trust[x.seat]=.1,x=>x.trust[0]=1.4,
    x=>x.counts[0][0]=-1,x=>x.budget_ms=2401,x=>x.hole=x.board.slice(0,4),x=>x.policy=3]){
    const z=structuredClone(a)
    f(z)
    await assert.rejects(worker.request(z))
  }
  assert.equal((await worker.request({...a,budget_ms:1})).skip,'timeout')
}finally{worker.close()}
console.log('PASS river strategy, conditional mixture after own move, public ranges, controls, off-tree and 8 invalid inputs')

