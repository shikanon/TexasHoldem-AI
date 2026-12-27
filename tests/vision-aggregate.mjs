import assert from 'node:assert/strict'
import { aggregate, policyFingerprint } from '../vision/eval/aggregate.mjs'
import { rate } from '../tools/wepoker9_rating.mjs'

// Arithmetic-only synthetic reports. Never run an engine or open a room.
function block(seed,{mode='flop_only',ante=3,hero=2,lineup='mix',profile='blueprint',
  requested=100,split='pilot',net=seed*6,delta=(seed%7-3)*6}={}) {
  const summary={hands:requested,hero,frames:2*requested,mismatches:0,decisions:requested,
    submitted:requested,verified:requested,timeouts:0,heroNet:net,heroTotal:net,fee:19,
    ledgerComplete:true,latencyMs:{n:requested,max:28,atLeast3000:0,over10000:0}}
  const comparison={paired:true,frozenVerified:true,hands:requested,heroNetDelta:delta,
    heroTotalDelta:delta,firstDivergence:delta?{hand:1,index:7}:null}
  return {mode,ante,hero,lineup,profile,split,requested,complete:true,seed,summary,comparison}
}
const report=rows=>aggregate(rows).panels[0].groups[0]
const sequence=(n,f)=>Array.from({length:n},(_,i)=>f(i+1))
const sum=xs=>xs.reduce((s,x)=>s+x,0)

const empty=aggregate([])
assert.equal(empty.panels.length,6)
assert.equal(empty.overall.coverage,null)
assert.equal(empty.overall.economics.heroNetDelta,null)
assert.equal(empty.method.promoted,null)
assert.throws(()=>aggregate(null))

const full=[3,6].flatMap(ante=>['flop_only','every_hand','fixed100'].map(mode=>
  block(123,{mode,ante,delta:-12})))
const all=aggregate(full)
assert.equal(all.overall.blocks,6)
assert.equal(all.overall.paired,6)
assert.equal(all.overall.requested,600)
assert.equal(all.overall.verified,600)
assert.equal(all.overall.economics.heroNetDelta,-72)
assert.equal(all.overall.economics.fee,114)
assert.equal(all.overall.divergent,6)
assert.equal(all.method.comparisons,24)
assert.deepEqual(all.issues,[])
for (const p of all.panels) {
  assert.equal(p.groups[0].independentSeeds,1)
  assert.deepEqual(p.groups[0].pairedBb100,{mean:-2,se:null,lower:null,upper:null})
}

// Partial runs and unmatched blocks remain in the denominator, with known
// chip sums visibly separated from the unavailable full-block estimate.
const failed=block(3)
failed.complete=false
failed.summary.hands=17
failed.summary.verified=94
failed.summary.timeouts=6
failed.summary.mismatches=1
failed.comparison=null
const partial=aggregate([block(1,{delta:4}),failed])
const p=partial.overall
assert.equal(p.blocks,2)
assert.equal(p.complete,1)
assert.equal(p.failed,1)
assert.equal(p.missingHands,83)
assert.equal(p.missingReference,1)
assert.equal(p.coverage,.97)
assert.equal(p.legacyOpportunityBlocks,2)
assert.equal(p.observedRate,null)
const read=block(1)
read.summary.opportunities=100
read.summary.observedOpportunities=100
const noFrame={...block(3),summary:{opportunities:1,observedOpportunities:0},complete:false,
  comparison:null}
const interrupted=aggregate([read,noFrame]).overall
assert.equal(interrupted.legacyOpportunityBlocks,0)
assert.equal(interrupted.opportunities,101)
assert.equal(interrupted.observedOpportunities,100)
assert.equal(interrupted.coverage,100/101)
assert.equal(interrupted.observedRate,100/101)
assert.equal(p.accuracy,399/400)
assert.equal(p.economics.knownDelta,4)
assert.equal(p.economics.heroNetDelta,null)
assert.equal(p.economics.heroNet,null)
assert.equal(partial.issues[0].index,1)
assert.equal(partial.panels[0].groups[0].pairedBb100.mean,null)
assert.equal(aggregate([null]).overall.invalid,1)
const pending=block(1)
pending.summary.pending=1
pending.summary.heroTotal=null
assert.ok(aggregate([pending]).issues[0].reasons.includes('insurance_pending'))
const unknown=block(1)
unknown.comparison.frozenVerified=false
assert.equal(report([unknown]).unverifiedPolicy,1)
assert.equal(report([unknown]).pairedBb100.mean,null)
assert.equal(report([unknown]).economics.heroNetDelta,null)
assert.equal(report([unknown]).economics.heroTotalDelta,null)
assert.equal(report([unknown]).economics.knownDelta,unknown.comparison.heroNetDelta)
const declared={...block(2),policy:{seed:23,iterations:12,budget_ms:100,continuation:'blueprint'},
  trainer:'a'.repeat(64),engine_sha256:'b'.repeat(64),libraryHashes:['c'.repeat(64)]}
