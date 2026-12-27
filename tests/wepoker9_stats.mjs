// Full, synthetic public action streams. Each test is independent of the
// Trainer checkout and requires no data files, storage, or random samples.
import assert from 'node:assert/strict'
import {observations, posterior} from '../tools/wepoker9_stats.mjs'

const folds = (...seats) => seats.map(s => [s, 'f'])
const check = (...seats) => seats.map(s => [s, 'x'])
const calls = (...seats) => seats.map(s => [s, 'c'])
const late = folds(2,3,4,5,6,7)
// A fixture lists seats relative to SB. Complete public numbers using
// 3/6(3) and explicit restrictions for short-stack response examples.
function fixture(rounds, {sb=0, runout=false}={}) {
  const seatOf = s => (s+sb)%9
  let pot = 36
  const actions = []
  const live = new Set(Array.from({length:9}, (_,i) => i))
  rounds.forEach((round, street) => {
    const paid = Array(9).fill(0)
    let target = street ? 0 : 6
    if (!street) [paid[0],paid[1]] = [3,6]
    for (const [s,action,can_raise=true,cap=Infinity] of round) {
      const bet = paid[s], call = Math.min(target-bet,cap)
      actions.push({seat:seatOf(s), street, action, pot, call, can_raise, bet, to_call:target})
      if (action === 'f') live.delete(s)
      if (action === 'c') paid[s] += call
      if (action.startsWith('r')) paid[s] = target = Number(action.slice(1))
      pot += paid[s]-bet
    }
  })
  return {button:seatOf(8), bb:6, actions, live:[...live].map(seatOf), saw_flop:runout || rounds.length>1}
}
function hits(rows, seat, metric) {
  return rows.filter(r => r.seat === seat && r.metric === metric).map(r => r.hit)
}
function expect(rows, seat, metric, ...expected) {
  assert.deepEqual(hits(rows,seat,metric),expected,'seat '+seat+' '+metric)
}

// An unopposed big blind did not decline a raise or make a voluntary payment.
const walk = observations(fixture([[...late,...folds(8,0)]]))
assert.equal(walk.some(r => r.seat===1 || r.metric==='wtsd'),false)
expect(walk,0,'vpip',0)
expect(walk,0,'pfr',0)
assert.equal(walk.filter(r => r.metric==='rfi').length,8)
assert.ok(walk.every(r => Object.keys(r).join() === 'seat,position,metric,hit'))

// The big blind checks an unraised pot. SB completes. No preflop aggressor.
const limps = observations(fixture([
  [...late,...calls(8,0),...check(1)],
  [...check(0,1),[8,'r15'],...folds(0,1)],
]))
expect(limps,8,'limp',1)
expect(limps,0,'limp',1)
expect(limps,0,'rfi')
expect(limps,1,'vpip',0)
expect(limps,1,'pfr',0)
expect(limps,1,'limp')
assert.ok(!limps.some(r => r.metric==='cbet'))
for (const s of [8,0,1]) expect(limps,s,'wtsd',0)
expect(limps,2,'wtsd')

// The opener responds to a squeeze after a cold caller. A raise as a
// second action never creates another VPIP/PFR denominator.
const open = [[2,'r18'], ...folds(3,4,5,6), [7,'c'],[8,'r60'],...folds(0,1)]
const squeeze = observations(fixture([[...open,...folds(2,7)]]))
expect(squeeze,2,'rfi',1)
expect(squeeze,7,'three_bet',0)
expect(squeeze,8,'three_bet',1)
expect(squeeze,8,'preflop_open_le3bb_raise',1)
expect(squeeze,2,'fold_to_three_bet',1)
expect(squeeze,7,'fold_to_three_bet')
expect(squeeze,0,'fold_to_three_bet')
expect(squeeze,2,'vpip',1)
expect(squeeze,2,'pfr',1)
expect(squeeze,7,'vpip',1)
expect(squeeze,7,'pfr',0)
const four = observations(fixture([[...open,[2,'r150'],...folds(7,8)]]))
expect(four,2,'four_bet',1)
expect(four,2,'fold_to_three_bet',0)
expect(four,2,'pfr',1)
const coldFour = observations(fixture([[
  [2,'r18'],[3,'r54'],[4,'r138'],...folds(5,6,7,8,0,1,2,3),
]]))
expect(coldFour,2,'fold_to_three_bet')
expect(coldFour,4,'four_bet',1)

// A short all-in raise is a legal aggressive action. The opener cannot
// reraise but still has a choice between call and fold.
const short = observations(fixture([[
  [2,'r18'],...folds(3,4,5,6,7),[8,'r20'],...folds(0,1),[2,'c',false],
]],{runout:true}))
expect(short,2,'four_bet')
expect(short,2,'fold_to_three_bet',0)
expect(short,2,'preflop_raise_le33_locked_call',1)
expect(short,2,'preflop_raise_le33_locked_raise')
expect(short,8,'three_bet',1)
expect(short,8,'wtsd',1)
expect(short,2,'wtsd',1)
expect(short,8,'cbet')
const allIn = observations(fixture([[
  ...late,[8,'r597'],[0,'f',false],[1,'c',false,12],
]],{runout:true}))
expect(allIn,1,'vpip',1)
expect(allIn,1,'pfr')
expect(allIn,1,'three_bet')
expect(allIn,1,'preflop_open_gt5bb_locked_call',1)
expect(allIn,1,'wtsd',1)
expect(allIn,0,'wtsd')
expect(allIn,8,'cbet')

