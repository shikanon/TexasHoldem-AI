// Deterministic, synthetic, low-cost checks for the independent scoring arm.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createTable } from '../vision/room/index.mjs'
import { Scorer, direct, compareRuns } from '../vision/room/score.mjs'
import { options as policyOptions } from '../vision/options.mjs'

const trainerDir=process.argv[2]??process.env.TRAINER_DIR??join(homedir(),'Documents/TexasHoldem-Trainer')
const folds=(lo,hi)=>Array.from({length:hi-lo+1},(_,i)=>[lo+i,'f'])
const fixture={holes:{0:'AsAh'},script:[[2,'r18'],...folds(3,8)]}
const cfg={hero:0,trainerDir,mode:'every_hand',fixtures:[fixture]}
async function example(first) {
  const table=await createTable(cfg)
  try {
    await table.start()
    const states=[]
    while (!table.receipt()) {
      const t=table.truth()
      if (t.actor!==t.hero) {await table.bot();continue}
      states.push(t)
      if (first==='timeout') {await table.timeout();continue}
      const move=states.length===1?first:{type:'call'}
      const {turn,code}=table.view()
      await table.play({op:'play',turn,code,move})
    }
    const r=table.receipt()
    return {states,r,intents:states.map(s=>({index:s.actions.length,
      action:r.actions[s.actions.length][1],source:'script',latencyMs:20,extra:'private'}))}
  } finally {table.close()}
}
const observation=t=>({frame:{...t,bets:t.bets.map((n,i)=>t.folded[i]?null:n)},actions:t.actions})
const a=await example({type:'fold'}),b=await example({type:'raise',to:87})
const timeout=await example('timeout')
const t=a.states[0],i=a.intents[0]
function score(sample,intents=sample.intents) {
  const scorer=new Scorer(cfg)
  for (const t of sample.states) assert.equal(scorer.observe(t,observation(t)),undefined)
  assert.equal(scorer.record(sample.r,intents),undefined)
  return scorer.results()
}
assert.equal(i.index,7)
const ok=score(a),raise=score(b),late=score(timeout)
assert.equal(ok.summary.verified,1)
assert.equal(ok.summary.mismatches,0)
assert.equal(ok.summary.coverage,1)
assert.equal(ok.summary.opportunities,1)
assert.equal(ok.summary.observedOpportunities,1)
const progress=new Scorer(cfg)
for (const state of [{...t,actor:-1},{...t,actor:1},t,t,t])
  assert.equal(progress.mark(state),undefined)
assert.equal(progress.summary().opportunities,1)
assert.equal(progress.summary().observedOpportunities,0)
assert.equal(progress.summary().coverage,0)
progress.observe(t,observation(t))
progress.observe(t,observation(t))
progress.record(a.r,a.intents)
// A second hand failed during capture. The first hand's receipt remains
// real, but it can no longer make the coverage look perfect.
progress.mark({...t,hand:2})
assert.equal(progress.summary().decisions,1)
assert.equal(progress.summary().opportunities,2)
assert.equal(progress.summary().observedOpportunities,1)
assert.equal(progress.summary().observedRate,.5)
assert.equal(progress.summary().coverage,.5)
progress.mark({...t,hand:2,actions:[...t.actions,[0,'c']]})
assert.equal(progress.summary().opportunities,3)
const withoutFrame=new Scorer(cfg)
withoutFrame.record(timeout.r)
assert.equal(withoutFrame.summary().opportunities,1)
assert.equal(withoutFrame.summary().observedOpportunities,0)
assert.equal(withoutFrame.summary().timeouts,1)
assert.equal(ok.summary.bbPer100,null)
assert.equal(ok.summary.latencyMs.p95,20)
assert.ok(!JSON.stringify(ok.hands).includes('private'))
assert.equal(late.summary.verified,0)
assert.equal(late.summary.timeouts,1)
assert.equal(late.summary.heroNet,timeout.r.hero_net)
assert.equal(compareRuns(ok,late).firstDivergence.reason,'server_timeout')
const diverged=compareRuns(ok,raise)
assert.equal(diverged.firstDivergence.index,7)
assert.equal(diverged.firstDivergence.reason,'hero_action')
assert.equal(diverged.matchedActions,7)
assert.equal(diverged.heroNetDelta,b.r.hero_net-a.r.hero_net)
assert.equal(diverged.frozenVerified,false)

