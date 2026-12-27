// Node 24. Real Trainer and C++ JSONL integration. The only delay is in tests
// emulating an opponent thinking, or a private fixture simulating a fault.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { Ponder } from '../tools/wepoker9_ponder.mjs'
import { openTrainerHand } from '../tools/wepoker9_trainer.mjs'
import { Worker } from '../tools/wepoker9_worker.mjs'

if (!process.argv[2]) throw Error('usage: node tests/wepoker9_ponder.mjs TRAINER_DIR')
const trainer = pathToFileURL(resolve(process.argv[2])+'/')
const { begin } = await import(new URL('server/friends/hand.ts',trainer))
const { act, legal } = await import(new URL('src/play/engine.ts',trainer))
const { defaults } = await import(new URL('src/friends/model.ts',trainer))
const params = {seed:101,iterations:16,budget_ms:900,continuation:'multiway'}
const untilIdle = async ponder => {
  const stop = performance.now()+4000
  while (ponder.stats.running && performance.now()<stop) await delay(4)
  assert.equal(ponder.stats.running,false)
}
const at = i => (i+7)%9
function deal(hero = 3, mode = 'flop_only') {
  const members = Array.from({length:9},(_,seat)=>({seat,id:30+3*seat}))
  const cfg = {...defaults,mode:'holdem',capacity:9,blind:6,ante:3,straddle:false,twice:false}
  const fees = {mode,rounding:'floor',allocation:'proportional'}
  const lineup = members.map((_,i)=>({id:members[at(i)].id,stack:600}))
  let {game} = begin(cfg,lineup,23,6)
  game.board = '2s3d4h5c6d'.match(/../g)
  game.cfg.hole = ['private']
  game.seats.forEach((s,i)=>{s.hole=i===hero ? ['Ac','As'] : ['??','??']})
  const preview = (g,m) => {
    assert.deepEqual(g.board,[])
    assert.deepEqual(g.log,[])
    assert.ok(!JSON.stringify(g).match(/hole|private|\?\?|2s|Ac/))
    return act(g,m)
  }
  const args = {game,cfg,members,fees,observer:at(hero),legal,preview,
    act:(g,m)=>(game=act(g,m))}
  const hand = openTrainerHand(args)
  return {hand,args,get current(){return game}}
}

const worker = new Worker()
const p = new Ponder()
const diagnostics = []
async function sameAsDirect(hand, action, expectHit, options = params) {
  const before = p.stats
  hand.play(action)
  const started = performance.now()
  const q = hand.decide(options)
  const reply = await p.decide(hand,q)
  const elapsed = performance.now()-started
  assert.equal(p.stats.hits-before.hits,Number(expectHit))
  assert.equal(p.stats.misses-before.misses,Number(!expectHit))
  assert.equal(p.stats.cached,0)
  assert.equal(reply.actor,q.seat,reply.fallback)
  const t = performance.now()
  const direct = await worker.decide(q,hand.legal())
  const directMs = performance.now()-t
  assert.deepEqual(reply,direct)
  hand.apply(q,reply)
  assert.throws(()=>hand.apply(q,reply),/stale/)
  if (expectHit) diagnostics.push({board_cards:q.board.length/2,
    foreground_ms:+elapsed.toFixed(3),direct_ms:+directMs.toFixed(3)})
}

