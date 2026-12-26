// Node 24. Load only the existing Trainer's pure TS modules, without Vite,
// a dev server, a package install, or writes to the Trainer checkout.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const trainer = pathToFileURL(resolve(process.argv[2], 'src') + '/')
const hooks = registerHooks({
  resolve(name, context, next) {
    const local = context.parentURL?.startsWith(trainer.href) && name.startsWith('.')
    return next(local && !name.endsWith('.ts') ? name + '.ts' : name, context)
  },
})
const { act, cashDefault, deal, legal } = await import(new URL('play/engine.ts', trainer))
const { decisionView } = await import(new URL('play/decision.ts', trainer))
hooks.deregister()

const cases = []
const checks = []
let g
let opening, history
let events = 0
function start(stacks = {}, board = '2c5d7h9sJc') {
  g = deal({ ...cashDefault, players: 9, hero: 6, depth: 80, stacks })
  assert.deepEqual(g.seats.map(s => s.position), ['SB','BB','UTG','UTG+1','MP','LJ','HJ','CO','BTN'])
  const hands = ['3s3h','4s4h','8s8h','AsAh','QsQh','KsKh','6s6h','TsTh','AdAc']
  g.seats.forEach((s, i) => { s.hole = hands[i].match(/../g) })
  g.board = board.match(/../g)
  assert.equal(new Set([...g.board, ...g.seats.flatMap(s => s.hole)]).size, 23)
  opening = g.seats.map(s => s.stack + s.paid)
  history = []
}

// Trainer's cash table has no ante. Give each player exactly the extra
// ante at the start, then collect it. The same public actions must remain
// legal at the same prices. All nine antes increase only the main pot.
function checkReplay(pots) {
  for (const [profile, ante] of [['wpk9-each-1sb', 1], ['wpk9-each-1bb', 2]]) {
    const request = {
      profile, sb: 1, bb: 2, button: 8, stack: opening.map(n => n*2 + ante), actions: history.slice(),
    }
    const expected = {
      actor: g.actor, pot: g.pot*2 + ante*9, paid: g.seats.map(s => s.paid*2 + ante),
      live: g.seats.flatMap((s, i) => s.folded ? [] : [i]), dealt: [0,1,2,3,4,5,6,7,8],
    }
    if (pots) {
      expected.pots = pots.map((n, i) => n*2 + (i ? 0 : ante*9))
    } else {
      const l = legal(g)
      expected.street = g.street
      expected.call = l.call*2
      expected.bet = g.seats.map(s => s.bet*2)
      expected.stack = g.seats.map(s => s.stack*2)
      expected.raise_to = l.raise ? [l.min*2, l.max*2] : undefined
    }
    checks.push({ request, expected })
  }
}

function move(i, action) {
  assert.equal(g.actor, i)
  const view = decisionView(g)
  assert.equal(view.seats.length, 9)
  assert.equal(view.huActions, undefined)
  assert.deepEqual(view.hole, g.seats[i].hole)
  assert.deepEqual(view.board, g.board.slice(0, [0, 3, 4, 5][g.street]))
  const hidden = structuredClone(g)
  hidden.seats.forEach((s, j) => { if (i !== j) s.hole = ['??', '??'] })
  hidden.board.fill('??', view.board.length)
  assert.deepEqual(decisionView(hidden), view)
  if (action === 'x' || action === 'c') assert.equal(view.legal.call === 0, action === 'x')
  checkReplay()
  history.push([i, typeof action === 'number' ? 'r' + action*2 : action])
  g = act(g, typeof action === 'number' ? { type: 'raise', to: action }
    : { type: action === 'f' ? 'fold' : 'call' })
  events++
}
function finish(pots) {
  assert.equal(g.actor, -1)
  assert.equal(g.pot, pots.reduce((a, b) => a + b))
  checkReplay(pots)
  // Only a completed hand's revealed cards go to the C++ test oracle.
  const input = {
    board: g.record.board,
    seats: g.seats.map(s => ({
      folded: s.folded, paid: s.paid * 2,
      show: g.record.showdown?.find(p => p.position === s.position)?.cards,
    })),
  }
  cases.push({ input, expected: { pots: pots.map(p => 2*p), won: g.seats.map(s => 2*s.won) } })
}

