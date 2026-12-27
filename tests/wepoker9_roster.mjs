// Synthetic, opaque IDs only. Run with Node 24.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bindHand, bindTrainerHand } from '../tools/wepoker9_roster.mjs'

const plan = JSON.parse(readFileSync(new URL('../versions/9max-wepoker/plan-v3.json', import.meta.url)))
assert.deepEqual(plan.opponents.binding, ['user_id','seat'])
assert.deepEqual(plan.opponents.seat_range, [0,8])
const players = Array.from({length:9}, (_,seat) => ({user_id:'p'+seat, seat}))
players[0].user_id = '90071992547409920001'
players[1].user_id = '90071992547409920002'
players[2].user_id = '0007'
const ctx = {session_id:'test', hand_id:'1'}
const first = bindHand({...ctx, players:players.slice().reverse()})
const event = {...ctx, ...players[0]}
assert.deepEqual(first.match(event), players[0])
assert.equal(first.match({...event, user_id:players[1].user_id}), null)
assert.equal(first.match({...event, session_id:'another'}), null)
assert.equal(first.match({...event, hand_id:'2'}), null)
assert.equal(first.match({...event, seat:1}), null)
assert.equal(first.match({...ctx, seat:2, user_id:'7'}), null)
assert.equal(first.bySeat[2].user_id, '0007')
assert.throws(() => {first.bySeat[0].seat = 4}, TypeError)

for (const bad of [{seat:1},{seat:-1},{seat:9},{seat:0.5},{seat:'0'},
                   {user_id:players[1].user_id},{user_id:0},{user_id:''},{user_id:undefined}]) {
  assert.throws(() => bindHand({...ctx, players:[{...players[0], ...bad},...players.slice(1)]}))
}
assert.throws(() => bindHand({...ctx,players:players.slice(1)}))
const historical = new Map([[players[0].user_id, 42]])
players[4].user_id = players[0].user_id
players[0].user_id = 'replacement'
players[6].user_id = players[7].user_id = null
const next = bindHand({...ctx,hand_id:'2',players})
assert.deepEqual(first.match(event), {user_id:'90071992547409920001',seat:0})
assert.equal(next.match(event), null)
assert.equal(next.match({...event,hand_id:'2'}), null)
assert.equal(historical.get(next.match({...event,hand_id:'2',seat:4}).user_id), 42)
assert.equal(historical.has(next.bySeat[0].user_id), false)
assert.equal(next.match({...ctx, hand_id:'2', seat:6, user_id:null}), null)

// Room member ID, physical seat and array index deliberately differ.
const members = players.map(({seat}) => ({id:seat*3,seat}))
members.push({id:1,seat:-1})
const userIds = new Map(players.filter(p=>p.user_id!==null).map(p=>[p.seat*3,p.user_id]))
const order = members.slice(0,9).map(m=>m.id)
for (let sb = 0; sb < 9; sb++) {
  const dealOrder = order.slice(sb).concat(order.slice(0,sb))
  const hand = bindTrainerHand({...ctx,hand_id:String(3+sb),members,userIds,dealOrder})
  hand.byActor.forEach((row,i) => assert.deepEqual(row,players[(i+sb)%9]))
}
const other = bindTrainerHand({...ctx,session_id:'other',members,dealOrder:order,userIds:new Map()})
assert.ok(other.byActor.every(p=>p.user_id===null))
assert.throws(() => bindTrainerHand({...ctx,members,dealOrder:[1,...order.slice(1)],userIds}))
assert.throws(() => bindTrainerHand({...ctx,members,dealOrder:[3,0,...order.slice(2)],userIds}))
console.log('WPK9 roster OK — seat swaps, replacements, unknown IDs, replay scope and 9 rotations')
