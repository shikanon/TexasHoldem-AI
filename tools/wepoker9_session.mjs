// Offline, single-observer storage. Never pass the roster or stored history to
// the engine. Persist only synthetic or source-scoped pseudonymous IDs.
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { bindHand } from './wepoker9_roster.mjs'
import { insurance } from './wepoker9_insurance.mjs'
import { observations, posterior, positionOf } from './wepoker9_stats.mjs'

const id = x => typeof x === 'string' && x.length && x === x.trim() && !x.includes('\0')
function check(ok, message) { if (!ok) throw Error('WPK9 session: '+message) }
function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical)
  if (x && typeof x === 'object')
    return Object.fromEntries(Object.keys(x).sort().map(k => [k,canonical(x[k])]))
  return x
}
function fingerprint(x) {
  return createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex')
}
const total = xs => xs.reduce((sum,x) => sum + BigInt(x),0n)
// Accept retransmissions and reordered copies of the very same contract.
// Different records with the same ID still reach insurance() for validation.
const eventSet = rows => [...new Set(rows.map(row=>JSON.stringify(canonical(row))))].sort()
function rules(q) {
  return JSON.stringify(['wpk9.v3',q.profile,q.sb,q.bb,q.mode,q.rounding,q.allocation,'wallet-v1'])
}

function verifyReceipt(q, result) {
  const {actions, net, fee, won, paid, next_stack, pot} = result
  const chips = x => Number.isSafeInteger(x) && x >= 0
  check([won,paid,next_stack].every(xs => Array.isArray(xs) && xs.length === 9 && xs.every(chips)) &&
    net.length === 9 && chips(fee) && chips(pot) && total(net) === -BigInt(fee) &&
    total(won) + BigInt(fee) === BigInt(pot) && total(paid) === BigInt(pot) &&
    net.every((x,i) => x === won[i]-paid[i] && next_stack[i] === q.stack[i]+x),
    'unbalanced receipt')
  check(actions.length === q.actions.length && actions.every((e,i) => e.seat === q.actions[i][0] &&
    e.action === q.actions[i][1]), 'replayed action mismatch')
}

