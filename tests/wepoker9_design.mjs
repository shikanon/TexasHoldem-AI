// Design fixtures only. The native Trainer and C++ replay still produce gross pots.
// All hands are synthetic. No cards or player identifiers enter the replay requests.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bindTrainerHand } from '../tools/wepoker9_roster.mjs'

if (!process.argv[2]) throw Error('usage: node tests/wepoker9_design.mjs TRAINER_DIR')
const trainer = pathToFileURL(resolve(process.argv[2]) + '/')
const { begin, showdown } = await import(new URL('server/friends/hand.ts', trainer))
const { defaults } = await import(new URL('src/friends/model.ts', trainer))
const { act, legal } = await import(new URL('src/play/engine.ts', trainer))
const plan = JSON.parse(readFileSync(new URL('../versions/9max-wepoker/plan-v3.json', import.meta.url)))
const replay = fileURLToPath(new URL('../build/wepoker9_replay', import.meta.url))
const { room, study_assumptions: assumptions } = plan
const { fixed, percentage } = room.fee_modes
assert.equal(room.first_strategy_dealt_players, 9)
assert.equal(room.reset_each_hand, false)
assert.equal(assumptions.ante_paid_by, 'each_dealt_seat')
assert.equal(assumptions.fixed_fee_source, 'combined_pot_after_uncalled_returns')
assert.equal(room.fee_modes.selection, 'exclusive')
assert.equal(fixed.charge_unit, 'per_hand')
assert.equal(fixed.trigger, 'pot_at_least_minimum')
assert.equal(fixed.shortfall_policy, 'waive')
assert.equal(fixed.requires_flop, false)
assert.equal(fixed.max_charges_per_hand, 1)
assert.equal(fixed.minimum_pot_chips, 100)
assert.equal(fixed.amount_chips, 100)
assert.equal(percentage.rate_bps, 300)
assert.equal(percentage.cap_bb_per_hand, 3)
assert.deepEqual(percentage.trigger_options, ['flop_only', 'every_hand'])
const policy = room.insurance.target_fraction_by_outs
for (const [outs, fraction] of [0, 1, 1, 0.5, 0.5, 0, 0].entries()) {
  const matches = policy.filter(row => row.min <= outs && (row.max === null || row.max >= outs))
  assert.deepEqual(matches.map(row => row.fraction), [fraction])
}

const sum = xs => xs.reduce((a,b) => a+b, 0)
const checks = []
const terminals = []
const moves = (action, ...seats) => seats.map(i => [i, action])
const folds = (...seats) => moves('f', ...seats)
const pass = (...seats) => moves('x', ...seats)
const to = (i, amount) => [i, 'r' + amount]
const late = folds(2,3,4,5,6,7)
const river = (size, last = 'c') => [
  ...late, to(8,12), [0,'f'], [1,'c'], ...pass(1,8,1,8,1), to(8,size), [1,last],
]
function hand(name, type, actions, layers, net, options = {}) {
  const { sb, bb, ante } = room.blinds.find(row => row.name === type).example
  assert.deepEqual([sb, bb, ante], [3,6,type === 'ABA' ? 3 : 6])
  const cfg = { ...defaults, mode:'holdem', capacity:9, blind:bb, ante, straddle:false, twice:false }
  // The replay stays SB-relative. The Trainer's physical seats and room-local
  // member IDs differ from these array indices and rotate across hands.
  const number = terminals.length + 1
  const members = Array.from({length:9}, (_,seat) => ({ id:10+seat*3, seat }))
  const userIds = new Map(members.map(m => [m.id, 'synthetic-'+m.seat]))
  const lineup = Array.from({length:9}, (_,i) =>
    ({ id:members[(number+i)%9].id, stack:options.stacks?.[i] ?? 600 }))
  const initial = begin(cfg, lineup, number, bb)
  let g = initial.game
  const ctx = { session_id:'synthetic', hand_id:String(g.number) }
  const roster = bindTrainerHand({...ctx, dealOrder:g.seats.map(s => s.player), members, userIds})
  const opening = lineup.map(s => s.stack)
  const profile = type === 'ABA' ? 'wpk9-each-1sb' : 'wpk9-each-1bb'
  for (let t = 0; t <= actions.length; ++t) {
    const q = { profile, sb, bb, button:8, stack:opening, actions:actions.slice(0,t) }
    const expected = {
      actor:g.actor, pot:g.pot, closed:g.actor === -1, stack:g.seats.map(s => s.stack),
      paid:g.seats.map(s => s.paid), live:g.seats.flatMap((s,i) => s.folded ? [] : [i]),
    }
    if (t < actions.length) {
      const [who, a] = actions[t]
      assert.equal(g.actor, who, name + ' action ' + t)
      const seat = (number + who) % 9
      const subject = roster.byActor[g.actor]
      assert.deepEqual(subject, {user_id:'synthetic-'+seat, seat})
      assert.equal(roster.match({...ctx,...subject}), subject)
      const l = legal(g)
      expected.street = g.street
      expected.call = l.call
      expected.raise_to = l.raise ? [l.min, l.max] : undefined
      expected.bet = g.seats.map(s => s.bet)
      if (a === 'c' || a === 'x') assert.equal(l.call === 0, a === 'x')
      g = act(g, a.startsWith('r') ? {type:'raise', to:Number(a.slice(1))}
        : {type:a === 'f' ? 'fold' : 'call'})
    } else {
      assert.equal(g.actor, -1, name)
      assert.equal(g.pot, sum(layers), name)
      assert.equal(sum(expected.paid), g.pot)
      const sawFlop = g.street > 0 || g.reveals
      const fee100 = Math.min(3*g.pot, 300*bb)
      expected.rake_hundredths = { every_hand:fee100, flop_only:sawFlop ? fee100 : 0 }
      showdown(g, cfg, initial.reserve)
      assert.equal(sum(g.seats.map(s => s.won)), g.pot, name)
      assert.equal(sum(g.seats.map(s => s.stack)), sum(opening), name)
      terminals.push({index:checks.length, name, layers, net, options})
    }
    checks.push({q, expected, name, t})
  }
}

