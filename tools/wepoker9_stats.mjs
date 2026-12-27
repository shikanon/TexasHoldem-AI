// Pure functions for completed, full-ring hands. Input events come from the
// verified C++ public replay, before each move. No player IDs or cards needed.
// The caller filters out the observer and unresolved seats using the deal roster.
const positions = ['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO']
export const positionOf = (seat,button) => positions[(seat-button+9)%9]
const streets = ['preflop', 'flop', 'turn', 'river']
const isSeat = n => Number.isInteger(n) && n >= 0 && n < positions.length
const chips = n => Number.isSafeInteger(n) && n >= 0

// Measure size when the aggressor acts. Later callers add to the pot and a
// short stack may face only a fraction of the original bet. Neither changes
// the public size bucket. For raises use the increment / pot after calling.
function sizing(e, target, bb) {
  if (e.street === 0 && e.to_call === bb) {
    return 'open_' + (target <= 3*bb ? 'le3bb' : target <= 5*bb ? 'le5bb' : 'gt5bb')
  }
  const amount = target - e.to_call
  const pot = e.pot + e.call
  const size = 3*amount <= pot ? 'le33' : 3*amount <= 2*pot ? 'le67' : amount <= pot ? 'le100' : 'over'
  return (e.to_call ? 'raise_' : 'bet_') + size
}

// One row per opportunity. Sum hit and count rows separately. A player may
// face multiple bets with the same size tag in the same hand.
// vpip: any voluntary preflop payment / hands with a preflop decision.
// pfr: any preflop raise / hands with a legal preflop raise option.
// rfi: raise / unopened, unlimped pots with a legal raise option.
// limp: call / decisions facing only the blind (includes completing the SB).
// three_bet, four_bet: raise / legal raise decisions facing one, two raises.
// Legal short all-in raises count as raises. Use the engine's can_raise to
// decide if another player's action is reopened.
// fold_to_three_bet: fold / opener decisions still facing the 3-bet directly.
// cbet: bet / flop checked to the last preflop raiser who can still bet.
// fold_to_cbet: fold / decisions facing that bet before any raise.
// wtsd: reached contested showdown / saw flop, including all-in runouts.
// {street}_{size}[_locked]_{fold,call,raise}: each response to a voluntary
// wager. Locked responses have separate fold/call rows and no raise row.
export function observations({button, bb, actions, live, saw_flop}) {
  if (!isSeat(button) || !chips(bb) || !bb || !Array.isArray(actions) ||
      !Array.isArray(live) || !live.length || !live.every(isSeat) ||
      new Set(live).size !== live.length || typeof saw_flop !== 'boolean') {
    throw Error('invalid full-ring summary')
  }
  const rows = []
  const before = positions.map(() => ({acted:false, paid:false, option:false, raised:false, folded:false}))
  const folded = new Set()
  const record = (seat, metric, hit) => {
    rows.push({seat, position:positionOf(seat,button), metric, hit:Number(hit)})
  }
  let street = 0, faced = '', facedCbet = false
  let previous = null
  let limped = false, opener = -1, aggressor = -1, raises = 0
  for (const e of actions) {
    const {seat, action, can_raise, call, bet, to_call} = e
    if (!isSeat(seat) || folded.has(seat) || !Number.isInteger(e.street) ||
        e.street < street || e.street > 3 || (e.street && !saw_flop) ||
        typeof action !== 'string' || !/^(f|c|x|r[0-9]+)$/.test(action) ||
        typeof can_raise !== 'boolean' || ![e.pot, call, bet, to_call].every(chips) ||
        call > to_call-bet || (call === 0) !== (bet === to_call)) {
      throw Error('invalid public observation')
    }
    if (street !== e.street) {
      street = e.street
      faced = ''
      facedCbet = false
    }
    const raise = action[0] === 'r'
    const target = raise ? Number(action.slice(1)) : 0
    if ((raise && (!can_raise || !chips(target) || target <= to_call)) ||
        (!raise && (action === 'x') !== (call === 0))) {
      throw Error('inconsistent observation action')
    }
    const fold = action === 'f'
    const called = action === 'c'
    // Only the original checker responding to a bet IP, with a legal raise.
    // Exact chip amounts avoid pooling opposite sides of the fixed fee cliff.
    if (street === 3 && folded.size === 7 && call && can_raise &&
        previous?.street === 3 && previous.to_call === 0 && previous.action.startsWith('r') &&
        previous.checker === seat) {
      const tag = 'river_ip_' + previous.pot + '_' + to_call
      record(seat,tag+'_fold',fold)
      record(seat,tag+'_call',called)
      record(seat,tag+'_raise',raise)
    }
    const checker = previous?.street === 3 && previous.action === 'x' ? previous.seat : null
    previous = {...e,checker}
    if (fold) folded.add(seat)
    if (call && faced) {
      const tag = streets[street] + '_' + faced + (can_raise ? '' : '_locked')
      record(seat, tag + '_fold', fold)
      record(seat, tag + '_call', called)
      if (can_raise) record(seat, tag + '_raise', raise)
      if (facedCbet) record(seat, 'fold_to_cbet', fold)
    }
    const cbetOpportunity = street === 1 && !faced && seat === aggressor && can_raise && !call
    if (cbetOpportunity) record(seat, 'cbet', raise)
    if (street === 0) {
      const p = before[seat]
      p.acted = true
      p.option ||= can_raise
      p.paid ||= called || raise
      p.raised ||= raise
      p.folded = fold
      if (raises === 0) {
        if (!limped && can_raise) record(seat, 'rfi', raise)
        if (call) record(seat, 'limp', called)
        limped ||= called
      }
      if (raises === 1 && can_raise) record(seat, 'three_bet', raise)
      if (raises === 2) {
        if (can_raise) record(seat, 'four_bet', raise)
        if (seat === opener) record(seat, 'fold_to_three_bet', fold)
      }
      if (raise) {
        if (!raises) opener = seat
        aggressor = seat
        raises++
      }
    }
    if (raise) {
      faced = sizing(e, target, bb)
      facedCbet = cbetOpportunity
    }
  }
  if (folded.size + live.length !== 9 || live.some(s => folded.has(s)) ||
      (live.length > 1 && !saw_flop)) throw Error('inconsistent final live seats')
  before.forEach((p, seat) => {
    if (p.acted) record(seat, 'vpip', p.paid)
    if (p.option) record(seat, 'pfr', p.raised)
    if (saw_flop && !p.folded) record(seat, 'wtsd', live.length > 1 && live.includes(seat))
  })
  return rows
}

// Beta prior with specified mean and pseudo-count, then Bernoulli updates.
// sd describes uncertainty in the rate, not dispersion of future hand returns.
export function posterior(hits, opportunities, prior, strength) {
  if (![hits, opportunities, prior, strength].every(Number.isFinite) ||
      hits < 0 || hits > opportunities || prior <= 0 || prior >= 1 || strength <= 0) {
    throw RangeError('invalid observations or beta prior')
  }
  const alpha = prior*strength + hits
  const beta = (1-prior)*strength + (opportunities-hits)
  const total = alpha + beta
  if (!Number.isFinite(total) || !alpha || !beta) throw RangeError('unsupported posterior scale')
  const mean = alpha/total
  const sd = Math.sqrt(mean*(beta/total)/(total+1))
  return {mean, sd, alpha, beta}
}