try {
  for (const opt of [{maxBranches:0},{maxBranches:5},{ttlMs:0},{ttlMs:9001}])
    assert.throws(()=>new Ponder(opt),/limits/)
  const first = deal()
  assert.throws(()=>openTrainerHand({...first.args,observer:9}),/observer/)
  assert.throws(()=>first.hand.decide(params),/observer/)
  const predicted = first.hand.forecast(params)
  assert.deepEqual(predicted.map(p=>p.action),['f','c','r18','r12'])
  assert.ok(predicted.every(x=>x.q.board==='' && x.q.seat===at(3) && x.q.hole==='AcAs'))
  assert.equal(first.current.actor,2)
  assert.equal(p.start(deal(4).hand,params),0) // still another player to act
  assert.equal(p.start(first.hand,params),3)
  await untilIdle(p)
  assert.equal(p.stats.cached,3,JSON.stringify(p.stats))
  await sameAsDirect(first.hand,'c',true)

  // A transition to the flop cannot be forecast from the BB check, even
  // when the current observer would act first on the new street.
  const sb = deal(0)
  for (let i=0;i<8;i++) sb.hand.play('c')
  assert.ok(sb.hand.forecast(params).every(x=>x.action!=='x'))
  p.start(sb.hand,params)
  sb.hand.play('x')
  assert.equal(sb.current.street,1)
  assert.equal(p.stats.running,false)
  assert.equal(p.stats.cached,0)
  const bb = deal(1)
  for (let i=0;i<8;i++) bb.hand.play('c')
  bb.hand.play('x')
  assert.ok(bb.hand.forecast(params).every(x=>x.q.board==='2s3d4h'))
  p.start(bb.hand,params)
  await untilIdle(p)
  await sameAsDirect(bb.hand,'x',true)

  // Genuine out-of-tree size and an instant reply. No result may be
  // carried forward, even if the background process finishes just after.
  const different = deal().hand
  p.start(different,params)
  await untilIdle(p)
  await sameAsDirect(different,'r25',false)
  const instant = deal().hand
  p.start(instant,params)
  const cancelled = p.stats.cancelled
  await sameAsDirect(instant,'f',false)
  assert.equal(p.stats.cancelled,cancelled+1)
  const changed = deal().hand
  p.start(changed,params)
  await untilIdle(p)
  await sameAsDirect(changed,'f',false,{...params,seed:102})
  const other = deal().hand
  p.start(other,params)
  await untilIdle(p)
  other.play('f')
  assert.equal(p.stats.cached,1)
  await sameAsDirect(deal().hand,'f',false) // identical cards, seats, number, new deal object
  const spoof = deal()
  spoof.current.seats[2].player++
  assert.throws(()=>p.start(spoof.hand,params),/roster/)
  const stale = deal().hand
  stale.play('c')
  const old = stale.decide(params)
  stale.decide(params)
  await assert.rejects(p.decide(stale,old),/stale/)
  console.log('WPK9 ponder native OK',JSON.stringify({stats:p.stats,diagnostics}))
} finally {
  p.close()
  worker.close()
}

// A fake binary observes only its own input. Simulate abort, incomplete
// work, timeout, invalidation between executable revisions and close.
const dir = mkdtempSync(join(tmpdir(),'wpk9-ponder-'))
const binary = join(dir,'worker.mjs')
function fixture(revision) {
  writeFileSync(binary,`#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { getPriority } from 'node:os'
for await (const line of createInterface({input:process.stdin})) {
  const q = JSON.parse(line)
  if (q.seed === 1) await new Promise(done=>setTimeout(done,1200))
  console.log(JSON.stringify({request_id:q.request_id,actor:q.seat,call:6,pot:36,
    action:'f',raise_to:[12,597],limited:q.seed===2,iterations:q.iterations,
    revision:${revision},input:q,priority:getPriority()}))
}`,{mode:0o700})
}
fixture(1)
const fake = new Ponder({binary,maxBranches:1,timeoutMs:500})
const expires = new Ponder({binary,maxBranches:1,ttlMs:30})
try {
  const hand = deal().hand
  const opt = {...params,continuation:'rollout'}
  fake.start(hand,opt)
  await untilIdle(fake)
  hand.play('f')
  const q = hand.decide(opt)
  const r = await fake.decide(hand,q)
  assert.equal(fake.stats.hits,1)
  assert.equal(r.priority,constants.priority.PRIORITY_LOW)
  assert.deepEqual(r.input,{...q,request_id:1})
  assert.ok(!JSON.stringify(r.input).match(/player|private|user_id|\?\?|2s/))
  let next = deal().hand
  fake.start(next,params)
  await untilIdle(fake)
  next.play('f')
  fixture(2)
  const refreshed = await fake.decide(next,next.decide(params))
  assert.equal(refreshed.revision,2)
  assert.equal(fake.stats.misses,1)
  for (const patch of [{budget_ms:901},{iterations:15},{continuation:'checkdown'}]) {
    next = deal().hand
    fake.start(next,params)
    await untilIdle(fake)
    next.play('f')
    const nq = next.decide({...params,...patch})
    const fresh = await fake.decide(next,nq)
    assert.deepEqual(fresh.input,{...nq,request_id:fresh.input.request_id})
    assert.equal(fake.stats.hits,1)
  }
  for (const seed of [1,2]) {
    fake.start(deal().hand,{...params,seed})
    await untilIdle(fake)
    assert.equal(fake.stats.cached,0)
  }
  assert.equal(fake.stats.timeouts,1)
  assert.equal(fake.stats.discarded,2)
  expires.start(deal().hand,{...params,seed:1})
  await untilIdle(expires)
  assert.equal(expires.stats.expired,1)
  assert.equal(expires.stats.cancelled,1)
  fake.start(deal().hand,{...params,seed:1})
  fake.close()
  assert.equal(fake.stats.running,false)
  assert.equal(fake.stats.cached,0)
  await assert.rejects(fake.decide(hand,q),/unavailable/)
  console.log('WPK9 ponder guards OK — private input, priority, expiry, revision, limits, timeout, close')
} finally {
  fake.close()
  expires.close()
  rmSync(dir,{recursive:true,force:true})
}
