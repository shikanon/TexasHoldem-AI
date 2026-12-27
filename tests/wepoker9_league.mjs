import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runLeague, styleAction, trainSelector } from '../tools/wepoker9_league.mjs'
import { openMatches } from '../tools/wepoker9_match.mjs'
import { Worker } from '../tools/wepoker9_worker.mjs'

const trainer = process.argv[2]
if (!trainer) throw Error('expected TRAINER_DIR')
const view = {board:['As','5s','6c'],bet:12,pot:54,legal:{call:6,raise:true,min:18,max:50},minimumEquity:0.1}
const call = ()=>({type:'call'})
const fold = ()=>({type:'fold'})
const force = ()=>0
assert.deepEqual(styleAction('tight',view,call,force),{type:'fold'})
assert.deepEqual(styleAction('regular',view,call,force),{type:'call'})
assert.deepEqual(styleAction('station',view,fold,force),{type:'call'})
assert.deepEqual(styleAction('pressure',view,fold,force),{type:'raise',to:50})
assert.deepEqual(styleAction('pressure',{...view,legal:{call:6,raise:false}},fold,force),{type:'fold'})
assert.deepEqual(styleAction('station',{...view,minimumEquity:.48},fold,force),{type:'fold'})
assert.throws(()=>styleAction('unknown',view,call,force),/unknown style/)

// Hold cards, UTG position, prices and random stream fixed across styles.
// This tests distinct behaviour on all 1,326 combos, not population VPIP.
const root = pathToFileURL(resolve(trainer)+'/')
const {begin} = await import(new URL('server/friends/hand.ts',root))
const {defaults} = await import(new URL('src/friends/model.ts',root))
const {decisionView} = await import(new URL('src/play/decision.ts',root))
const {localDecision} = await import(new URL('src/play/rules.ts',root))
const {deck} = await import(new URL('src/poker.ts',root))
const seats = Array.from({length:9},(_,id)=>({id,stack:600}))
const {game} = begin({...defaults,mode:'holdem',ante:6,blind:6,straddle:false},seats,1,6)
const firstView = decisionView(game)
const pack = deck()
const counts = {}
for (const style of ['tight','station','pressure','regular']) {
  const n = counts[style] = {fold:0,call:0,raise:0}
  let state = 123
  const random = ()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32)
  for (let i=0; i<52; i++) for (let j=0; j<i; j++) {
    const source = {...firstView,hole:[pack[i],pack[j]]}
    // Reset the stream for each pair, independent of move-specific draws.
    state = (i*52+j+1)*16127
    const pick = styleAction(style,source,localDecision,random)
    n[pick.type]++
    if (pick.type==='raise') assert.ok(pick.to>=source.legal.min && pick.to<=source.legal.max)
  }
  assert.equal(n.fold+n.call+n.raise,1326)
}
console.log('WPK9 style probe 3/6(6) UTG',counts)
assert.ok(counts.tight.fold>counts.regular.fold+132 && counts.tight.raise<counts.regular.raise)
assert.ok(counts.pressure.raise>counts.regular.raise)
assert.ok(counts.station.call>counts.pressure.call && counts.station.raise<counts.regular.raise)

// A positive overall average cannot mask a losing style. Reusing seats
// cannot multiply the number of independent samples. Never select on ties.
const names = ['tight','station','pressure','regular','mix']
const rows = Object.fromEntries(names.map((name,i)=>[name,Array.from({length:8},
  ()=>({rollout:0,multiway:9*(i+1)}))]))
assert.equal(trainSelector(rows,9,10).pass,true)
assert.equal(trainSelector(rows,1,10).pass,false)
const short = Object.fromEntries(names.map(k=>[k,rows[k].slice(0,7)]))
assert.equal(trainSelector(short,9,10).pass,false)
const [first] = trainSelector(rows,9,10).ratings
assert.equal(first.blocks,8)
assert.ok(Math.abs(first.delta_bb_per_100-100/60)<1e-12)
rows.station[0].multiway = -45
assert.equal(trainSelector(rows,9,10).pass,false) // high variance, still positive mean
rows.station = rows.station.map(()=>({rollout:0,multiway:-1}))
const losing = trainSelector(rows,9,10)
assert.equal(losing.pass,false)
assert.equal(losing.stress.filter(x=>x==='station').length,4)
rows.station = rows.station.map(()=>({rollout:0,multiway:0}))
assert.equal(trainSelector(rows,9,10).pass,false)
assert.throws(()=>trainSelector({...rows,mix:[]},9,10),/invalid paired block/)

await assert.rejects(runLeague(trainer,{train_blocks:0}),/invalid blocks/)
await assert.rejects(runLeague(trainer,{holdout_blocks:0}),/invalid blocks/)
await assert.rejects(runLeague(trainer,{continuation:'multiway'}),/unknown option/)
await assert.rejects(runLeague(trainer,{ante:1}),/invalid configuration/)

const input = {seed:17,hands:1,iterations:2,budget_ms:1200}
const out = await runLeague(trainer,input)
assert.equal(out.train.hands_per_policy,5)
assert.equal(out.holdout.hands_per_policy,6)
assert.equal(out.passed,false)
assert.equal(out.recommended.continuation,'rollout')
assert.ok(Object.isFrozen(out.frozen))
assert.ok(out.holdout.ratings.every(r=>r.frozen_delta_bb_per_100===0))
assert.deepEqual(out.train.stress,out.holdout.lineups.stress)
assert.notDeepEqual(out.train.lineups.mix,out.holdout.lineups.mix)
assert.notEqual(out.train.replays[0].cards,out.holdout.replays[0].cards)
for (const phase of [out.train,out.holdout]) {
  assert.equal(phase.qualified,false)
  assert.equal(phase.ratings.every(r=>r.penalized===null),true)
  for (const arm of ['rollout','multiway']) {
    const totals = phase.stats[arm]
    assert.ok(totals.by_street[0]>=phase.hands_per_policy)
    assert.equal(totals.by_street.reduce((n,v)=>n+v,0),totals.decisions)
    assert.equal(totals.net_chips,Object.values(phase.rows).reduce((n,r)=>n+r[0][arm],0))
  }
  for (const counts of Object.values(phase.exposure))
    assert.ok(Object.values(counts).some(x=>x>0))
}

// Replay a single cell, then rotate identities while retaining the deck.
// A Trainer game can contain future cards but no opponent policy receives one.
const worker = new Worker()
try {
  const opponent = (v,local,random)=>{
    assert.equal(v.hole.length,2)
    assert.ok(v.seats.every(s=>!('hole' in s)))
    assert.equal('cfg' in v,false)
    assert.equal(v.board.length,{'翻前':0,'翻牌':3,'转牌':4,'河牌':5}[v.street])
    assert.notEqual(v.seats[v.actor].player,2)
    return styleAction('tight',v,local,random)
  }
  const domain = JSON.stringify([out.schema,'train',0])
  const {run} = await openMatches(trainer,input,worker,{domain,opponent})
  const replay = await run(0,'rollout')
  const rotated = await run(1,'rollout')
  assert.equal(replay.audit.cards,out.train.replays[0].cards)
  assert.equal(rotated.audit.cards,replay.audit.cards)
  assert.equal(replay.audit.actions,out.train.replays[0].actions.tight[0].rollout)
  assert.equal(replay.hero_net_chips,out.train.rows.tight[0].rollout)
} finally {
  worker.close()
}
console.log('WPK9 league OK — four styles, paired blocks, rotation, disjoint holdout and frozen selector')
