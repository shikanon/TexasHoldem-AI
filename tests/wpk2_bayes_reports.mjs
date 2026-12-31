// Offline aggregate and code consistency checks. Raw private ledgers are
// only required for the full replays described in reports/wpk9-bayes.md.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Book} from '../tools/wpk9_bayes/model.mjs'
const load=path=>readFileSync(new URL('../'+path,import.meta.url))
const hash=path=>createHash('sha256').update(load(path)).digest('hex')
const read=name=>JSON.parse(load(`reports/wpk9-bayes-${name}.json`))
const near=(a,b,t=1e-9)=>assert.ok(Math.abs(a-b)<t,`${a} versus ${b}`)
const prior=read('priors'),replay=read('replay'),shift=read('shift'),match=read('match')
const p=new Book().begin({hand:1}).profile(0)
assert.equal(prior.overall.seatHands,8000*8)
for(const [k,m] of Object.entries(p.metrics)){
  const {n,hits,mean}=prior.overall.metrics[k]
  near(hits/n,mean)
  near(mean,m.prior,.00000051)
  for(const key of ['n','hits'])assert.equal(
    Object.values(prior.panels).reduce((n,g)=>n+g.metrics[k][key],0),prior.overall.metrics[k][key])
}
for(const [out,archive] of [[replay,'fusion/endurance'],[shift,'pool/exam']]){
  const path=`versions/wpk9-v2/${archive}.json`
  assert.equal(out.archive,hash(path))
  assert.equal(out.records,JSON.parse(load(path)).records)
  for(const [name,digest] of Object.entries(out.code))
    assert.equal(digest,hash('tools/wpk9_bayes/'+name),name)
  assert.equal(out.opponentHands,out.hands*8)
}
assert.equal(replay.status,'complete')
assert.equal(replay.hands,51200)
assert.equal(replay.identityPredictionChecks,replay.opponentHands*7)
assert.equal(replay.unknownSeatChecks,12800)
assert.equal(shift.hands,4800)
assert.equal(shift.prior,p.metrics.vpip.prior)
assert.equal(shift.primary,'results.switch.post.brier.personMinusPrior')
for(const [arm,delta] of [['prior','personMinusPrior'],['noReset','personMinusNoReset']]){
  const r=shift.results.switch.post.brier
  near(r.person-r[arm],r[delta].mean)
  assert.ok(r[delta].lower<=r[delta].mean&&r[delta].mean<=r[delta].upper)
}
for(const [k,row] of Object.entries(replay.results.all.all)){
  const split=['early','immediate','late'].map(w=>replay.results.all[w][k])
  assert.equal(row.events,split.reduce((s,r)=>s+r.events,0))
  for(const r of [row,...split]){
    assert.equal(r.blocks,32)
    near(r.brier.seat-r.brier.person,r.brier.seatMinusPerson.mean)
    near(r.logLoss.prior-r.logLoss.person,r.logLoss.priorMinusPerson.mean)
  }
}
assert.equal(match.verified,10800)
assert.equal(match.eligibleForPromotion,false)
for(const [key,all] of Object.entries(match.all)){
  const parts=match.panels.map(p=>p.arms[key])
  assert.equal(all.hands*3,match.verified)
  for(const k of ['decisions','mixed','changed','hands','timeouts','fallbacks','limited'])
    assert.equal(all[k],parts.reduce((a,b)=>a+b[k],0))
  near(all.bb100,parts.reduce((a,b)=>a+b.bb100*b.hands,0)/all.hands)
  assert.ok(all.changed<=all.mixed&&all.mixed<=all.decisions&&all.p99Ms<=all.maxMs)
}
assert.ok(match.all.bayes.firstMixedHand>=32)
console.log('PASS Bayesian report sources, public summaries, paired losses and match totals')
