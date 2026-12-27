import assert from 'node:assert/strict'
import {plan,assess,qualified} from '../vision/eval/suite.mjs'
import {readFileSync} from 'node:fs'
const deals=new Set()
for(const [split,n] of [['pilot',100],['validation',1000],['holdout',10800]]){
  const schedule=plan(split)
  assert.equal(schedule.reduce((x,v)=>x+v.hands,0),n)
  for(const {seed} of schedule){assert(!deals.has(seed));deals.add(seed)}
  if(split==='holdout'){
    for(const a of [3,6])for(const m of ['flop_only','every_hand','fixed100'])
      for(let hero=0;hero<9;hero++)
        assert.equal(schedule.filter(x=>x.mode===m&&x.ante===a&&x.hero===hero).length,2)
  }
  const missing=assess(schedule,[])
  assert.equal(missing.passed,false)
  assert.equal(missing.overall.missingHands,n)
  assert.equal(missing.overall.economics.heroNetDelta,null)
}
assert.throws(()=>plan('training'))
const cfg=plan('pilot')[0]
const pilot={
  ...cfg,policy:{seed:29,iterations:169,budget_ms:1900,continuation:'blueprint'},requested:100,
  complete:true,attempts:100,confirmed:100,submissionMs:Array(100).fill(10),
  summary:{hands:100,hero:0,heroNet:0,heroTotal:0,fee:111,decisions:100,submitted:100,verified:100,
    opportunities:100,mismatches:0,pending:0,invalidReceipts:0,ledgerComplete:true,
    latencyMs:{n:100,p95:10,max:10}},
  comparison:{paired:true,hands:100,comparedDecisions:100,frozenVerified:true,heroNetDelta:0,heroTotalDelta:0,feeDelta:0}
}
assert.ok(qualified(pilot))
assert.equal(qualified({...pilot,unknown:true}),false)
assert.equal(qualified({...pilot,attempts:101}),false)
assert.equal(qualified({...pilot,complete:false}),false)
assert.equal(assess([cfg],[{...pilot,submissionMs:undefined}]).passed,false)
assert.throws(()=>assess([cfg],[{...pilot,seed:73}]))
assert.equal(assess([cfg],[pilot]).passed,true)
if(process.argv[2]){
  const r=JSON.parse(readFileSync(process.argv[2],'utf8'))
  assert.equal(assess([cfg],[r]).passed,true)
}
console.log('vision suite: split, missing samples, metadata, timing and safety gates passed')
