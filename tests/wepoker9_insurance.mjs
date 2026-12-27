// Independent synthetic public quotes. No random cards, solver or room connection.
import assert from 'node:assert/strict'
import { chooseInsurance, insurance } from '../tools/wepoker9_insurance.mjs'

const context = {
  street:0, live:[1,3,8],
  pots:[{gross:600,fee:12,eligible:[1,3,8]},{gross:300,fee:6,eligible:[1,8]}],
}
const q = {
  id:'90071992547409920001', seat:3, street:1, pots:[0], outs:3, base:600,
  offers:[{coverage:300,premium:13},{coverage:600,premium:29}],
}
const replay = (quotes,settlements=[],overrides={}) => insurance({...context,quotes,settlements,...overrides})
const payment = (payout,id=q.id) => ({id,payout})
const zero = Array(9).fill(0)
assert.deepEqual(insurance(context), {
  complete:true, decisions:[], pending:[], premium:zero, payout:zero, net:zero,
})
for (const [outs,coverage] of [0,600,600,300,300,0,0].entries()) {
  const result = chooseInsurance({...q,outs})
  assert.equal(result.coverage, coverage)
  assert.equal(result.action, coverage ? 'buy' : 'skip')
  assert.equal(result.premium, coverage===600 ? 29 : coverage===300 ? 13 : 0)
}
for (const [patch,expected] of [
  [{expired:true}, 'expired'],
  [{outs:null}, 'missing_terms'],
  [{base:null}, 'missing_terms'],
  [{offers:[]}, 'missing_terms'],
  [{offers:[{coverage:300}]}, 'missing_terms'],
  [{available:12}, 'insufficient_funds'],
  [{offers:[{coverage:299,premium:1}]}, 'no_exact_offer'],
  [{base:599,offers:[{coverage:300,premium:13}]}, 'no_exact_offer'],
  [{outs:0}, 'zero_outs'],
  [{outs:5}, 'five_plus'],
]) {
  const item = {...q,...patch}
  const r = replay([item])
  assert.deepEqual(r.net,zero)
  assert.equal(r.decisions[0].reason,expected)
  assert.equal(r.decisions[0].action,'skip')
  assert.throws(() => replay([item],[payment(0)]), /without purchase/)
}
assert.equal(chooseInsurance({...q,available:13}).action,'buy')
assert.equal(chooseInsurance({...q,offers:[{coverage:300,premium:0}]}).action,'buy')
assert.throws(() => chooseInsurance({...q,board:['Ac','Ah']}), /fields/)
assert.throws(() => chooseInsurance({...q,payout:0}), /fields/)

// The short stack can insure only the 600 main pot, regardless of its hand result.
const pending = replay([q])
assert.equal(pending.complete,false)
assert.deepEqual(pending.pending,[q.id])
assert.deepEqual(pending.net,zero.with(3,null))
assert.deepEqual(pending.payout,zero.with(3,null))
assert.deepEqual(pending.premium,zero.with(3,13))
const r = replay([q],[payment(0)])
assert.equal(r.complete,true)
assert.deepEqual(r.net,zero.with(3,-13))
assert.deepEqual(replay([q],[payment(275)]).net,zero.with(3,262))
const alternative = replay([q],[payment(0)],{pots:context.pots.map(pot => ({
  ...pot,winners:[8],awards:zero.with(8,pot.gross-pot.fee),
}))})
assert.deepEqual(alternative,r)
assert.deepEqual(replay([q,{...q,offers:q.offers.toReversed()}],[payment(0),payment(0)]),r)

// A combined quote charges once. Separate streets or players may insure the
// same pot. Partial receipts remain inspectable even with an unknown total.
const combined = {...q,id:'90071992547409920002',seat:1,base:900,pots:[1,0],outs:2,
  offers:[{coverage:900,premium:21}]}
const turn = {...q,id:'turn',street:2,outs:1}
const sequence = [q,combined,{...combined,pots:[0,1]},turn]
const paid = [payment(145),payment(400,combined.id)]
const partial = replay(sequence,paid)
assert.deepEqual(partial.pending,['turn'])
assert.equal(partial.decisions[0].payout,145)
assert.equal(partial.decisions.length,3)
assert.deepEqual(partial.net,zero.with(3,null).with(1,379))
const settled = replay(sequence,[...paid,payment(0,'turn')])
assert.equal(settled.complete,true)
assert.deepEqual(settled.premium,zero.with(3,42).with(1,21))
assert.deepEqual(settled.payout,zero.with(3,145).with(1,400))
assert.deepEqual(settled.net,zero.with(3,103).with(1,379))
assert.deepEqual(combined.pots,[1,0]) // caller's data must stay intact

// Distinct pots on the same street can be insured separately.
const side = {...q,id:'side',seat:1,base:300,pots:[1],offers:[{coverage:150,premium:4}]}
assert.deepEqual(replay([{...q,seat:1},side],[payment(0),payment(50,'side')]).net,zero.with(1,33))
assert.throws(() => replay([combined,side]), /overlapping/)
assert.throws(() => replay([q,{...q,id:'again'}]), /overlapping/)
assert.throws(() => replay([q,{...q,outs:4}]), /conflicting duplicate quote/)
assert.throws(() => replay([q],[payment(0),payment(10)]), /conflicting duplicate settlement/)
assert.throws(() => replay([q],[payment(0,'missing')]), /without purchase/)
for (const amount of [-1,1.5,'0',null,301]) {
  assert.throws(() => replay([q],[payment(amount)]), /invalid payout/)
}
assert.throws(() => replay([q],[],{street:2}), /window/)
assert.throws(() => replay([turn],[],{street:3}), /window/)
assert.throws(() => replay([q],[],{live:[3]}), /window/)
assert.throws(() => replay([q],[],{live:[1,8]}), /window/)
assert.throws(() => replay([q],[],{pots:[{gross:600,eligible:[3]}]}), /uncontested/)
assert.throws(() => replay([{...q,base:601}]), /exceeds/)
assert.throws(() => replay([{...q,pots:[1]}]), /ineligible/)
assert.throws(() => replay([{...q,pots:[2]}]), /ineligible/)
for (const patch of [
  {id:''},{id:1},{seat:9},{seat:-1},{street:0},{street:3},{expired:'no'},
  {pots:[0,0]},{pots:[]},{outs:-1},{outs:3.5},{outs:'4'},{base:-1},{available:-1},
  {offers:[{coverage:0,premium:0}]},{offers:[{coverage:601,premium:9}]},
  {offers:[{coverage:300,premium:-1}]},{offers:[...q.offers,{coverage:300,premium:12}]},
  {offers:[{coverage:300,premium:Number.MAX_SAFE_INTEGER+1}]},
]) assert.throws(() => replay([{...q,...patch}]), /insurance:/)
assert.throws(() => replay([q,{...turn,offers:[{coverage:600,premium:Number.MAX_SAFE_INTEGER}]}]), /overflow/)
console.log('WPK9 insurance OK — outs 0–6, eligibility, retries, mixed pots, two streets and pending receipts')
