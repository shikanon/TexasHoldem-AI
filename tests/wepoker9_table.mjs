// No extra draws and no policy change when speculation is enabled.
// The same real Trainer hands advance through mixed lineups and net carry.
import assert from 'node:assert/strict'
import { table } from '../tools/wepoker9_table.mjs'
const trainer=process.argv[2]
if (!trainer) throw Error('expected TRAINER_DIR')
const cfg={seed:18,hands:2,iterations:16,budget_ms:900}
const plain=await table(trainer,cfg)
const immediate=await table(trainer,{...cfg,think_ms:0})
const delayed=await table(trainer,{...cfg,think_ms:120})
for (const r of [immediate,delayed]) {
  assert.deepEqual(r.result.audit,plain.result.audit)
  for (const key of ['hero_net_chips','table_fee_chips','topups','topup_chips'])
    assert.equal(r.result[key],plain.result[key])
  assert.equal(r.ponder.hits+r.ponder.misses,r.result.search.decisions)
  assert.equal(r.ponder.running,false)
  assert.equal(r.ponder.cached,0)
  assert.equal(r.result.search.timeouts,0)
}
assert.equal(plain.ponder.windows,0)
assert.equal(immediate.ponder.hits,0)
assert.ok(immediate.ponder.cancelled>0)
assert.ok(delayed.ponder.windows>0)
assert.ok(plain.result.audit.byStreet[1]>0)
await assert.rejects(table(trainer,{think_ms:-1}),/invalid/)
const research={...cfg,continuation:'research'}
const a=await table(trainer,research), b=await table(trainer,{...research,think_ms:60})
assert.deepEqual(a.result.audit,b.result.audit)
assert.ok(b.ponder.windows>0 && b.result.search.timeouts===0)
await assert.rejects(table(trainer,{continuation:'blueprint'}),/invalid/)
console.log('WPK9 mixed Trainer table OK — identical action and settlement digests with and without speculation')
