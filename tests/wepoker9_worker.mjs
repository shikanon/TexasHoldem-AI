// Node 24. A private disposable JSONL fixture, no room or network access.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from '../tools/wepoker9_worker.mjs'

const dir = mkdtempSync(join(tmpdir(), 'wepoker9-worker-'))
const binary = join(dir,'worker.mjs')
const fixture = String.raw`#!/usr/bin/env node
import { createInterface } from 'node:readline'
let previous
for await (const line of createInterface({input:process.stdin})) {
  const q = JSON.parse(line)
  const result = {pid:process.pid, request_id:q.request_id, actor:q.seat, action:'c',
    call:6, raise_to:[12,597], input:q}
  const json = () => JSON.stringify(result)
  switch (q.seed) {
    case 1: console.log('bad{'); continue
    case 2: process.exit(2)
    case 3: result.actor = 3; break
    case 4: result.call = 5; break
    case 5: result.action = 'r11'; break
    case 6: result.action = 'r598'; break
    case 7: result.action = 'r12'; break
    case 8: result.action = 'r597'; break
    case 9: result.action = 'r012'; break
    case 10: result.action = 'x'; break
    case 11: result.call = 0; delete result.raise_to; result.action = 'f'; break
    case 12: result.call = 0; delete result.raise_to; result.action = 'x'; break
    case 13: result.call = 0; delete result.raise_to; result.action = 'r12'; break
    case 14: result.action = 'f'; break
    case 15: result.raise_to = [12,590]; break
    case 16: console.log(JSON.stringify({error:'rejected'})); continue
    case 17: process.stdout.write(json()+'\n'+json()+'\n'); continue
    case 18: delete result.request_id; break
    case 19: result.message = '启动正常'
      const bytes = Buffer.from(json()+'\n')
      process.stdout.write(bytes.subarray(0,-5))
      await new Promise(done => setTimeout(done,10))
      process.stdout.write(bytes.subarray(-5))
      continue
    case 20: console.log('[]'); continue
    case 21: process.stdout.write('x'.repeat(4200000)+'\n'); continue
    case 22: console.log(previous); continue // duplicate from a previous request
    case 23: result.action = 'r15.5'; break
    case 24: result.call = 0; delete result.raise_to; break
    case 25: process.stdout.write(Buffer.from([0xff,10])); continue
    case 26: await new Promise(done => setTimeout(done,1200)); break
  }
  previous = json()
  console.log(previous)
}
`
const q = {op:'decide',profile:'wpk9-each-1sb',mode:'fixed100',rounding:'floor',
  allocation:'proportional',sb:3,bb:6,button:8,stack:Array(9).fill(600),actions:[],
  seat:2,hole:'KhKd',board:'',budget_ms:25,iterations:8,seed:0}
const legal = {call:6,raise:true,min:12,max:597}
const free = {call:0,raise:false,min:0,max:0}
const worker = new Worker({binary,timeoutMs:500})
const decide = (seed,limits=legal) => worker.decide({...q,seed},limits)
const checkFault = async (seed,limits=legal,fallback='illegal response') =>
  assert.deepEqual(await decide(seed,limits), {action:limits.call ? 'f' : 'x',fallback})
try {
  writeFileSync(binary,fixture,{mode:0o700})
  for (const timeoutMs of [0,0.1,-1,9001,NaN])
    assert.throws(() => new Worker({timeoutMs}), /timeoutMs/)
  const first = await worker.decide({...q,show:['KsKc'],user_id:'0007',request_id:999,
    reserve:['Ac'],toJSON:()=>({op:'settle'})},legal)
  assert.equal(first.action,'c', JSON.stringify(first))
  assert.equal(Object.hasOwn(first,'request_id'),false)
  assert.deepEqual(first.input,{...q,request_id:1})
  const next = await worker.request({op:'solve',seed:0})
  assert.equal(next.pid,first.pid)
  assert.equal(next.input.request_id,2)
  // No queue. The concurrent rejection must not cancel the accepted request.
  const split = worker.request({...q,seed:19})
  await assert.rejects(worker.request(q),/busy/)
  assert.deepEqual(await decide(0),{action:'f',fallback:'worker busy'})
  assert.equal((await split).message,'启动正常')
  await assert.rejects(worker.request({op:'solve',seed:22}),/stale response/)
  assert.notEqual((await decide(0)).pid,first.pid)

  assert.equal((await decide(7)).action,'r12')
  assert.equal((await decide(8)).action,'r597')
  assert.equal((await decide(12,free)).action,'x')
  assert.equal((await decide(14)).action,'f')
  for (const seed of [3,4,5,6,9,10,15,23]) await checkFault(seed)
  for (const seed of [11,13,24]) await checkFault(seed,free)
  await assert.rejects(worker.decide(q,{call:null}),/invalid host call/)
  assert.equal((await worker.decide({...q,op:'settle'},legal)).fallback,'invalid decision input')
  assert.equal((await worker.decide({...q,actions:[[2,'c','secret']]},legal)).fallback,'invalid public action')
  await assert.rejects(worker.request({...q,stack:[{},...q.stack.slice(1)]}),/invalid stack/)
  for (const seed of [1,2,3,16,17,18,20,21,25]) {
    const before = await decide(0)
    await assert.rejects(worker.request({...q,seed}))
    const after = await decide(0)
    assert.ok(after.pid && before.pid && after.pid !== before.pid)
  }
  await checkFault(26,free,'timeout')
  assert.equal((await decide(0)).action,'c')
  const waiting = worker.request({...q,seed:26})
  worker.close()
  worker.close()
  await assert.rejects(waiting,/closed/)
  await assert.rejects(worker.request(q),/closed/)
  const missing = new Worker({binary:join(dir,'missing')})
  try {
    const result = await missing.decide(q,legal)
    assert.ok(result.fallback)
    assert.equal(result.action,'f')
  } finally {
    missing.close()
  }
  if (process.argv[2] === '--engine') {
    const real = new Worker()
    try {
      const r = await real.decide(q,legal)
      assert.equal(r.actor,2,JSON.stringify(r))
      assert.equal(r.call,6)
      assert.ok(r.action && !Object.hasOwn(r,'request_id'))
    } finally {
      real.close()
    }
  }
  console.log('WPK9 worker OK — whitelist, IDs, legal moves, single flight, restart, deadlines and close')
} finally {
  worker.close()
  rmSync(dir,{recursive:true,force:true})
}
