// One offline Trainer friends-table deal. The host owns the game. Only the
// explicitly projected decide/settle objects may be sent to build/wepoker9.
import { bindTrainerHand } from './wepoker9_roster.mjs'

const chips = n => Number.isInteger(n) && n >= 0 && n <= 0x7fffffff
function check(ok, why) {
  if (!ok) throw Error('WPK9 adapter: ' + why)
}
function cards(values, count) {
  check(values.length === count && values.every(c => typeof c === 'string' &&
    /^[23456789TJQKA][cdhs]$/.test(c)), 'invalid visible cards')
  return values.join('')
}

// Supply the game immediately after begin(), the original friends-table cfg,
// public [{id,seat}] members, and the Trainer's own act() and legal() functions.
// Recreate for each hand. No log parsing, credential lookup or account storage.
// Optional observer is a physical seat for the lifetime of this deal.
// For lookahead, pass the Trainer's pure act as preview, even if the host
// wraps act with effects. A preview must never change the real game.
export function openTrainerHand({game, cfg, members, fees, act, legal, observer, preview}) {
  const {mode, rounding, allocation} = fees
  const bb = cfg.blind, sb = bb / 2
  check(['fixed100','every_hand','flop_only'].includes(mode) &&
    ['floor','nearest','ceil'].includes(rounding) &&
    ['proportional','main_first'].includes(allocation), 'specify all fee options')
  check(cfg.mode === 'holdem' && cfg.capacity === 9 && cfg.straddle === false && cfg.twice === false &&
    chips(sb) && sb > 0 && chips(bb) && [sb,bb].includes(cfg.ante) &&
    game.live === 'no-limit' && game.cfg.blind === bb && game.street === 0 &&
    game.seats.length === 9 && !game.tournament && !game.huActions, 'unsupported table')
  // The roster is only for physical ordering here. No lookup crosses hands.
  const dealOrder = game.seats.map(s => s.player)
  const {byActor} = bindTrainerHand({session_id:'local', hand_id:String(game.number), dealOrder, members})
  const physical = i => byActor[i].seat
  const hero = byActor.findIndex(p => p.seat === observer)
  check(observer === undefined || (hero >= 0 && typeof preview === 'function'), 'invalid observer or preview')
  const listeners = new Set()
  const stack = Array(9)
  game.seats.forEach((s,i) => {
    const blind = i === 0 ? sb : i === 1 ? bb : 0
    const amount = s.stack + s.paid
    check(chips(s.stack) && chips(s.paid) && chips(amount) && amount >= cfg.ante + blind &&
      !s.acted && !s.folded && !s.won && s.paid === cfg.ante + s.bet &&
      (s.bet === blind || (game.actor === -1 && s.bet < blind)), 'expected complete forced posts')
    stack[physical(i)] = amount
  })
  check(chips(stack.reduce((a,b) => a+b)), 'chip inventory overflow')
  const profile = cfg.ante === sb ? 'wpk9-each-1sb' : 'wpk9-each-1bb'
  const base = {mode,rounding,allocation,profile,sb,bb,button:physical(8),stack:Object.freeze(stack)}
  const actions = []
  let g = game, pending
  function project(op, reveal) {
    const count = reveal ? 5 : [0,3,4,5][g.street]
    return {...base, op, actions:Object.freeze(actions.slice()), board:cards(g.board.slice(0,count),count)}
  }
  function limits() {
    check(g.actor >= 0, 'betting closed')
    const {call,raise,min,max} = legal(g)
    return {call,raise,min,max}
  }
  function decision(i, {seed, iterations, budget_ms, continuation}) {
    check(chips(seed) && chips(iterations) && iterations > 0 && iterations <= 1000000 &&
      chips(budget_ms) && budget_ms > 0 && budget_ms <= 2400, 'invalid search limits')
    const seat = physical(i)
    const hole = cards(g.seats[i].hole,2)
    check(continuation===undefined || ['rollout','checkdown','multiway','research','blueprint','prior'].includes(continuation),'invalid continuation')
    return {...project('decide',false), seat, hole, seed, iterations, budget_ms,
      ...(continuation===undefined ? {} : {continuation})}
  }
  function verifyRoster() {
    check(dealOrder.every((id,i) => g.seats[i].player === id), 'changed roster')
  }
  function decide(params) {
    check(g.actor >= 0, 'betting closed')
    verifyRoster()
    check(hero < 0 || hero === g.actor, 'wrong observer')
    pending = Object.freeze(decision(g.actor, params))
    return pending
  }
  function turn(request) {
    verifyRoster()
    check(pending && request === pending && g.actor >= 0 && physical(g.actor) === request.seat,
      'stale decision')
    return {pot:g.pot, legal:limits()}
  }
  function watch(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  // Preview only the immediately preceding opponent's move. In particular,
  // the Trainer's full board, game log and all hole cards are inaccessible
  // to preview(). Skip any path that would reveal a new card.
  function forecast(params) {
    verifyRoster()
    if (g.actor < 0 || g.actor === hero || g.seats[hero].folded || !g.seats[hero].stack) return []
    const {call,raise,min,max} = limits()
    const candidates = call ? ['f','c'] : ['x']
    if (raise) {
      const size = g.street === 0 ? 3*g.bet : g.bet+Math.round((g.pot+call)/2)
      candidates.push('r'+Math.min(max,Math.max(min,size)), 'r'+min)
    }
    const paths = []
    for (const action of new Set(candidates)) {
      const move = action[0] === 'r' ? {type:'raise',to:Number(action.slice(1))} :
        {type:action === 'f' ? 'fold' : 'call'}
      const after = preview({
        live:'no-limit', cfg:{blind:bb,players:9}, log:[], board:[], street:g.street,
        actor:g.actor, bet:g.bet, increment:g.increment, pot:g.pot,
        seats:g.seats.map(({position,stack,paid,bet,acted,folded,reopen}) =>
          ({position,stack,paid,bet,acted,folded,reopen})),
      }, move)
      if (after.actor !== hero || after.street !== g.street) continue
      const q = decision(hero, params)
      q.actions = Object.freeze([...q.actions,Object.freeze([physical(g.actor),action])])
      const {call,raise,min,max} = legal(after)
      paths.push({action, q:Object.freeze(q), pot:after.pot, legal:{call,raise,min,max}})
    }
    return paths
  }
  function play(action) {
    const l = limits()
    let move
    if (action === 'f' && l.call > 0) move = {type:'fold'}
    else if (action === (l.call ? 'c' : 'x')) move = {type:'call'}
    else {
      check(typeof action === 'string' && /^r[1-9][0-9]*$/.test(action), 'illegal action')
      const to = Number(action.slice(1))
      check(l.raise && chips(to) && to >= l.min && to <= l.max, 'illegal raise')
      move = {type:'raise',to}
    }
    const seat = physical(g.actor)
    g = act(g, move)
    actions.push(Object.freeze([seat, action]))
    pending = undefined
    for (const notify of listeners) notify(action)
  }
  // Keep the original request object as a local turn token across the await.
  // A timeout fallback may supply only action. Both paths recheck legality.
  function apply(request, reply) {
    const {legal:l} = turn(request)
    check(reply && !reply.error && (!('actor' in reply) || reply.actor === request.seat) &&
      (!('call' in reply) || reply.call === l.call) && (!('pot' in reply) || reply.pot === g.pot) &&
      (!('raise_to' in reply) || (l.raise && Array.isArray(reply.raise_to) &&
        reply.raise_to.length === 2 && reply.raise_to[0] === l.min && reply.raise_to[1] === l.max)),
      'engine and host disagree')
    play(reply.action)
  }
  function settle() {
    check(g.actor === -1, 'betting open')
    const reveal = g.seats.filter(s => !s.folded).length > 1
    check(g.reveals === reveal, 'invalid showdown')
    const show = Array(9).fill(null)
    if (reveal) g.seats.forEach((s,i) => {
      if (!s.folded) show[physical(i)] = cards(s.hole,2)
    })
    return Object.freeze({...project('settle',reveal), show:Object.freeze(show)})
  }
  // Return physical-seat balances only. Never call Trainer's gross showdown
  // on the same ledger. The host is responsible for a single atomic commit.
  function balances(receipt) {
    check(g.actor === -1 && receipt?.pot === g.pot && chips(receipt.fee) &&
      Array.isArray(receipt.actions) && receipt.actions.length === actions.length &&
      actions.every(([seat,a],i) => receipt.actions[i]?.seat === seat && receipt.actions[i]?.action === a),
      'receipt does not match hand')
    const {paid, won, next_stack, net} = receipt
    check([paid,won,next_stack,net].every(x => Array.isArray(x) && x.length === 9), 'incomplete ledger')
    g.seats.forEach((s,i) => {
      const j = physical(i)
      check(paid[j] === s.paid && chips(won[j]) && (!s.folded || !won[j]) &&
        next_stack[j] === s.stack + won[j] && net[j] === next_stack[j] - stack[j],
        'inconsistent seat balance')
    })
    check(won.reduce((a,b) => a+b) + receipt.fee === g.pot, 'unbalanced pot')
    return next_stack.slice()
  }
  return Object.freeze({get closed() {return g.actor === -1}, legal:limits, decide, apply, play, settle, balances,
    ...(hero < 0 ? {} : {forecast,watch,turn})})
}
