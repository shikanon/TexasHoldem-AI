// Portable checks on anonymized results; no private decks or native
// executable needed. The independent Python path validates the raw data.
import assert from 'node:assert/strict'
import {read,sha,root,hashFile} from '../tools/wpk9/config.mjs'
import {join} from 'node:path'
import {critical,blockMean} from '../tools/wepoker9_rating.mjs'

const load=part=>read(join(root,'reports/wpk9-hybrid-'+part+'.json'))
const {dev,test,decision}=load('match')
const {scores:s,planHash,plan:{config:c,extension:e}}=test
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-7,`${x} ≠ ${y}`)
assert.deepEqual([c.blocks,c.rotations,c.switch_at,c.hands,c.room_ids,c.balance,c.budget_ms],
  [54,1,200,500,[0],'carry',2400])
assert.deepEqual([dev.verified,test.verified,s.all.arms.hybrid.hands,s.post.arms.hybrid.hands],
  [21600,216000,108000,48600])
assert.equal(e.selection.mode,'initiative')
assert.equal(e.selection.planHash,dev.planHash)
assert.equal(e.selection.stage,'locked')
assert.equal(decision.eligibleForPromotion,false)
const t=critical(c.blocks-1,.025)
const ci=d=>{
  assert.equal(d.diffs.length,c.blocks)
  const v=blockMean(d.diffs,t)
  for(const k of ['mean','se','lower','upper'])near(d[k],v[k])
}
const w=load('windows'),m=load('matched'),r=load('reaction'),a=load('runouts')
for(const report of [w,m,r,a]){
  assert.equal(report.planHash,planHash)
  assert.equal(report.records,sha(test.digests))
  assert.ok(!/"(request|stack|hole|user_id|session_id|roster|board|ledger|actions|cards|turns|net|times|show)":/.test(JSON.stringify(report)))
}
assert.equal(a.driver,hashFile(join(root,'tools/wpk9_v2/runouts.mjs')))
for(const [k,v] of Object.entries(a.panels)){
  const ref=s[k]??s.panels[k][k==='R'?'all':'post']
  for(const id of ['active','hybrid'])near(v.arms[id].raw,ref.arms[id].bb100)
  ci(v.adjustedDelta)
  near(v.adjustedDelta.mean,v.arms.hybrid.adjusted-v.arms.active.adjusted)
}
const windows=w.results.hybrid
for(const [k,rows] of Object.entries(windows)){
  const base=k==='pooled'?s.post:s.panels[k].post
  near(rows.post.delta.mean,base.delta.hybrid.mean)
  let sum=0,n=0
  for(const v of [rows.first20,rows.next30,rows.next50,rows.remaining]){
    near(v.delta.mean,v.candidate-v.active)
    near(v.delta.mean,v.large.mean+v.other.mean)
    assert.equal(v.large.n+v.other.n,v.n)
    sum+=v.delta.postContribution;n+=v.n
  }
  assert.equal(n,base.arms.active.hands)
  near(sum,rows.post.delta.mean)
}
assert.equal(windows.Wave.byPhase.length,6)
for(const group of [Object.values(windows.Wave.byDirection),windows.Wave.byPhase])
  near(group.reduce((z,v)=>z+v.delta.postContribution,0),windows.Wave.post.delta.mean)
assert.equal(w.overlap.paired.hybrid.throughFirst50.exactBlocks,c.blocks)
for(const [label,periods] of Object.entries(m.panels)){
  for(const [key,v] of Object.entries(periods)){
    ci(v)
    near(v.mean,v.hybrid-v.active)
    if(label!=='pooled'&&['post','first20','first50'].includes(key))
      near(v.active,s.panels[label][key].arms.active.bb100)
    if(label==='pooled')for(const id of ['active','hybrid'])
      near(v[id],.5*(m.panels.Swaps[key][id]+m.panels.Reverse[key][id]))
  }
}
for(const periods of Object.values(r.panels))for(const v of Object.values(periods)){
  assert.ok(v.n>0&&v.hits<=v.n)
  near(v.hits/v.n,v.observed)
  for(const k of ['active','hybrid','activeBrier','hybridBrier','correction'])
    assert.ok(v[k]>=0&&v[k]<=1)
  const d=v.pairedBrierGain
  near(d.lower,d.mean-t*d.se)
  near(d.upper,d.mean+t*d.se)
}
console.log('PASS linked holdout, matched prefix, behavior forecasts, all-in integration and time windows')
