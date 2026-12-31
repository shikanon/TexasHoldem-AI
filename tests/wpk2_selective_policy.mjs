import assert from 'node:assert/strict'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {guardSeat} from '../tools/wpk9_guard/controller.mjs'
import {selectiveSeat} from '../tools/wpk9_selective/controller.mjs'
import {developmentSeat} from '../tools/wpk9_selective/layers.mjs'
import {readFileSync} from 'node:fs'

const {mode}=JSON.parse(readFileSync(new URL('../tools/wpk9_selective/model.json',import.meta.url)))
assert.throws(()=>selectiveSeat(-1))
const stack=Array(9).fill(600)
const q=(actions=[],board='',hole='AcJd',seed=3388444)=>snapshot({
  ...rules[0],seat:2,button:8,stack,seed,actions,board,hole})
const ref=new Worker({binary:'build/wpk2_public'}),active=guardSeat(2),old=developmentSeat(2,mode),fresh=selectiveSeat(2)
const open=[[2,'r18'],...[3,4,5,6,7].map(i=>[i,'f'])]
const flop=[...open,[8,'c'],[0,'f'],[1,'c'],[1,'x']]
const heads=[...open,[8,'f'],[0,'f'],[1,'c'],[1,'x']]
const slow=[...flop,[2,'x'],[8,'x'],[1,'r24'],[2,'f'],[8,'f']]
const fast=[...open,[8,'r60'],[0,'f'],[1,'c'],[2,'c'],[1,'x'],[2,'x'],[8,'r90'],[1,'f'],[2,'f']]
async function compare(req){
  const a=await active.analyze(req),b=await fresh.analyze(req),g=b.fusion.selective7,f=b.fusion
  const dev=await old.analyze(req)
  assert.equal(dev.action,b.action)
  assert.deepEqual(dev.prob,b.prob)
  assert.deepEqual(dev.fusion,f)
  assert.equal(g.error,false,g.reason)
  assert.equal(g.original,a.fusion.guard4.original)
  assert.equal(g.moved,g.original!==b.action)
  assert.equal(f.observed,fresh.stats().hands)
  assert.ok(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&f.weight<=.93*f.confidence+1e-7)
  assert.equal(g.priced,g.samples>=16)
  if(!req.board){
    assert.ok(!g.priced&&g.mix<=.65&&g.samples===0)
    if(g.accepted)assert.ok(g.attempted&&g.strength>0&&g.mix>0&&g.mix<=g.strength)
  }else if(g.accepted)assert.ok(g.priced&&g.attempted&&g.mix>0&&g.edge>0)
  if(req.board||!g.accepted){
    assert.equal(a.action,b.action)
    assert.deepEqual(a.prob,b.prob)
  }else assert.ok(b.prob.reduce((s,v,i)=>s+Math.abs(v-a.prob[i])/2,0)<=.12+1e-6)
  return b
}
try{
  assert.equal((await compare(q())).fusion.selective7.attempted,false)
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
  assert.ok(x.fusion.selective7.attempted)
  assert.ok(x.fusion.selective7.accepted)
  assert.equal(x.fusion.selective7.priced,false)
  assert.deepEqual(x.prob,y.prob)
  assert.equal(x.fusion.selective7.edge,y.fusion.selective7.edge)
  assert.throws(()=>fresh.observe({...publicRows[0],sequence:94}))
  await assert.rejects(fresh.analyze({...req,seat:3}))
  assert.equal(fresh.stats().hands,94)
  assert.equal(fresh.stats().errors,0)
  console.log('PASS V7 selected-policy parity, public feedback, cold start, preflop caps and unchanged postflop')
}finally{active.close();old.close();fresh.close();ref.close()}
