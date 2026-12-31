import assert from 'node:assert/strict'
import {read} from '../tools/wpk9/config.mjs'
import {validate} from '../tools/wpk9_guard/report.mjs'

const r=read(new URL('../reports/wpk9-guard-match.json',import.meta.url))
validate(r)
for(const alter of [
  v=>{v.result.scores.multi.delta.v4.simultaneous95.lower+=1},
  v=>{v.result.scores.post.delta.v4.diffs.reverse();v.result.scores.post.delta.v4.diffs[0]++},
  v=>{v.result.assessment.changedDefault=true},
  v=>{v.audit.speed.early.v4.diffs[0]++},
  v=>{v.audit.overlap=1},
  v=>{v.driftHash='unmatched'},
  v=>{v.result.guard.Abrupt.sharedHands++},
  v=>{v.replay.conditional.post.arms.v4.bb100++},
  v=>{v.replay.effect.later.observed.diffs[0]++},
  v=>{v.result.scores.timing.v4.trace.moved++},
  v=>{v.audit.contributions.multi.three.arms.v4.count++}
]){
  const copy=structuredClone(r)
  alter(copy)
  assert.throws(()=>validate(copy))
}
console.log('PASS V4 audit, interval family, held-out repricing, paired changes and drift identity')
