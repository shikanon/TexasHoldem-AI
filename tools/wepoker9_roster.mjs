// Local hand-level attribution only. Never pass this roster to the betting engine.
const textId = x => typeof x === 'string' && x.length > 0 && x.trim() === x
const validSeat = x => Number.isInteger(x) && x >= 0 && x < 9

// rows contains all nine dealt players, including the observer. null means unknown.
// Callers supply stable IDs within one source. Raw credentials are never IDs.
export function bindHand({ session_id, hand_id, players }) {
  if (!textId(session_id) || !textId(hand_id)) throw Error('missing hand context')
  if (!Array.isArray(players) || players.length !== 9) throw Error('expected nine dealt seats')
  const bySeat = Array(9)
  const ids = new Set()
  for (const { user_id, seat } of players) {
    if (!validSeat(seat) || bySeat[seat]) throw Error('invalid or duplicate seat')
    if (user_id !== null) {
      if (!textId(user_id) || ids.has(user_id)) throw Error('invalid or duplicate user_id')
      ids.add(user_id)
    }
    bySeat[seat] = Object.freeze({ user_id, seat })
  }
  return Object.freeze({
    session_id, hand_id, bySeat: Object.freeze(bySeat),
    // A mismatch must not update any long-term profile or trigger adaptation.
    match(event) {
      if (event.session_id !== session_id || event.hand_id !== hand_id || !validSeat(event.seat)) return null
      const row = bySeat[event.seat]
      return row.user_id !== null && row.user_id === event.user_id ? row : null
    },
  })
}

// Trainer's game.actor indexes the deal order, which rotates with the blinds.
// Only projected member IDs and physical seats are needed. userIds is a verified
// room-local member ID -> stable user_id map for this deal, never a global map.
export function bindTrainerHand({ session_id, hand_id, dealOrder, members, userIds = new Map() }) {
  const seats = new Map()
  for (const { id, seat } of members) {
    if (!Number.isSafeInteger(id) || id < 0 || seats.has(id)) throw Error('invalid room member')
    seats.set(id, seat)
  }
  const players = dealOrder.map(id => ({ seat: seats.get(id), user_id: userIds.get(id) ?? null }))
  const hand = bindHand({ session_id, hand_id, players })
  if (players.some((p, i) => p.seat !== (players[0].seat + i) % 9)) {
    throw Error('full-table deal order inconsistent with physical seats')
  }
  const byActor = Object.freeze(players.map(({ seat }) => hand.bySeat[seat]))
  return Object.freeze({ ...hand, byActor })
}