// Everyone limps. BB retains the option, then SB acts first on each street.
start()
for (const i of [2,3,4,5,6,7,8,0]) move(i, 'c')
assert.equal(legal(g).raise, true)
move(1, 'x')
for (let street = 1; street <= 3; ++street)
  for (let i = 0; i < 9; ++i) move(i, 'x')
finish([9])

// Two left on a nine-seat deal. The folded SB and limper supply dead
// money, not extra pots. The tie's odd chip goes to BB in this fixture.
start({}, '2d3d4d5d6d')
move(2, 'c')
move(3, 2.5)
for (const i of [4,5,6,7,8,0]) move(i, 'f')
move(1, 'c')
move(2, 'f')
assert.equal(g.seats.filter(s => !s.folded).length, 2)
for (let street = 1; street <= 3; ++street) {
  move(1, 'x')
  move(3, 'x')
}
assert.equal(g.seats[1].won, 3.5)
finish([6.5])

// Two incomplete raises reopen for UTG (3 -> 5), but not MP (4 -> 5).
// Two players can still bet. Four can win. Three different pots result.
start({ 'UTG+1': 4, LJ: 5 })
move(2, 3)
move(3, 4)
move(4, 'c')
move(5, 5)
for (const i of [6,7,8,0,1]) move(i, 'f')
assert.equal(legal(g).raise, true)
assert.equal(legal(g).min, 7)
move(2, 'c')
assert.equal(legal(g).raise, false)
assert.throws(() => act(g, { type: 'raise', to: 7 }))
move(4, 'c')
move(2, 'x')
move(4, 8)
move(2, 'c')
for (const i of [2,4,2,4]) move(i, 'x')
assert.deepEqual([3,5,4].map(i => g.seats[i].won), [17.5, 3, 16])
finish([17.5, 3, 16])

// UTG's last 3 BB are uncalled. They never enter the side pot.
start({ CO: 7, BTN: 4 })
move(2, 10)
for (const i of [3,4,5,6]) move(i, 'f')
move(7, 'c')
move(8, 'c')
move(0, 'f')
move(1, 'f')
assert.equal(g.seats[2].paid, 7)
finish([13.5, 6])

start()
for (const i of [2,3,4,5,6,7,8,0]) move(i, 'f')
assert.equal(g.record.showdown, undefined)
finish([1])

const oracle = fileURLToPath(new URL('../build/wepoker9_pots', import.meta.url))
const results = execFileSync(oracle, [], {
  input: cases.map(c => JSON.stringify(c.input)).join('\n') + '\n', encoding: 'utf8',
}).trim().split('\n').map(line => JSON.parse(line))
assert.deepEqual(results, cases.map(c => c.expected))
const replay = fileURLToPath(new URL('../build/wepoker9_replay', import.meta.url))
const replies = execFileSync(replay, [], {
  input: checks.map(c => JSON.stringify(c.request)).join('\n') + '\n', encoding: 'utf8',
}).trim().split('\n').map(line => JSON.parse(line))
assert.equal(replies.length, checks.length)
checks.forEach(({request, expected}, i) => {
  const actual = replies[i]
  assert.equal(actual.error, undefined)
  if (actual.pots) actual.pots = actual.pots.map(p => p.chips)
  for (const [key, value] of Object.entries(expected))
    assert.deepEqual(actual[key], value, key + ' ' + JSON.stringify(request))
})
console.log(`Checked ${cases.length} synthetic payouts, ${events} decision views and ${checks.length} ante replay states.`)
