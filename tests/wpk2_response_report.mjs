import assert from 'node:assert/strict'
import {read,sha} from '../tools/wpk9/config.mjs'
import {validate} from '../tools/wpk9_response/report.mjs'

const r=read(new URL('../reports/wpk9-response-match.json',import.meta.url))
validate(r)
for(const edit of [
  x=>{x.sources['tests/wpk2_response_audit.py']='changed'},
  x=>{x.plan.extension.profiles.wideSmall[0]++},
  x=>{x.result.scores.post.delta.v5.simultaneous95.lower=1e7},
  x=>{delete x.result.scores.multi.delta.v5.simultaneous95},
  x=>{x.result.scores.stable.delta.v5.mean++},
  x=>{x.result.scores.panels.Gradual.windows.mid.delta.v5.diffs[3]++},
  x=>{x.result.scores.timing.v5.trace.attempted++},
  x=>{x.result.response.Return.stages.pre.quality++},
  x=>{x.result.scores.multi.delta.v5.overlap.both.count++},
  x=>{x.result.scores.timing.active.account.tableFeeChips++},
  x=>{x.audit.contributions.multi.three.arms.active.count++},
  x=>{x.audit.contributions.postMulti.noOpportunity.delta.v5.diffs[0]++},
  x=>{x.audit.firstChange.Abrupt.sharedHands++},
  x=>{x.audit.speed.post.v5.diffs[1]++},
  x=>{x.audit.matchedPrefixHands--},
  x=>{x.audit.controlsHash='different'},
  x=>{x.audit.overlap=1},
  x=>{x.result.assessment.changedDefault=true}
]){
  const copy=structuredClone(r)
  edit(copy)
  // Recompute the envelope digest to exercise the underlying numeric checks.
  copy.evidenceHash=sha([copy.plan,copy.result,copy.audit])
  assert.throws(()=>validate(copy))
}
assert.throws(()=>validate({...r,evidenceHash:'stale'}))
console.log('PASS V5 provenance, paired panels, evidence totals, speed contrasts and protected intervals')