// Position remains relative to the button, even when physical seats rotate.
const heads = [...late,[8,'r12'],[0,'f'],[1,'c']]
for (let sb=0; sb<9; ++sb) {
  const hand = fixture([heads,[[1,'x'],[8,'r18'],[1,'f']]],{sb})
  const priorState = structuredClone(hand)
  const rows = observations(hand)
  assert.deepEqual(hand,priorState)
  assert.deepEqual(observations(hand),rows)
  assert.equal(rows.find(r => r.metric==='cbet').position,'BTN')
  assert.equal(rows.find(r => r.metric==='fold_to_cbet').position,'BB')
  assert.equal(rows.find(r => r.seat===(sb+3)%9).position,'UTG+1')
  expect(rows,(sb+8)%9,'cbet',1)
  expect(rows,(sb+1)%9,'fold_to_cbet',1)
  expect(rows,(sb+1)%9,'flop_bet_le33_fold',1)
}
const donk = observations(fixture([heads, [[1,'r18'],[8,'f']]]))
expect(donk,8,'cbet')
expect(donk,8,'fold_to_cbet')
const delayed = observations(fixture([heads,check(1,8),[[1,'x'],[8,'r36'],[1,'f']]]))
expect(delayed,8,'cbet',0)
expect(delayed,1,'fold_to_cbet')
expect(delayed,1,'turn_bet_le67_fold',1)

// The last raiser owns the flop c-bet opportunity. Raising over that bet
// ends all further direct fold-to-c-bet opportunities.
const checkRaise = observations(fixture([
  [...open,...calls(2,7)],
  [...check(2,7),[8,'r120'],[2,'r270'],...folds(7,8)],
]))
expect(checkRaise,2,'cbet')
expect(checkRaise,8,'cbet',1)
expect(checkRaise,2,'fold_to_cbet',0)
expect(checkRaise,7,'fold_to_cbet')
expect(checkRaise,8,'fold_to_cbet')
expect(checkRaise,7,'flop_raise_le33_fold',1)

// Both defenders faced the very same pot-sized price, even though the
// first call increased the displayed pot before the second decision.
const multiway = observations(fixture([
  [...late,[8,'r12'],...calls(0,1)],
  [...check(0,1),[8,'r63'],...calls(0,1)],
  check(0,1,8),
  [...check(0,1),[8,'r253'],[0,'f'],[1,'c']],
]))
for (const s of [0,1]) {
  expect(multiway,s,'fold_to_cbet',0)
  expect(multiway,s,'flop_bet_le100_call',1)
  expect(multiway,s,'river_bet_over_fold',Number(s===0))
  expect(multiway,s,'wtsd',Number(s===1))
}
expect(multiway,8,'wtsd',1)

// A seat can face several raises in the same size bucket in one hand.
const repeated = observations(fixture([
  heads, [[1,'x'],[8,'r18'],[1,'r36'],[8,'r54'],[1,'r72'],[8,'f']],
]))
expect(repeated,8,'flop_raise_le33_fold',0,1)
expect(repeated,8,'flop_raise_le33_raise',1,0)
expect(repeated,1,'fold_to_cbet',0)

// Unusable projections should not silently corrupt positional aggregates.
const good = fixture([heads,[[1,'x'],[8,'r18'],[1,'f']]])
for (const bad of [{bb:0},{button:9},{live:[1,8]},{live:[8,8]},{saw_flop:false}]) {
  assert.throws(() => observations({...good,...bad}))
}
for (const bad of [{street:4},{seat:-1},{call:7},{action:'c3'},{can_raise:null}]) {
  const invalid = structuredClone(good)
  Object.assign(invalid.actions[0],bad)
  assert.throws(() => observations(invalid))
}

// Identical observed fractions with more opportunities shrink less.
const base = posterior(0,0,0.5,10)
assert.deepEqual([base.alpha,base.beta,base.mean],[5,5,0.5])
const few = posterior(4,5,0.5,10)
const many = posterior(400,500,0.5,10)
assert.equal(few.mean,0.6)
assert.equal(few.sd,Math.sqrt(0.6*0.4/16))
assert.equal(many.mean,405/510)
assert.ok(many.mean>few.mean && many.mean<0.8 && many.sd<few.sd)
assert.equal(posterior(0,0,0.2,5).mean,0.2)
assert.ok(posterior(0,20,0.2,5).mean>0)
assert.ok(posterior(20,20,0.2,5).mean<1)
for (const args of [[2,1,.5,10],[-1,1,.5,10],[0,0,1,10],[0,0,0,10],[0,0,.5,0],[0,NaN,.5,10]]) {
  assert.throws(() => posterior(...args),RangeError)
}
console.log('WPK9 stats OK — position, opportunities, raise rights, c-bets, sizes, showdown and Beta shrinkage')
