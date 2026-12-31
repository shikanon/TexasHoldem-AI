import assert from 'node:assert/strict'
import {read,sha} from '../tools/wpk9/config.mjs'
import {validate} from '../tools/wpk9_selective/report.mjs'

const r=read(new URL('../reports/wpk9-selective-match.json',import.meta.url))
validate(r)
for(const edit of [
  x=>{delete x.sources['tests/wpk2_response_audit.py']},
  x=>{delete x.sources['reports/wpk9-selective-ablation.json']},
  x=>{delete x.plan.extension.code['tools/wpk9_selective/model.json']},
  x=>{x.plan.extension.code['build/wpk2_focus']='0'.repeat(64)},
  x=>{x.plan.config.seed++},
  x=>{x.result.scores.post.delta.v7.simultaneous95.lower=1e7},
  x=>{delete x.result.scores.multi.delta.v7.simultaneous95},
  x=>{x.result.scores.post.delta.v5.simultaneous95=x.result.scores.post.delta.v7.simultaneous95},
  x=>{x.result.scores.panels.Gradual.windows.mid.delta.v5.diffs[3]++},
  x=>{x.result.scores.timing.v7.trace.priced++},
  x=>{delete x.plan.extension.code['tools/wpk9_selective/layers.mjs']},
  x=>{x.plan.config.jobs++},
  x=>{x.audit.prior.FocusExam1--},
  x=>{x.plan.extension.profiles.steal.reverse()},
  x=>{x.result.selective.Abrupt.stages.pre.priced++},
  x=>{x.result.response.Return.stages.pre.quality++},
  x=>{x.result.selective.Return.stages.post.attempted++},
  x=>{x.result.scores.multi.delta.v7.overlap.both.count++},
  x=>{x.result.scores.timing.active.account.tableFeeChips++},
  x=>{x.result.scores.postTiming.v7.maxMs=3500},
  x=>{x.audit.contributions.multi.three.arms.active.count++},
  x=>{x.audit.contributions.postMulti.noOpportunity.delta.v7.diffs[0]++},
  x=>{x.audit.firstChange.Abrupt.sharedHands++},
  x=>{x.audit.responseChange.Gradual.distinct++},
  x=>{x.audit.firstVsV5.Return.first.pre=30},
  x=>{x.audit.speed.post.v5.diffs[1]++},
  x=>{x.audit.v7MinusV5.postMulti.diffs[2]++},
  x=>{x.audit.relative.first50.v7.mean++},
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
console.log('PASS V7 tampering checks for model, audit, paired results, stages and timing')
