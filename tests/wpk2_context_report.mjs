import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {assess,step,validate} from '../tools/wpk9_context/report.mjs'

const by=f=>Object.fromEntries(['v1','v2','v3'].map(k=>[k,f()]))
const metric=()=>({delta:by(()=>({mean:5,lower:3,simultaneous95:{lower:1}}))})
const good={post:metric(),multi:metric(),stable:metric(),all:metric(),
  timing:by(()=>({limited:0,fallbacks:0,timeouts:0,atLeast3000Ms:0}))}
assert.ok(assess(good).v3.passed)
for(const key of ['multi','post','all','stable','limited','fallbacks','timeouts','atLeast3000Ms']){
  const s=structuredClone(good)
  if(['post','multi'].includes(key))s[key].delta.v2.simultaneous95.lower=0
  else if(s[key])s[key].delta.v2.mean=-.001
  else s.timing.v2[key]=1
  const verdict=assess(s)
  assert.ok(!verdict.v2.passed&&verdict.v1.passed&&verdict.v3.passed,key)
}
const values=Array.from({length:64},(_,i)=>i*100)
const d=step({delta:{v1:{diffs:values},v2:{diffs:values.map((v,i)=>v+i%2)}}},'v1','v2')
assert.equal(d.mean,.5)
assert.equal(d.ties,32)
assert.ok(d.lower>.3&&d.upper<.7)

const result=JSON.parse(readFileSync(new URL('../reports/wpk9-context-match.json',import.meta.url)))
validate(result)
for(const breakReport of [
  r=>{r.main.scores.multi.delta.v1.simultaneous95.lower+=1},
  r=>{r.promotion.changedDefault=true},
  r=>{r.audit.main.overlap=1},
  r=>{r.forecast.controlsHash='different'},
  r=>{r.matched.scores.post.arms.active.chips++},
  r=>{r.increments.post.v2MinusV1.mean++},
  r=>{r.runouts.scores.multi.arms.v3.locked.turn++}
]){
  const copy=structuredClone(result)
  breakReport(copy)
  assert.throws(()=>validate(copy))
}
console.log('PASS decision gates, paired increments, summary integrity and disjoint decks')