export class SessionStore {
  #db
  constructor(path = ':memory:') {
    this.#db = new DatabaseSync(path)
    this.#db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS wpk9_hands (
        source TEXT NOT NULL, session TEXT NOT NULL, hand TEXT NOT NULL,
        seq INTEGER NOT NULL, rule TEXT NOT NULL, fingerprint TEXT NOT NULL,
        roster TEXT NOT NULL, receipt TEXT NOT NULL, observer TEXT NOT NULL,
        PRIMARY KEY(source,session,hand), UNIQUE(source,session,seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS wpk9_stats (
        source TEXT NOT NULL, observer TEXT NOT NULL, rule TEXT NOT NULL,
        user TEXT NOT NULL, position TEXT NOT NULL, metric TEXT NOT NULL,
        hits INTEGER NOT NULL, opportunities INTEGER NOT NULL,
        PRIMARY KEY(source,observer,rule,user,position,metric)
      ) STRICT;
    `)
  }
  close() { this.#db.close() }

  receipt(source, session, hand) {
    const row = this.#db.prepare('SELECT receipt FROM wpk9_hands WHERE source=? AND session=? AND hand=?')
      .get(source,session,hand)
    return row ? JSON.parse(row.receipt) : null
  }

  // Query only prior committed observations for one observer and exact rules.
  profile({source,observer,user_id,rule,position,prior,strength}) {
    check([source,observer,user_id,rule].every(id) && observer !== user_id, 'unknown profile')
    const rows = this.#db.prepare(`SELECT metric,SUM(hits) AS hits,SUM(opportunities) AS opportunities
      FROM wpk9_stats WHERE source=? AND observer=? AND rule=? AND user=? AND (? IS NULL OR position=?)
      GROUP BY metric ORDER BY metric`).all(source,observer,rule,user_id,position??null,position??null)
    return rows.map(r => ({...r,...(prior === undefined ? {} :
      posterior(r.hits,r.opportunities,prior,strength))}))
  }

  // Diagnostic only. The caller must not replace the worker's action with
  // this estimate. Never pass receipt IDs or a raw player identifier to C++.
  shadow({source,session_id,hand_id,players,request:q,reply}) {
    const {bySeat} = bindHand({session_id,hand_id,players})
    const r = reply.river_scenarios
    if (!r || q.op !== 'decide' || reply.actor !== q.seat || !id(source) ||
        this.receipt(source,session_id,hand_id)) return []
    const observer = bySeat[q.seat]?.user_id
    const opponent = bySeat[r.opponent]?.user_id
    if (!observer || !opponent || observer === opponent) return []
    const rows = this.profile({source,observer,user_id:opponent,rule:rules(q),
      position:positionOf(r.opponent,q.button)})
    return riverEvidence(reply.pot,r.rows,rows)
  }

  async commit(worker, input) {
    // Capture values before await. This method never runs IPC under a DB lock.
    const {source,session_id,hand_id,sequence,hero,players,request:q,quotes=[],settlements=[],
      adjustments=Array(9).fill(0)} = structuredClone(input)
    const {bySeat} = bindHand({session_id,hand_id,players})
    const observer = bySeat[hero]?.user_id
    check([source,session_id,hand_id,observer].every(id) && Number.isInteger(hero) &&
      bySeat.every(p=>p.user_id===null || id(p.user_id)), 'invalid observer or source')
    check(q.op === 'settle' && Number.isSafeInteger(sequence) && sequence>0,'invalid terminal record')
    check(Array.isArray(adjustments) && adjustments.length===9 && adjustments.every(Number.isSafeInteger),
      'invalid adjustments')
    const rule = rules(q)
    const key = [source,session_id,hand_id]
    const hash = fingerprint([bySeat,hero,q,eventSet(quotes),eventSet(settlements),sequence,adjustments])
    const previous = () => {
      const row = this.#db.prepare('SELECT fingerprint,receipt FROM wpk9_hands WHERE source=? AND session=? AND hand=?')
        .get(...key)
      if (!row) return null
      check(row.fingerprint === hash, 'conflicting hand retry')
      return JSON.parse(row.receipt)
    }
    const cached = previous()
    if (cached) return cached
    const result = await worker.request(q)
    verifyReceipt(q,result)
    const ins = insurance({pots:result.pots,live:result.live,street:result.street,quotes,settlements})
    check(ins.complete,'unresolved insurance payout')
    const combined = result.net.map((n,i) => n + ins.net[i])
    check(combined.every(Number.isSafeInteger) && total(combined) === total(ins.net)-BigInt(result.fee),
      'wallet overflow or mismatch')
    const rows = observations({button:q.button,bb:q.bb,actions:result.actions,live:result.live,saw_flop:result.saw_flop})
    const receipt = {...result,rule,sequence,button:q.button,opening:q.stack,board:q.board,
      adjustments,insurance:ins,total_net:combined}
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const repeated = previous()
      if (repeated) {
        this.#db.exec('COMMIT')
        return repeated
      }
      const last = this.#db.prepare(`SELECT * FROM wpk9_hands WHERE source=? AND session=?
        ORDER BY seq DESC LIMIT 1`).get(source,session_id)
      check(sequence === (last?.seq ?? 0)+1,'missing or out-of-order hand')
      const balances = new Map()
      if (last) {
        check(last.rule===rule && last.observer===observer,'changed observer or rules')
        const prev = JSON.parse(last.receipt)
        for (const p of JSON.parse(last.roster)) if (p.user_id!==null)
          balances.set(p.user_id,prev.next_stack[p.seat])
      }
      const unverified = []
      for (const {seat,user_id} of bySeat) {
        if (balances.has(user_id)) {
          check(balances.get(user_id)+adjustments[seat] === q.stack[seat],'carry mismatch')
        } else {
          check(adjustments[seat] === 0,'adjustment without previous balance')
          if (last) unverified.push(seat)
        }
      }
      receipt.new_or_unknown = unverified
      this.#db.prepare('INSERT INTO wpk9_hands VALUES(?,?,?,?,?,?,?,?,?)')
        .run(...key,sequence,rule,hash,JSON.stringify(bySeat),JSON.stringify(receipt),observer)
      const update = this.#db.prepare(`INSERT INTO wpk9_stats VALUES(?,?,?,?,?,?,?,1)
        ON CONFLICT(source,observer,rule,user,position,metric) DO UPDATE SET
          hits=hits+excluded.hits, opportunities=opportunities+1`)
      for (const row of rows) {
        const user = bySeat[row.seat].user_id
        if (row.seat!==hero && user!==null)
          update.run(source,observer,rule,user,row.position,row.metric,row.hit)
      }
      this.#db.exec('COMMIT')
      return receipt
    } catch (e) {
      this.#db.exec('ROLLBACK')
      throw e
    }
  }
}

// Symmetric Dirichlet(2,2,2) is an explicit study prior. Estimate a lower and
// upper payoff within each response from the C++ terminal ledger. Then price
// those bounds under the response posterior, allowing two posterior SDs for
// frequency uncertainty. This is a screening score, not a confidence guarantee.
function riverEvidence(pot,candidates,rows) {
  const index = new Map(rows.map(row=>[row.metric,row]))
  const responses = ['fold','call','raise']
  return candidates.map(c => {
    const key = 'river_ip_'+pot+'_'+c.action.slice(1)+'_'
    const counts = responses.map(a=>index.get(key+a)?.hits ?? 0)
    const n = counts.reduce((x,y)=>x+y,0)
    const p = counts.map(h=>(h+2)/(n+6))
    const expected = k => responses.reduce((v,a,i)=>v+p[i]*c[a][k],0)
    const low=expected(0), high=expected(1)
    const variance = responses.reduce((v,a,i)=>v+p[i]*(c[a][0]-low)**2,0)/(n+7)
    const score = low - 2*Math.sqrt(variance)
    return {action:c.action, opportunities:n, response:{fold:p[0],call:p[1],raise:p[2]},
      min_mean:low,max_mean:high,score,review:n>=30 && score>0,applied:false}
  })
}
