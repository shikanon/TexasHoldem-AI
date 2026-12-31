import assert from 'node:assert/strict'
import {read,sha} from '../tools/wpk9/config.mjs'
import {validate} from '../tools/wpk9_focus/report.mjs'

const r=read(new URL('../reports/wpk9-focus-match.json',import.meta.url))
validate(r)
for(const edit of [
  x=>{delete x.sources['tests/wpk2_response_audit.py']},
  x=>{delete x.sources['reports/wpk9-focus-calibration.json']},
  x=>{delete x.plan.extension.code['tools/wpk9_focus/model.json']},
  x=>{x.plan.extension.code['build/wpk2_focus']='0'.repeat(64)},
  x=>{x.plan.config.seed++},
  x=>{x.result.scores.post.delta.v6.simultaneous95.lower=1e7},
  x=>{delete x.result.scores.multi.delta.v6.simultaneous95},
  x=>{x.result.scores.post.delta.v5.simultaneous95=x.result.scores.post.delta.v6.simultaneous95},
  x=>{x.result.scores.panels.Gradual.windows.mid.delta.v5.diffs[3]++},
  x=>{x.result.scores.timing.v6.trace.priced++},
  x=>{x.result.response.Return.stages.pre.quality++},
  x=>{x.result.focus.Return.stages.post.attempted++},
  x=>{x.result.scores.multi.delta.v6.overlap.both.count++},
  x=>{x.result.scores.timing.active.account.tableFeeChips++},
  x=>{x.result.scores.postTiming.v6.maxMs=3500},
  x=>{x.audit.contributions.multi.three.arms.active.count++},
  x=>{x.audit.contributions.postMulti.noOpportunity.delta.v6.diffs[0]++},
  x=>{x.audit.firstChange.Abrupt.sharedHands++},
  x=>{x.audit.responseChange.Gradual.distinct++},
  x=>{x.audit.firstVsV5.Return.first.pre=30},
  x=>{x.audit.speed.post.v5.diffs[1]++},
  x=>{x.audit.v6MinusV5.postMulti.diffs[2]++},
  x=>{x.audit.relative.first50.v6.mean++},
  x=>{x.audit.relative.next200Multi.v5.lower=1e7},
  x=>{x.audit.matchedPrefixHands--},
  x=>{x.audit.controlsHash='different'},
  x=>{x.audit.overlap=1},
  x=>{x.result.assessment.changedDefault=true}
]){
  const copy=structuredClone(r)
  edit(copy)
  // Even if the altered plan and outer digests agree, arithmetic and inputs must hold.
  copy.result.planHash=copy.audit.planHash=sha(copy.plan)
  copy.evidenceHash=sha([copy.plan,copy.result,copy.audit])
  assert.throws(()=>validate(copy))
}
assert.throws(()=>validate({...r,evidenceHash:'stale'}))
console.log('PASS V6 tampering checks for model, audit, paired results, stages and timing')
