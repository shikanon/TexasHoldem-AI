// Verify the published ablation without access to private ledger directories.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,read,sha,hashFile,sum} from '../tools/wpk9/config.mjs'
import {by,design,ids} from '../tools/wpk9_capacity/protocol.mjs'
import {mean,paired,select,score} from '../tools/wpk9_capacity/scoring.mjs'
import {example} from '../tools/wpk9_offline/train.mjs'

const study=read(join(root,'reports/wpk9-capacity.json'))
const {audit,training:t}=study
const timing=read(join(root,'reports/wpk9-full-timing.json'))
assert.deepEqual(t.design,design)
assert.equal(sha(t.design),t.protocolHash)
assert.equal(t.protocolHash,'be5953eaffadfdc4754db722367416a21d7398acdf9966cc758b38423c0bfb7c')
assert.equal(t.archives,sha(timing.data.sources))
assert.equal(t.runs.at(-1).current,timing.timings[11800].seedHash)
assert.deepEqual(t.runs.map(r=>r.hands),[1400,5600,11800])
assert.equal(t.runs.at(-1).inSample.current.n,94212)
for(const [path,h] of Object.entries(study.code))assert.equal(hashFile(join(root,path)),h,path)
for(const [k,h] of Object.entries(t.sources))assert.equal(hashFile(join(root,'tools/wpk9_capacity',k+'.mjs')),h)
assert.equal(study.planHash,audit.planHash)
assert.equal(new Set(study.blocks).size,18)
assert.equal(study.verified,7200)
assert.equal(audit.distinctDeals,3600)
assert.equal(audit.checkedSwitches,144)
assert.deepEqual(audit.disjointFrom,{HybridDev2:1800,CalDev1:1600,FullExam1:7200})
assert.equal(t.folds.length,8)
for(const [i,f] of t.folds.entries()){
  assert.equal(f.trained,5400+Math.floor(i/2)*1600)
  assert.equal(f.first,5401+i*800)
  assert.ok(f.trained<f.first)
  assert.equal(f.last,f.first+799)
}
assert.deepEqual(t.selection,select(by(ids,id=>t.folds.map(f=>f.scores[id].log))))
// Prefer the simpler candidate when tied, and when the estimated
// advantage of the more complex one is smaller than a paired SE.
assert.equal(select(by(ids,()=>[1,1,1,1])).choice,'online')
assert.equal(select(by(ids,id=>id==='deep'?[1,1,1,1]:[1.1,1,1.1,.85])).choice,'online')
const frame=Float64Array.from(example({paid:.4,raise:.1,weights:[.25,.25,.25,.25]},1,1))
const control=score(by(ids,()=>null),[frame]).online
for(const [k,v] of Object.entries({log:-Math.log(.3),brier:.36+.49+.01,raise:.01,paid:.36}))
  assert.ok(Math.abs(control[k]-v)<1e-12,k)
for(const {hands} of design.steps)for(const label of design.labels){
  const panel=study.study[hands][label]
  assert.equal(panel.all.nobs,sum(study.counts[label]))
  assert.ok(panel.early.nobs<=18*20*4&&panel.later.nobs<=18*80*4&&panel.stablePost.nobs<=18*100*4)
  for(const [section,row] of Object.entries(panel)){
    assert.equal(row.nobs,study.study[11800][label][section].nobs)
    assert.deepEqual(row.scores.online,study.study[11800][label][section].scores.online)
    for(const id of ids){
      const scores=row.scores[id],xs=row.blockLoss[id]
      assert.equal(xs.length,18)
      assert.equal(mean(xs),scores.log)
      assert.ok(scores.brier>=scores.paid+scores.raise&&scores.brier<=2&&scores.log>0)
      if(id==='current')continue
      const primary=section==='all'&&hands===11800&&['wide','deep'].includes(id)
      assert.deepEqual(row.vsCurrent[id],paired(xs,row.blockLoss.current,primary?4:1))
    }
  }
}
for(const id of ['wide','deep'])assert.equal(study.passes[id],design.labels.every(l=>{
  const d=study.study[11800][l].all.vsCurrent[id]
  return d.upper!==null&&d.upper<0
}))
assert.equal(study.promoted,false)
console.log('PASS capacity study, isolated folds, matched log losses, adjusted comparisons and unchanged policy')
