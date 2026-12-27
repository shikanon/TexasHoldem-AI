// Hand-local replay. This module neither reads cards nor moves table chips.
// A quote ID must be unique within one hand, including across streets.
function check(ok, message) {
  if (!ok) throw Error('insurance: ' + message)
}
const chips = n => Number.isSafeInteger(n) && n >= 0
const seatIndex = n => chips(n) && n < 9
const validId = id => typeof id === 'string' && id.length > 0 && id === id.trim()
function fields(row, names) {
  check(row && typeof row === 'object' && !Array.isArray(row) &&
    Object.keys(row).every(k => names.includes(k)), 'unexpected fields')
}
function add(a, b) {
  check(chips(a + b), 'chip sum overflow')
  return a + b
}

// Copy only the public terms. Normalize sets so a reordered retry is idempotent.
function publicTerms(q) {
  fields(q, ['id','seat','street','pots','outs','base','offers','expired','available'])
  const {id, seat, street, outs = null, base = null, expired = false, available = null} = q
  check(validId(id) && seatIndex(seat), 'invalid quote ID or seat')
  check(street === 1 || street === 2, 'expected flop or turn quote')
  check(typeof expired === 'boolean', 'invalid expiry')
  check(outs === null || (chips(outs) && outs <= 52), 'invalid outs')
  check(base === null || chips(base), 'invalid insurable amount')
  check(available === null || chips(available), 'invalid wallet balance')
  check(Array.isArray(q.pots) && q.pots.length && q.pots.every(seatIndex) &&
    new Set(q.pots).size === q.pots.length, 'invalid covered pots')
  const pots = [...q.pots].sort((a,b) => a-b)
  const prices = new Map()
  check(q.offers == null || Array.isArray(q.offers), 'invalid offers')
  for (const offer of q.offers ?? []) {
    fields(offer, ['coverage','premium'])
    const {coverage, premium = null} = offer
    check(chips(coverage) && coverage > 0 && (base === null || coverage <= base), 'invalid coverage')
    check(premium === null || chips(premium), 'invalid premium')
    check(!prices.has(coverage) || prices.get(coverage) === premium, 'ambiguous premium')
    prices.set(coverage, premium)
  }
  const offers = [...prices].sort(([a],[b]) => a-b)
  return {id, seat, street, pots, outs, base, offers, expired, available}
}

function decide({outs, base, offers, expired, available}) {
  const skip = reason => ({action:'skip', reason, coverage:0, premium:0})
  if (expired) return skip('expired')
  if (outs === 0) return skip('zero_outs')
  if (outs >= 5) return skip('five_plus')
  if (outs === null || base === null || !offers.length) return skip('missing_terms')
  const coverage = outs <= 2 ? base : base / 2
  const offer = offers.find(([n]) => n === coverage)
  if (!offer) return skip('no_exact_offer')
  const premium = offer[1]
  if (premium === null) return skip('missing_terms')
  if (available !== null && premium > available) return skip('insufficient_funds')
  return {action:'buy', reason:outs <= 2 ? 'full' : 'half', coverage, premium}
}

// Entry point for a new quote. No board, future payout, or result is accepted.
export function chooseInsurance(quote) {
  return decide(publicTerms(quote))
}

// Replay after betting closes. street is the last betting street, not the last
// board dealt. Receipts refer to one external wallet per seat. Missing payment
// confirmation and an explicit zero payment have different meanings.
export function insurance({pots, live, street, quotes = [], settlements = []}) {
  check(Array.isArray(quotes) && Array.isArray(settlements), 'invalid events')
  check(chips(street) && street <= 3 && Array.isArray(live) && live.every(seatIndex) &&
    new Set(live).size === live.length && Array.isArray(pots), 'invalid hand context')
  const seen = new Map()
  const covered = new Set()
  const purchases = new Map()
  const decisions = []
  const premium = Array(9).fill(0)
  const payout = Array(9).fill(0)
  for (const quote of quotes) {
    const terms = publicTerms(quote)
    const {id, seat, pots: indices, base, outs} = terms
    const signature = JSON.stringify(terms)
    if (seen.has(id)) {
      check(seen.get(id) === signature, 'conflicting duplicate quote')
      continue
    }
    seen.set(id, signature)
    check(live.length >= 2 && live.includes(seat) && street <= terms.street,
      'no insurance window for this seat')
    let gross = 0
    for (const index of indices) {
      const pot = pots[index]
      check(pot && chips(pot.gross) && Array.isArray(pot.eligible) &&
        pot.eligible.includes(seat) && pot.eligible.some(i => i !== seat && live.includes(i)),
        'ineligible or uncontested pot')
      gross = add(gross, pot.gross)
    }
    check(base === null || base <= gross, 'base exceeds covered pots')
    const decision = {id, seat, street:terms.street, pots:indices, base, outs, ...decide(terms)}
    decisions.push(decision)
    if (decision.action === 'skip') continue
    for (const index of indices) {
      const key = [seat, terms.street, index].join('/')
      check(!covered.has(key), 'overlapping coverage')
      covered.add(key)
    }
    premium[seat] = add(premium[seat], decision.premium)
    decision.payout = null
    purchases.set(id, decision)
  }
  for (const payment of settlements) {
    fields(payment, ['id','payout'])
    const d = purchases.get(payment.id)
    check(d, 'settlement without purchase')
    check(chips(payment.payout) && payment.payout <= d.coverage, 'invalid payout')
    check(d.payout === null || d.payout === payment.payout, 'conflicting duplicate settlement')
    d.payout = payment.payout
  }
  const pending = []
  for (const d of purchases.values()) {
    if (d.payout === null) pending.push(d.id)
    else payout[d.seat] = add(payout[d.seat], d.payout)
  }
  for (const id of pending) payout[purchases.get(id).seat] = null
  const net = payout.map((n, i) => n === null ? null : n - premium[i])
  return {complete:!pending.length, decisions, pending, premium, payout, net}
}