for (const [type, unseen, four, payout] of [['ABA',42,102,2],['ABB',69,129,29]]) {
  hand(type + ' walk after raise', type, [...late,to(8,18),...folds(0,1)], [unseen], unseen,
    {returned:[8,12]})
  hand(type + ' four players', type, [to(2,18),...folds(3,4,5,6),[7,'c'],[8,'c'],[0,'f'],[1,'c'],
    ...pass(1,2,7,8,1,2,7,8,1,2,7,8)], [four], payout)
}
for (const [bet,p,net] of [[22,98,98],[23,100,0],[24,102,2],[46,146,46],[47,148,48]]) {
  hand('ABA call ' + bet, 'ABA', river(bet), [p], net)
}
for (const [bet,p,net] of [[9,99,99],[10,101,1],[11,103,3]]) {
  hand('ABB call ' + bet, 'ABB', river(bet), [p], net)
}
hand('refund below threshold', 'ABB', river(19,'f'), [81], 81, {returned:[8,19], pendingPot:100})
hand('preflop above threshold', 'ABB', [...moves('c',2,3,4,5,6,7,8),to(0,30),
  ...folds(1,2,3,4,5,6,7,8)], [108], 8, {returned:[0,24]})
for (const [bet,side,net] of [[16,32,98],[17,34,0],[18,36,2],[120,240,206]]) {
  hand('short UTG and side ' + side, 'ABA', [to(2,12),...folds(3,4,5,6,7),[8,'c'],[0,'f'],
    [1,'c'],...pass(1,8,1,8,1),to(8,bet),[1,'c']], [66,side], net,
    {stacks:{2:15}, eligible:[[1,2,8],[1,8]]})
}
for (const size of [284,285,286]) {
  hand('preflop all-in ' + size, 'ABA', [...late,to(8,size),[0,'f'],[1,'c']],
    [30+2*size], 2*size-70, {stacks:{1:size+3,8:size+3}})
}

const rows = execFileSync(replay, [], {encoding:'utf8',
  input:checks.map(({q}) => JSON.stringify(q)).join('\n') + '\n'}).trim().split('\n').map(JSON.parse)
assert.equal(rows.length, checks.length)
checks.forEach(({expected,name,t}, i) => {
  assert.ok(!rows[i].error, name + ' ' + t + ' ' + rows[i].error)
  for (const [k,v] of Object.entries(expected)) assert.deepEqual(rows[i][k], v, name + ' ' + t + ' ' + k)
})
for (const {index,name,layers,net,options} of terminals) {
  const row = rows[index]
  assert.deepEqual(row.pots.map(p => p.chips), layers, name)
  if (options.eligible) assert.deepEqual(row.pots.map(p => p.eligible), options.eligible)
  if (options.returned) assert.equal(row.returned[options.returned[0]], options.returned[1])
  if (options.pendingPot) assert.equal(rows[index-1].pot, options.pendingPot)
  // Independent proposed fee contract. Apply once to the closed, matched gross pot.
  const fee = row.pot >= fixed.minimum_pot_chips ? fixed.amount_chips : 0
  assert.equal(row.pot - fee, net, name)
  assert.equal(sum(row.stack) + net + fee, sum(checks[index].q.stack), name)
}
console.log('WPK9 design OK — ' + terminals.length + ' hands, ' + rows.length +
  ' public states, fixed fee oracle only, insurance tiers 0–6')
