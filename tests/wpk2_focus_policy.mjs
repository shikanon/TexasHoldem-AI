import assert from 'node:assert/strict'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {responseSeat} from '../tools/wpk9_response/controller.mjs'
import {guardSeat} from '../tools/wpk9_guard/controller.mjs'
import {focusSeat,relevance,focusEvidence,price} from '../tools/wpk9_focus/controller.mjs'

const stack=Array(9).fill(600)
const q=(actions=[],board='',hole='AcJd',seed=3388444)=>snapshot({
  ...rules[0],seat:2,button:8,stack,seed,actions,board,hole})
const path=q([[2,'r18'],[3,'c'],[4,'f'],[5,'r60'],[6,'c'],[7,'f'],[8,'f'],[0,'f'],[1,'f']])
assert.deepEqual(relevance(path),[0,0,0,.5,0,1,.75,0,0])
assert.equal(relevance({...path,stack:stack.with(6,33)})[6],.375)
assert.equal(relevance(q())[0],.5)
const values=Array(9).fill(.1),rows=values.map(()=>({quality:1}))
assert.equal(focusEvidence(q(),rows,values).strength,0) // many weak seats
assert.equal(focusEvidence(path,rows,values.with(2,1).with(7,1)).strength,0)
const held=values.with(5,1).with(6,1)
assert.equal(focusEvidence(path,rows,held).target,5)
assert.equal(focusEvidence(path,rows.with(5,{quality:0}),held).target,6)
assert.equal(focusEvidence(path,rows.with(5,{quality:0}),held).strength,.75)
assert.throws(()=>relevance({...path,board:'Ac3s6d'}))
assert.throws(()=>focusSeat(9))
const base={actions:['x','r24'],action:'x',prob:[.8,.2],fusion:{
  weight:.7,reference:[.8,.2],response:[.8,.2],confidence:.9,tvBudget:.5,costBudget:.1,
  cost:0,observed:80,base:'x'}}
const alt=structuredClone(base)
alt.fusion.response=[.3,.7];alt.prob=[.45,.55]
const study={actions:base.actions,scores:[0,.4],errors:[0,.1],samples:90,limited:false}
const seed=Math.floor(.76*2**31)
const p=price(base,alt,study,1,seed)
assert.ok(Math.abs(p.edge-.105)<1e-12&&Math.abs(p.decision.prob[1]-.32)<1e-12)
assert.equal(p.decision.action,'r24')
assert.equal(base.action,'x')
assert.ok(Math.abs(price(base,alt,{...study,scores:[50,50.4]},1,seed).mix-p.mix)<1e-12)
for(const s of [{scores:[.4,0]},{errors:[0,.45]},{scores:[12,12]}])
  assert.equal(price(base,alt,{...study,...s},1,seed).decision,base)
for(const s of [{samples:10},{actions:['f','c']},{errors:[0,NaN]},{limited:true}])
  assert.throws(()=>price(base,alt,{...study,...s},1,seed))
assert.throws(()=>price(base,{...alt,route:'unknown'},study,1,seed))
assert.equal(price(base,alt,study,0,seed).mix,0)

const ref=new Worker({binary:'build/wpk2_public'}),active=guardSeat(2),old=responseSeat(2),fresh=focusSeat(2)
const open=[[2,'r18'],...[3,4,5,6,7].map(i=>[i,'f'])]
const flop=[...open,[8,'c'],[0,'f'],[1,'c'],[1,'x']]
const heads=[...open,[8,'f'],[0,'f'],[1,'c'],[1,'x']]
const slow=[...flop,[2,'x'],[8,'x'],[1,'r24'],[2,'f'],[8,'f']]
const fast=[...open,[8,'r60'],[0,'f'],[1,'c'],[2,'c'],[1,'x'],[2,'x'],[8,'r90'],[1,'f'],[2,'f']]
async function compare(req){
  const a=await active.analyze(req),b=await fresh.analyze(req),g=b.fusion.focus6,f=b.fusion
  assert.equal(g.error,false,g.reason)
  assert.equal(g.original,a.fusion.guard4.original)
  assert.equal(g.moved,g.original!==b.action)
  assert.equal(f.observed,fresh.stats().hands)
  assert.ok(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&f.weight<=.93*f.confidence+1e-7)
  if(g.accepted)assert.ok(g.priced&&g.attempted&&g.mix>0&&g.edge>0&&g.samples>=16)
  if(req.board||!g.accepted){
    assert.equal(a.action,b.action)
    assert.deepEqual(a.prob,b.prob)
  }else assert.ok(b.prob.reduce((s,v,i)=>s+Math.abs(v-a.prob[i])/2,0)<=.12+1e-6)
  return b
}
try{
  assert.equal((await compare(q())).fusion.focus6.attempted,false)
  const publicRows=[]
  for(const actions of [slow,fast])publicRows.push(await ref.request({op:'complete',button:8,stack,actions}))
  for(let sequence=1;sequence<=94;sequence++){
    const receipt={...publicRows[+(sequence>88)],sequence,
      get privateCards(){assert.fail('read private')},get net(){assert.fail('read payoff')}}
    active.observe(receipt);old.observe(receipt);fresh.observe(receipt)
  }
  for(const line of [heads,flop])await compare(q(line,'Js2h9d'))
  const req=q([],'','5h5c')
  const x=await compare(req),y=await compare({...req,seed:1990000000})
  assert.ok((await old.analyze(req)).fusion.response5.attempted)
  assert.ok(x.fusion.focus6.priced)
  assert.deepEqual(x.prob,y.prob)
  assert.equal(x.fusion.focus6.edge,y.fusion.focus6.edge)
  assert.throws(()=>fresh.observe({...publicRows[0],sequence:94}))
  await assert.rejects(fresh.analyze({...req,seat:3}))
  assert.equal(fresh.stats().hands,94)
  assert.equal(fresh.stats().errors,0)
  console.log('PASS V6 role, null, utility, common draws, isolation, cold start and unchanged postflop')
}finally{active.close();old.close();fresh.close();ref.close()}
