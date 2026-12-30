// Exercise the actual Trainer, C++ settlement and archive reader. Synthetic
// blocks live only in memory. Optionally pass the Trainer directory as argv[2].
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {resolve} from 'node:path'
import {syncBuiltinESMExports} from 'node:module'
import {normalize,root,sha} from '../tools/wpk9/config.mjs'
import {play,roster,runtime} from '../tools/wpk9/play.mjs'
import {blockPath} from '../tools/wpk9/run.mjs'
import {verifyLedger} from '../tools/wpk9/ledger.mjs'

const trainer=resolve(process.argv[2]??resolve(root,'../TexasHoldem-Trainer'))
const config=normalize({
  history:'ledger',seed:99,hands:12,blocks:1,rotations:2,lineups:['R'],
  room_ids:[0,1,2,3,4,5],depths:{R:[20,2,3,4,5,6,7,8,9]}
})
const rt=await runtime(config,trainer)
async function generate(c) {
  const plan={version:'wpk9-1.0',config:c}
  const data={index:0,plan:sha(plan),panels:[]}
  let hands=0
  for(const room of c.room_ids) {
    const panel={room,label:'R',roster:roster(c,'R',0),results:{}}
    for(const id of Object.keys(c.arms)) {
      const rows=panel.results[id]=[]
      for(let rot=0;rot<c.rotations;rot++) {
        const row=await play(rt,c,trainer,0,room,'R',rot,id)
        rows.push(row)
        hands+=row.history.length
      }
    }
    data.panels.push(panel)
  }
  return {plan,data,hands}
}

// Every corruption gets a fresh valid block digest. An integrity check based
// solely on matching the stored digest would accept all of them.
async function replay(fixture,mutate=()=>{}) {
  const {plan,data}=structuredClone(fixture)
  mutate(data.panels[0].results.current[0],plan,data)
  data.plan=sha(plan)
  const encoded=JSON.stringify({hash:sha(data),data})
  const dir='wpk9-memory'
  const original=fs.readFileSync
  try {
    fs.readFileSync=(file,...args)=>file===blockPath(dir,0)?encoded:original(file,...args)
    syncBuiltinESMExports()
    return await verifyLedger(dir,plan)
  } finally {
    fs.readFileSync=original
    syncBuiltinESMExports()
  }
}

try {
  const carry=await generate(config)
  const reset=await generate({...config,balance:'reset'})
  const stop=await generate({...config,balance:'no_rebuy'})
  for(const fixture of [carry,reset,stop])assert.equal(await replay(fixture),fixture.hands)
  assert.equal(await replay(carry,(_,plan)=>plan.version='wpk9-1.1'),carry.hands)
  await assert.rejects(replay(carry,(_,plan)=>plan.version='wpk9-999'),/unknown ledger version/)
  assert(stop.hands<carry.hands)
  const rows=carry.data.panels[0].results.current
  assert.equal(rows[0].ledger[0].request.stack[2],120)
  assert.equal(rows[1].ledger[0].request.stack[3],120)
  assert(rows[0].topups>0)
  await assert.rejects(replay(carry,r=>r.ledger[0].request.stack[0]++),/starting balance mismatch/)
  await assert.rejects(replay(carry,r=>{
    r.ledger[1].adjustments[1]++
    r.ledger[1].request.stack[1]++
  }),/top-up mismatch/)
  await assert.rejects(replay(carry,r=>r.topups++),/session totals/)
  await assert.rejects(replay(reset,r=>r.ledger[1].request.stack[0]++),/starting balance mismatch/)
  await assert.rejects(replay(carry,(_,plan)=>plan.config.balance='no_rebuy'),/past a required rebuy/)
  // Counterexample where the next hand was affordable but omitted.
  const short=await generate({...config,balance:'no_rebuy',hands:1,room_ids:[0],depths:{},rotations:1})
  await assert.rejects(replay(short,(_,plan)=>plan.config.hands++),/early termination/)
  await assert.rejects(replay(carry,r=>r.ledger[0].request.button=7),/room or button/)
  await assert.rejects(replay(carry,r=>r.ledger[0].request.mode='fixed100'),/room or button/)
  await assert.rejects(replay(carry,(_,plan)=>plan.config.seed++),/cards do not match seed|deal hash mismatch/)
  await assert.rejects(replay(carry,(_,plan,data)=>{
    for(const p of data.panels)for(const rows of Object.values(p.results))for(const row of rows)row.cards='0'.repeat(64)
  }),/seeded deal hash mismatch/)
  await assert.rejects(replay(carry,r=>{
    const shown=r.ledger.find(e=>e.request.show.some(Boolean)).request.show
    const seat=shown.findIndex(Boolean), cards=shown[seat]
    shown[seat]=cards.slice(2)+cards.slice(0,2)
  }),/showdown cards/)
  await assert.rejects(replay(carry,r=>{
    const q=r.ledger.find(e=>e.request.board.length>=6).request
    q.board=q.board.slice(2,4)+q.board.slice(0,2)+q.board.slice(4)
  }),/public cards/)
  await assert.rejects(replay(carry,r=>r.actions='0'.repeat(64)),/action hash/)
  await assert.rejects(replay(carry,r=>r.ledger[0].request.actions[0][0]=7),/engine rejected/)
  await assert.rejects(replay(carry,r=>r.ledger[0].turns[0].live++),/hero action/)
  await assert.rejects(replay(carry,r=>r.ledger[0].fee++),/fee or net/)
  await assert.rejects(replay(carry,r=>{
    r.ledger[0].net[0]++
    r.ledger[0].net[1]--
  }),/fee or net/)
  await assert.rejects(replay(carry,r=>r.history[0][2]++),/history mismatch/)
  await assert.rejects(replay(carry,r=>r.search.limited++),/search counters/)
  await assert.rejects(replay(carry,(_,plan)=>plan.config.history='summary'),/requires history=ledger/)
  console.log('PASS full ledgers, six rooms, rotated mixed stacks, carry/reset/no_rebuy, rehashed corruptions',
    {carry:carry.hands,reset:reset.hands,no_rebuy:stop.hands})
} finally {rt.close()}