const duplicate=score(a,[i,i])
assert.equal(duplicate.summary.duplicates,1)
assert.equal(duplicate.summary.verified,0)
assert.equal(score(a,[{...i,index:6}]).summary.wrongTurn,1)
assert.equal(score(a,[]).summary.missingIntents,1)
assert.equal(score(a,[{...i,action:'r87'}]).summary.wrongAction,1)
const amount=score(b,[{...b.intents[0],action:'r88',latencyMs:10001},...b.intents.slice(1)])
assert.equal(amount.summary.wrongAmount,1)
assert.equal(amount.summary.latencyMs.over10000,1)
assert.equal(amount.summary.slow[0].index,7)

// A missing bet is tolerated only where Trainer actually hides it. Every
// scalar and the full action log must be independently supplied.
const errors=new Scorer(cfg)
const bad=observation(t)
bad.frame.bets[2]=null
bad.frame.stacks=bad.frame.stacks.slice(1)
bad.frame.hole='KhKs'
bad.frame.call=0
bad.frame.actor=3
bad.actions=[]
assert.equal(errors.observe(t,bad),undefined)
errors.record(a.r,a.intents)
const x=errors.summary()
assert.equal(errors.failed,true)
assert.equal(errors.mismatches,1)
assert.deepEqual(x.fieldErrors,{actor:1,hole:1,stacks:1,bets:1,call:1,actions:1})
assert.equal(x.unverifiedFrames,1)
assert.equal(x.mismatches,1)
assert.equal(x.verified,0)
assert.equal(x.accuracy,0)
assert.ok(!JSON.stringify(x).includes('KhKs'))
errors.record(a.r,a.intents) // duplicate hand is a broken ledger
assert.equal(errors.summary().heroNet,null)
assert.equal(compareRuns(ok,errors.results()).reason,'incomplete_ledger')
const broken=new Scorer(cfg)
broken.record(null)
assert.equal(broken.summary().invalidReceipts,1)
assert.equal(broken.summary().fee,null)
assert.equal(broken.summary().coverage,null)

const stale=new Scorer(cfg)
const otherTurn={...t,actions:t.actions.with(0,[2,'r21'])}
stale.observe(otherTurn,observation(otherTurn))
stale.record(a.r,a.intents)
assert.equal(stale.summary().unverifiedFrames,1)
assert.equal(stale.summary().verified,0)

// A real insurance contract with a missing payment cannot silently become a
// zero return, either as an individual hand or in the paired block.
for (const outs of [0,1,2,3,4,5,6]) {
  const quote={id:'q',seat:1,street:1,pots:[0],outs,base:60,
    offers:[{coverage:60,premium:11},{coverage:30,premium:7}]}
  const test={trainerDir,hero:1,mode:'flop_only',fixtures:[{board:'TsJsQsKsAs',
    script:[[2,'r24'],...folds(3,7),[8,'c'],[0,'f']],insurance:{quotes:[quote]}}],
    initialStacks:Array(9).fill(600).with(2,27).with(8,27).with(1,25)}
  const table=await createTable(test),s=new Scorer(test)
  try {
    await table.start()
    while (table.truth().actor!==1) await table.bot()
    const t=table.truth()
    s.observe(t,observation(t))
    const {turn,code}=table.view()
    await table.play({op:'play',turn,code,move:{type:'call'}})
    const receipt=table.receipt()
    assert.equal(receipt.insurance.decisions[0].coverage,[0,60,60,30,30,0,0][outs])
    s.record(receipt,[{index:t.actions.length,action:'c'}])
    const pending=outs>=1&&outs<=4
    assert.equal(s.summary().pending,+pending)
    assert.equal(s.summary().heroTotal,pending?null:receipt.hero_net)
    assert.equal(compareRuns(s.results(),s.results()).paired,!pending)
  } finally {table.close()}
}

