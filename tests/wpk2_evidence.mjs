// Synthetic unit tests for the blind-study accounting. No match scores.
import assert from 'node:assert/strict'
import {examDigest,judge,compact,judges,opponents} from '../tools/wpk9_v2/evidence.mjs'
import {read,normalize,sha} from '../tools/wpk9/config.mjs'

const cfg=normalize(read('versions/wpk9-v2/config/references.json'))
const arms={current:{kind:'blueprint'},champion:{kind:'blueprint',weights:'agent.wpk',binary:'worker'}}
const study=normalize({...cfg,phase:'holdout',jobs:1,arms,room_ids:[0],seed:17})
const external={gtopen:{'3-flop_only':'one','6-every_hand':'two'},cfr_wide:'X',cfr_narrow:'Y'}
const plan={inputs:{sources:{engine:'one',guest:'two'},node:'version'},config:cfg,external}
const trial=structuredClone(plan)
trial.config=study
Object.assign(trial.inputs.sources,{'agent.wpk':'hero',worker:'worker1'})
delete trial.external.gtopen['6-every_hand']
assert.equal(examDigest(plan,0),examDigest(trial,0))
for(const mutate of [
  t=>t.external.gtopen['3-flop_only']='second',
  t=>t.external.cfr_wide='other',
  t=>t.inputs.sources.engine='other',
  t=>t.inputs.sources.guest='other',
  t=>t.inputs.node='other',
]){
  const t=structuredClone(trial)
  mutate(t)
  assert.notEqual(examDigest(plan,0),examDigest(t,0))
}
assert.throws(()=>examDigest(trial,4))
assert.equal(examDigest(plan,2),examDigest(trial,2))
assert.equal(sha(opponents(cfg)),sha(opponents(study)))
assert.ok(judges()['tools/wpk9_v2/evidence.mjs'])
const cal={checks:['current','prior'].map(arm=>({label:'Challenge',room:0,arm,upper:-1})),config:cfg}
const arm={delta:{upper:7,lower:1},absolute:{upper:8,lower:-3},tailChange:{lower:-6,upper:3},
  bootstrap:{lower:-7,upper:5},complete:true,search:{decisions:11,fallbacks:0,timeouts:0,limited:0},
  latencyMs:{max:2999.9},profiles:{hero:{vpip:5,unused:1},usage:{
    cfr_wide:{hit:8,lookup:10},cfr_narrow:{hit:9,lookup:10}}},pairedBlocks:[12,15]}
const panels=study.lineups.map(label=>({label,room:0,arms:{current:structuredClone(arm),champion:structuredClone(arm)}}))
const data={config:study,panels}
const profile={peakKiB:2097152,samples:1,code:0}
const grade=(d=data,c=cal,p=profile)=>judge(d,0,c,p)
assert.equal(grade().result,'pass')
assert.equal(grade().positiveNet,null)
const pruned=compact(data)
assert.deepEqual(pruned.panels[0].arms.champion.profiles.hero,{vpip:5})
assert.equal(grade(pruned).result,'pass')
assert.equal(grade(data,cal,{...profile,peakKiB:2097153}).result,'reject')
assert.equal(grade(data,{...cal,checks:[cal.checks[0],{...cal.checks[1],upper:0}]}).result,'insufficient')
assert.throws(()=>grade(data,{...cal,checks:[]}))
assert.throws(()=>grade(data,{...cal,config:{...cfg,seed:17}}))
assert.throws(()=>grade(data,{...cal,config:{...cfg,switch_at:99}}))
for(const [i,patch,expected] of [
  [0,{delta:{lower:0,upper:1}},'insufficient'],
  [1,{delta:{lower:-5,upper:0}},'reject'],
  [2,{delta:{lower:-2,upper:5}},'insufficient'],
  [2,{delta:{lower:-1.99,upper:1}},'pass'],
  [0,{bootstrap:{lower:5.1,upper:10}},'reject'],
  [1,{tailChange:{lower:-5,upper:5.1}},'insufficient'],
  [0,{latencyMs:{max:3000}},'reject'],
  [2,{search:{...arm.search,limited:1}},'reject'],
  [2,{profiles:{usage:{cfr_narrow:{lookup:10,hit:7}}}},'insufficient'],
]){
  const tmp=structuredClone(data)
  Object.assign(tmp.panels[i].arms.champion,patch)
  assert.equal(grade(tmp).result,expected)
}
console.log('PASS calibration identity, paired endpoints, examiner hit rate, budget and tail risk gates')
