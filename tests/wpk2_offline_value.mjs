import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {assets} from '../tools/wpk9_combined/controller.mjs'
import {loadRoom} from '../tools/wpk9_v2/engine.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const dir=join(root,'versions/wpk9-v2')
const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
env.WPK9_PREFLOP_FILE=loadRoom(0).file
env.WPK9_HISTORY_FILE=join(dir,'history/history.wph')
env.WPK9_TABLE_FILE=join(dir,'table/table.wpt')
env.WPK9_TABLE_PRICING=JSON.stringify(assets('full').pricing)
const create=binary=>new Worker({binary:join(root,'build/wpk2_'+binary),env,timeoutMs:2800})
const [base,offline]=['recalibrated','offline'].map(create)
const states=readFileSync(join(dir,'examples/public.jsonl'),'utf8').trim().split('\n').map(JSON.parse)
  .filter(q=>q.mode==='flop_only'&&q.seat===2)
const seats=Array.from({length:9},(_,i)=>i)
const state=(q,done=50)=>{
  const trust=seats.map(s=>s===q.seat||!done?0:.75)
  return {...q,op:'offline',reserve:true,completed:done,trust,
    pressure:trust.map(t=>t/2),forecast:trust.map(t=>t?[.61,.41,.2]:[0,0,0]),
    counts:trust.map(t=>t?[35,20,35,12,...Array(20).fill(0)]:Array(24).fill(0))}
}
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-6,x+' differs from '+y)
let guarded=0
const routes=new Set()
try{
  const cold=await offline.request(state(states[0],0))
  assert.equal(cold.fusion.weight,0)
  assert.equal(cold.fusion.valueEdge,null)
  assert.equal(cold.fusion.valueSpread,null)
  const multi={...states[1],actions:states[1].actions.with(1,[3,'c'])}
  for(const q of [...states,multi]){
    const z=state(q)
    const original=await base.request({...z,op:'recalibrated',reserve:false})
    const direct=await offline.request({...z,reserve:false})
    assert.equal(direct.fusion.valueScale,1)
    assert.equal(direct.fusion.riskScale,1)
    assert.deepEqual(direct.prob,original.prob)
    assert.equal(direct.action,original.action)
    const old=await base.request({...z,op:'recalibrated'})
    const r=await offline.request(z),f=r.fusion
    assert.ok(!r.limited&&r.actions.includes(r.action))
    assert.deepEqual(f.reference,old.fusion.reference)
    assert.deepEqual(f.response,old.fusion.response)
    assert.ok(f.valueScale>=0&&f.valueScale<=1)
    near(f.riskScale,f.valueScale*old.fusion.riskScale)
    near(f.weight,f.valueScale*old.fusion.weight)
    assert.ok(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5)
    assert.equal(f.valueEdge,direct.fusion.valueEdge)
    assert.equal(f.valueSpread,direct.fusion.valueSpread)
    if(!f.considered){
      assert.equal(f.valueEdge,null)
      assert.equal(f.valueSpread,null)
      continue
    }
    routes.add(r.route)
    assert.ok(Number.isFinite(f.valueEdge)&&Number.isFinite(f.valueSpread)&&f.valueSpread>=0)
    if(f.valueEdge<=0)assert.equal(f.valueScale,0)
    if(f.weight<old.fusion.weight-1e-6)guarded++
  }
  assert.ok(guarded>0)
  assert.ok(['heads','multi','table'].every(route=>routes.has(route)))
}finally{offline.close();base.close()}
console.log('PASS offline policy value, direct parity, table and heads-up/multiway search caps')