// The direct arm uses the same real tracker replay and Engine, with a cheap
// frozen strategy. Repeat both full trajectories and compare every prefix.
const policy={seed:29,iterations:1,budget_ms:250,continuation:'blueprint'}
const options=({hand,actions})=>policyOptions(policy,hand,actions.length)
const base={trainerDir,hero:2,lineup:'mix',mode:'flop_only'}
const d=await direct(base,{hands:2,options})
const same=await direct(base,{hands:2,options})
const pair=compareRuns(d,same)
assert.equal(pair.paired,true)
assert.equal(pair.frozenVerified,true)
assert.equal(pair.firstDivergence,null)
assert.equal(pair.heroNetDelta,0)
assert.equal(pair.hands,2)
const meta={policy,trainer:'a'.repeat(64),engine_sha256:pair.engineSha256,libraryHashes:[]}
const evidence={reference:meta,candidate:structuredClone(meta)}
const matched=compareRuns(d,same,evidence)
assert.equal(matched.frozenVerified,true)
assert.match(matched.manifestSha256,/^[0-9a-f]{64}$/)
assert.equal(compareRuns(d,same,{reference:meta}).frozenVerified,false)
assert.equal(compareRuns(d,same,{reference:meta,candidate:{...meta,trainer:'c'.repeat(64)}}).paired,false)
// Synthetic metadata fixtures exercise book proof without loading a book.
const fromBook=structuredClone(d)
for (const h of fromBook.hands) for (const intent of h.intents)
  intent.options.continuation='research'
fromBook.hands[0].intents[0].source='book'
const withBook={...meta,policy:{...policy,continuation:'research'},libraryHashes:['b'.repeat(64)]}
const libraries={reference:withBook,candidate:structuredClone(withBook)}
assert.equal(compareRuns(fromBook,fromBook).frozenVerified,false)
assert.equal(compareRuns(fromBook,fromBook,libraries).frozenVerified,true)
libraries.candidate.libraryHashes[0]='c'.repeat(64)
assert.equal(compareRuns(fromBook,fromBook,libraries).paired,false)

// Even after a timeout separates the paths in hand one, every turn in
// hand two must still match that arm's predeclared seed and option schedule.
const branched=structuredClone(d)
const first=branched.hands[0]
first.sources[first.intents.shift().index].kind='timeout'
first.timeouts++
branched.summary.submitted--
branched.summary.verified--
branched.summary.timeouts++
const split=compareRuns(d,branched,evidence)
assert.equal(split.firstDivergence.reason,'server_timeout')
assert.equal(split.frozenVerified,true)
branched.hands[1].intents[0].options.seed++
assert.equal(compareRuns(d,branched,evidence).reason,'different_policy')
assert.equal(d.summary.verified,d.summary.decisions)
assert.equal(d.summary.arm,'direct')
assert.equal(d.summary.ledgerComplete,true)
assert.equal(d.summary.heroInsurance,null)
assert.equal(compareRuns(d,{...same,requested:3}).reason,'incomplete_block')
const corrupt=structuredClone(d)
corrupt.hands[0].intents[0].options.seed++
assert.equal(compareRuns(d,corrupt).reason,'different_policy')
corrupt.hands[0].cards='0'.repeat(64)
assert.equal(compareRuns(d,corrupt).reason,'different_deal')
const other=await direct({...base,mode:'every_hand'},{hands:2,options})
assert.equal(compareRuns(d,other).reason,'different_table')
const native=await direct({trainerDir,hero:2},{hands:1,options})
assert.equal(native.summary.uiOnly,true)
assert.equal(native.summary.bbPer100,null)
console.log('Vision score OK — projection, errors, receipts, verified actions, timeouts, outs 0–6, real direct arm, paired freeze')
