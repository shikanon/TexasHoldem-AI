// Offline hand-level integration. Every user, card and database is synthetic.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from '../tools/wepoker9_worker.mjs'
import { SessionStore } from '../tools/wepoker9_session.mjs'

const dir = mkdtempSync(join(tmpdir(), 'wpk9-session-'))
const file = join(dir, 'test.sqlite')
const worker = new Worker()
const offline = {request() { throw Error('a cached retry must not re-run the engine') }}
const source = 'test-only'
const observer = 'observer'
const target = '90071992547409920001'
const neighbor = '90071992547409920002'
const ids = [observer,neighbor,'0007','three','four',null,'six','outgoing',target]
const roster = users => users.map((user_id,seat) => ({user_id,seat}))
const ready = Array(9).fill(600)
const zero = Array(9).fill(0)
const folds = (...seats) => seats.map(i => [i,'f'])
const common = {op:'settle',profile:'wpk9-each-1sb',sb:3,bb:6,
  mode:'fixed100',rounding:'floor',allocation:'proportional',board:'',show:Array(9).fill(null)}
const first = {
  source,session_id:'cash',hand_id:'h1',sequence:1,hero:0,players:roster(ids),
  request:{...common,button:8,stack:ready,actions:[...folds(2,3,4,5,6,7),[8,'r18'],...folds(0,1)]},
}
const at = (store, input) => store.receipt(input.source,input.session_id,input.hand_id)
const metric = (rows,name) => rows.find(r => r.metric === name)
let store, audit
try {
  store = new SessionStore(file)
  audit = new DatabaseSync(file)
  const count = () => audit.prepare('SELECT count(*) AS n FROM wpk9_hands').get().n
  const stats = () => audit.prepare('SELECT * FROM wpk9_stats ORDER BY source,observer,rule,user,position,metric').all()
  assert.equal(at(store,first),null)

  // Neither the roster nor the request may change while waiting for the IPC reply.
  const mutable = structuredClone(first)
  const pending = store.commit(worker,mutable)
  mutable.players[8].user_id = 'wrong'
  mutable.request.stack[8] = 42
  mutable.request.actions.length = 0
  const one = await pending
  const query = (extra={}) => store.profile({source,observer,user_id:target,rule:one.rule,...extra})
  assert.deepEqual(one.opening,ready)
  assert.equal(one.pot,42)
  assert.equal(one.fee,0)
  assert.deepEqual(one.next_stack,[594,591,597,597,597,597,597,597,633])
  assert.deepEqual(one.total_net,one.net)
  assert.deepEqual(at(store,first),one)
  assert.deepEqual(metric(query({position:'BTN'}),'vpip'), {metric:'vpip',hits:1,opportunities:1})
  assert.equal(metric(query({user_id:neighbor}),'vpip').hits,0)
  assert.equal(metric(query({user_id:'0007'}),'vpip').opportunities,1)
  assert.deepEqual(query({user_id:'7'}),[])
  assert.deepEqual(query({observer:'different'}),[])
  assert.deepEqual(query({source:'different'}),[])
  assert.deepEqual(query({user_id:'wrong'}),[])
  assert.throws(() => query({user_id:null}), /unknown profile/)
  assert.throws(() => query({user_id:observer}), /unknown profile/)
  assert.deepEqual(new Set(stats().map(row => row.user)),new Set(ids.filter(x => x && x!==observer)))
  assert.equal(count(),1)
  const baseline = stats()
  const retry = {...first,players:first.players.toReversed()}
  assert.deepEqual(await store.commit(offline,retry),one)
  await assert.rejects(store.commit(offline,{...first,hero:1}),/conflicting hand/)
  await assert.rejects(store.commit(worker,{...first,hero:5}),/invalid observer/)

  // Physical seats 0/3 and 4/8 trade places, the button moves, 7 is replaced,
  // 5 is still anonymous. Only the returning target buys an extra 60 chips.
  const moved = ['three',neighbor,'0007',observer,target,null,'six','incoming','four']
  const opening = [597,591,597,594,693,600,597,720,597]
  const second = {...first,hand_id:'h2',sequence:2,hero:3,players:roster(moved),adjustments:zero.with(4,60),
    request:{...common,button:0,stack:opening,actions:[...folds(3,4,5,6,7,8),[0,'r18'],...folds(1,2)]}}
  for (const [patch,reason] of [
    [{sequence:3}, /out-of-order/],
    [{sequence:1,hand_id:'late'}, /out-of-order/],
    [{adjustments:zero}, /carry mismatch/],
    [{adjustments:second.adjustments.with(7,120)}, /without previous/],
    [{adjustments:second.adjustments.with(5,3)}, /without previous/],
    [{hero:4}, /changed observer/],
    [{request:{...second.request,mode:'every_hand'}}, /rules/],
    [{request:{...second.request,profile:'wpk9-each-1bb'}}, /rules/],
  ]) await assert.rejects(store.commit(worker,{...second,...patch}),reason)
  const broken = {async request(q) {
    const receipt = await worker.request(q)
    receipt.next_stack[1]++
    return receipt
  }}
  await assert.rejects(store.commit(broken,second), /unbalanced receipt/)
  assert.deepEqual(stats(),baseline)
  assert.equal(count(),1)

  // Cause an actual SQLite error AFTER the hand and some stats have been
  // written. The aborted hand must be fully recoverable on the next attempt.
  audit.exec(`CREATE TRIGGER fail_stats BEFORE INSERT ON wpk9_stats
    WHEN NEW.user='incoming' AND NEW.metric='vpip'
    BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;`)
  await assert.rejects(store.commit(worker,second),/synthetic write failure/)
  assert.equal(at(store,second),null)
  assert.deepEqual(stats(),baseline)
  assert.equal(count(),1)
  audit.exec('DROP TRIGGER fail_stats')
  // Two connections miss the retry cache before a single shared engine reply.
  // Exactly one may insert the hand. The second must re-check under the lock.
  const reconnect = new SessionStore(file)
  let two
  try {
    const reply = worker.request(second.request)
    const channel = {request:() => reply}
    const [saved,read] = await Promise.all([store.commit(channel,second),reconnect.commit(channel,second)])
    assert.deepEqual(read,saved)
    two = saved
  } finally {
    reconnect.close()
  }
  assert.deepEqual(two.opening,opening)
  assert.deepEqual(two.adjustments,zero.with(4,60))
  assert.deepEqual(two.new_or_unknown,[5,7])
  assert.equal(two.next_stack[4],690)
  assert.equal(two.next_stack[3],591)
  assert.deepEqual(metric(query(),'vpip'),{metric:'vpip',hits:1,opportunities:2})
  assert.equal(metric(query({position:'UTG+1'}),'pfr').hits,0)
  assert.equal(metric(query({position:'BTN'}),'pfr').hits,1)
  for (const user_id of ['incoming','outgoing'])
    assert.equal(metric(query({user_id}),'vpip').opportunities,1)
  const beta = metric(query({prior:0.25,strength:4}),'vpip')
  assert.equal(beta.alpha,2)
  assert.equal(beta.beta,4)
  assert.equal(beta.mean,1/3)
  assert.ok(Math.abs(beta.sd - Math.sqrt(2/63)) < 1e-12)
  assert.equal(count(),2)

  // A delayed, identical prior hand is a read only. New seq=1 under a fresh
  // session may use another fee rule, without pooling incompatible opportunities.
  store.close()
  store = new SessionStore(file)
  assert.deepEqual(await store.commit(offline,first),one)
  assert.deepEqual(await store.commit(offline,second),two)
  assert.deepEqual(at(store,second),two)
  const percentage = {...first,session_id:'percentage',request:{...first.request,mode:'every_hand'}}
  const other = await store.commit(worker,percentage)
  assert.notEqual(other.rule,one.rule)
  assert.equal(other.fee,1)
  assert.equal(metric(query({rule:other.rule}),'vpip').opportunities,1)
  assert.equal(metric(query(),'vpip').opportunities,2)

  // Preflop all-in. Premium and payout belong to a separate external wallet.
  // No receipt, sample, or session position is committed until payout arrives.
  const quote = {id:'turn-cover',seat:2,street:1,pots:[0],base:44,outs:2,
    offers:[{coverage:44,premium:4}]}
  const insured = {...first,source:'synthetic-insurance',quotes:[quote],request:{
    ...common,button:8,stack:ready.with(1,60).with(2,60),
    actions:[[2,'r57'],...folds(3,4,5,6,7,8,0),[1,'c']],
    board:'2c4d7hKc9s',show:Array(9).fill(null).with(1,'KsKh').with(2,'AsAh'),
  }}
  const beforeInsurance = stats()
  await assert.rejects(store.commit(worker,insured), /unresolved insurance/)
  assert.equal(at(store,insured),null)
  assert.deepEqual(stats(),beforeInsurance)
  assert.equal(count(),3)
  const complete = {...insured,settlements:[{id:quote.id,payout:44}]}
  const settled = await store.commit(worker,complete)
  assert.equal(settled.pot,144)
  assert.equal(settled.fee,100)
  assert.equal(settled.next_stack[2],0)
  assert.equal(settled.net[2],-60)
  assert.equal(settled.total_net[2],-20)
  assert.deepEqual(settled.insurance.net,zero.with(2,40))
  assert.equal(settled.total_net.reduce((a,b)=>a+b),-60)
  assert.ok(!JSON.stringify(at(store,insured)).includes('AsAh'))
  assert.equal(metric(query({source:insured.source,user_id:'0007'}),'wtsd').hits,1)
  assert.equal(metric(query({user_id:'0007'}),'vpip').hits,0)
  assert.deepEqual(at(store,first),one)
  assert.deepEqual(await store.commit(offline,complete),settled)
  assert.deepEqual(await store.commit(offline,{...complete,quotes:[quote,quote],
    settlements:complete.settlements.concat(complete.settlements)}),settled)
  await assert.rejects(store.commit(offline,{...complete,settlements:[{id:quote.id,payout:0}]}),
    /conflicting hand/)
  assert.equal(count(),4)
  console.log('WPK9 sessions OK — SQLite rollback, restarts, carry, ID attribution, Bayesian profile and insurance')
} finally {
  audit?.close()
  store?.close()
  worker.close()
  rmSync(dir,{recursive:true,force:true})
}