declared.comparison.manifestSha256=policyFingerprint(declared)
assert.equal(report([declared]).unverifiedPolicy,0)
assert.equal(report([declared]).economics.heroNetDelta,declared.comparison.heroNetDelta)
declared.libraryHashes[0]='d'.repeat(64)
assert.equal(report([declared]).unverifiedPolicy,1)
assert.equal(report([declared]).economics.heroNetDelta,null)
assert.equal(report([declared]).pairedBb100.mean,null)
assert.equal(policyFingerprint({...declared,trainer:'/local/path'}),null)
const hidden=block(1,{mode:'native'})
hidden.summary.uiOnly=true
const fixed=block(2,{split:'fixture'})
const ui=aggregate([hidden,fixed])
assert.equal(ui.overall.native,1)
assert.equal(ui.overall.fixtures,1)
assert.equal(ui.overall.economics.blocks,0)
assert.equal(ui.overall.economics.knownDelta,null)

// Replicating a seat in nine rotations of the same deck must not reduce
// uncertainty. Use the established Arena rate() as a numerical reference.
const rows=sequence(40,seed=>block(seed,{net:(seed-12)*6,delta:(seed%11-7)*3}))
const original=structuredClone(rows)
const a=report(rows)
const b=report(rows.flatMap(r=>sequence(9,h=>block(r.seed,{hero:h-1,net:r.summary.heroNet,
  delta:r.comparison.heroNetDelta}))))
assert.deepEqual(rows,original)
assert.equal(a.independentSeeds,40)
assert.equal(b.independentSeeds,40)
assert.equal(b.rotations,9)
const reference=rate(rows.map(x=>({block:x.seed,scores:{vision:[x.summary.heroNet],
  direct:[x.summary.heroNet-x.comparison.heroNetDelta]}})),{
    baseline:'direct',hands:100,rotations:1,comparisons:24}).ratings
assert.deepEqual(a.pairedBb100,reference.vision.paired)
assert.deepEqual(a.pairedEs5BB,reference.vision.paired_es5)
assert.equal(a.directEs5BB,reference.direct.es5)
assert.equal(a.visionEs5BB,reference.vision.es5)
assert.equal(a.worst5DeltaBb100,-3.5)
assert.ok(a.pairedBb100.upper>a.pairedBb100.lower)
assert.ok(Math.abs(a.pairedBb100.se-b.pairedBb100.se)<1e-12)
assert.ok(Math.abs(a.pairedEs5BB.se-b.pairedEs5BB.se)<1e-12)
assert.equal(report(rows.slice(0,19)).visionEs5BB,null)
assert.equal(report(rows.slice(0,20)).pairedEs5BB.se,null)
assert.equal(report(rows.slice(0,20)).worst5DeltaBb100,-3.5)
const longer=report(sequence(20,seed=>block(seed,{requested:1000,delta:seed*6})))
assert.equal(longer.visionEs5BB,null)
assert.equal(longer.pairedBb100.mean,1.05)
assert.ok(longer.pairedBb100.se>0)
assert.equal(longer.worst5DeltaBb100,.1)
const constant=report(sequence(5,i=>block(i,{delta:0})))
assert.deepEqual(constant.pairedBb100,{mean:0,se:0,lower:null,upper:null})
assert.equal(a.economics.heroNetDelta,sum(rows.map(x=>x.comparison.heroNetDelta)))

const drift=[block(1),block(2)]
drift[0].comparison.engineSha256='0'.repeat(64)
drift[1].comparison.engineSha256='1'.repeat(64)
assert.ok(report(drift).blocked.includes('version_drift'))
assert.equal(report(drift).pairedBb100.mean,null)
const repeat=report([block(1),block(1)])
assert.ok(repeat.blocked.includes('duplicate_rotation'))
assert.equal(repeat.economics.heroNetDelta,null)
const lost=report([block(1),block(1,{hero:3}),block(2)])
assert.ok(lost.blocked.includes('missing_rotation'))
const crossed=aggregate([block(5),block(5,{split:'holdout'})])
assert.equal(crossed.issues.length,2)
assert.equal(crossed.panels[0].groups.length,2)
assert.ok(crossed.panels[0].groups.every(g=>g.blocked.includes('split_overlap')))
const split=aggregate([block(1),block(2,{lineup:'nit'}),block(3,{profile:'research'}),
  block(4,{requested:80}),block(5,{split:'holdout'})])
assert.equal(split.panels[0].groups.length,5)
assert.equal(split.method.comparisons,40)
console.log('Vision aggregate OK — six panels, failures, independent seeds, paired intervals, ES5, rotations and splits')
