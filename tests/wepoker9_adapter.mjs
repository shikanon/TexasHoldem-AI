// Native friends-table deal and independent TS gross payout, projected to
// the JSONL worker for decision and net settlement. No writes to Trainer.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openTrainerHand } from '../tools/wepoker9_trainer.mjs'
import { observations } from '../tools/wepoker9_stats.mjs'
import { Worker } from '../tools/wepoker9_worker.mjs'

if (!process.argv[2]) throw Error('usage: node tests/wepoker9_adapter.mjs TRAINER_DIR')
const trainer = pathToFileURL(resolve(process.argv[2]) + '/')
const { begin, showdown } = await import(new URL('server/friends/hand.ts',trainer))
const { act, legal, boardSize } = await import(new URL('src/play/engine.ts',trainer))
const { defaults } = await import(new URL('src/friends/model.ts',trainer))
const search = {budget_ms:5,iterations:2,seed:71}
const worker = new Worker()
const full = () => Array(9).fill(600)
const sum = xs => xs.reduce((a,b)=>a+b,0)
const folds = Array(6).fill('f')
const common = ['profile','bb','sb','button','stack','mode','rounding','allocation','actions','op','board']
const only = (q,fields) => assert.deepEqual(Object.keys(q).sort(),[...common,...fields].sort())
let tested = 0, decisions = 0

function deal({sb=3, ante=3, mode='fixed100', stack=full()}={}) {
  const cfg = {...defaults,mode:'holdem',blind:6,capacity:9,ante}
  const fees = {mode,rounding:'floor',allocation:'proportional'}
  const members = Array.from({length:9}, (_,seat)=>({seat,id:25+3*seat,key:'never-send'}))
  const at = i => (sb+i)%9
  const lineup = members.map((_,i) => ({id:members[at(i)].id,stack:stack[at(i)]}))
  let {game, reserve} = begin(cfg,lineup,tested+1,6)
  // Fixed synthetic cards. BB wins against BTN at the defined board.
  const hands = ['3s3h','AsAh','QsQh','4s4h','8s8h','6s6h','TsTh','9c9h','KdKh']
  game.seats.forEach((s,i) => { s.hole = hands[i].match(/../g) })
  game.board = '2c5d7h9sJc'.match(/../g)
  game.cfg.hole = ['never-send']
  const args = {game,cfg,members,fees,act,legal}
  const hand = openTrainerHand(args)
  const played = []
  function request() {
    const q = hand.decide(search)
    only(q,['seat','hole','budget_ms','seed','iterations'])
    assert.equal(q.seat,at(game.actor))
    assert.equal(q.hole,game.seats[game.actor].hole.join(''))
    assert.equal(q.board,game.board.slice(0,boardSize[game.street]).join(''))
    assert.equal(q.button,at(8))
    assert.deepEqual(q.stack,stack)
    assert.deepEqual(q.actions,played)
    assert.deepEqual(hand.legal(),legal(game))
    assert.equal(JSON.stringify(q).includes('never-send'),false)
    return q
  }
  function advance(a,q,reply) {
    const actor = at(game.actor)
    if (q) hand.apply(q,reply)
    else hand.play(a)
    game = act(game,a.startsWith('r') ? {type:'raise',to:Number(a.slice(1))} :
      {type:a==='f'?'fold':'call'})
    played.push([actor,a])
    assert.equal(hand.closed,game.actor===-1)
  }
  async function decide() {
    const q = request()
    const reply = await worker.decide(q,hand.legal())
    assert.equal(reply.actor,q.seat,reply.fallback)
    assert.equal(reply.call,legal(game).call)
    assert.equal(reply.pot,game.pot)
    advance(reply.action,q,reply)
    assert.throws(()=>hand.apply(q,reply),/stale/)
    decisions++
  }
  async function finish() {
    assert.ok(hand.closed)
    assert.throws(()=>hand.decide(search))
    assert.throws(()=>hand.play('x'))
    const q = hand.settle()
    only(q,['show'])
    assert.deepEqual(q.actions,played)
    assert.equal(q.show.length,9)
    assert.equal(q.board,game.board.slice(0,game.reveals ? 5 : boardSize[game.street]).join(''))
    game.seats.forEach((s,i) => {
      assert.equal(q.show[at(i)],game.reveals && !s.folded ? s.hole.join('') : null)
    })
    const receipt = await worker.request(q)
    const next = hand.balances(receipt)
    const gross = structuredClone(game)
    showdown(gross,cfg,reserve)
    assert.equal(sum(gross.seats.map(s=>s.won)),receipt.pot)
    gross.seats.forEach((s,i) => {
      const j = at(i)
      assert.equal(receipt.paid[j],s.paid)
      assert.equal(next[j],stack[j]+receipt.net[j])
      assert.ok(s.won>=receipt.won[j])
      if (receipt.fee===0) assert.equal(next[j],s.stack)
    })
    assert.equal(sum(next)+receipt.fee,sum(stack))
    assert.throws(()=>hand.balances({...receipt,fee:receipt.fee+1}))
    assert.throws(()=>hand.balances({...receipt,actions:receipt.actions.slice(1)}))
    // The same C++ chronology must be usable by the opportunity counters.
    assert.ok(observations({...receipt,bb:q.bb,button:q.button}).length > 0)
    tested++
    return receipt
  }
  return {args,hand,request,advance,decide,finish,at}
}

try {
  const {args,hand,request} = deal()
  for (const patch of [{mode:'omaha'},{ante:1},{twice:true},{straddle:true},{capacity:8}]) {
    assert.throws(()=>openTrainerHand({...args,cfg:{...args.cfg,...patch}}))
  }
  assert.throws(()=>openTrainerHand({...args,fees:{mode:'fixed100'}}))
  assert.throws(()=>openTrainerHand({...args,game:act(args.game,{type:'fold'})}))
  assert.throws(()=>hand.settle())
  const first = request()
  const hidden = structuredClone(args.game)
  hidden.board.fill('??')
  hidden.seats.forEach((s,i)=>{if (i!==hidden.actor) s.hole.fill('??')})
  assert.deepEqual(openTrainerHand({...args,game:hidden}).decide(search),first)
  const second = request()
  assert.throws(()=>hand.apply(first,{action:'c'}),/stale/)
  for (const reply of [{action:'x'},{action:'r7'},{action:'r600'},
    {action:'c',pot:0},{action:'f',call:0},{action:'f',actor:42},{action:'f',raise_to:[10,18]}]) {
    assert.throws(()=>hand.apply(second,reply))
  }
  hand.apply(second,{action:'f',fallback:'timeout'})
  assert.throws(()=>hand.apply(second,{action:'f'}),/stale/)

  for (const [size,net] of [[22,98],[23,0],[24,2]]) {
    const h = deal({sb:size%9})
    for (const a of [...folds,'r12','f','c','x','x','x','x','x','r'+size,'c']) {
      h.request()
      h.advance(a)
    }
    const receipt = await h.finish()
    assert.equal(receipt.pot,54+2*size)
    assert.equal(receipt.won[h.at(1)],net)
  }
  // No hidden card or unrevealed board is sent when everyone folds.
  for (const mode of ['every_hand','flop_only']) {
    const h = deal({sb:7,ante:6,mode})
    for (const a of [...folds,'r18','f','f']) h.advance(a)
    const receipt = await h.finish()
    assert.equal(receipt.fee,mode==='every_hand'?2:0)
    assert.equal(receipt.returned[h.at(8)],12)
    assert.equal(receipt.saw_flop,false)
  }
  const stack = full()
  stack[0] = 21
  const runout = deal({sb:8,stack,mode:'flop_only'})
  for (const a of [...folds,'r100','f','c']) runout.advance(a)
  const final = await runout.finish()
  assert.equal(final.street,0)
  assert.equal(final.saw_flop,true)
  assert.equal(final.returned[runout.at(8)],82)
  assert.equal(final.fee,1)
  // Carry the actual net balances into a rotated hand. Request a real
  // action from the C++ search, then close with legal calls/checks.
  const ai = deal({sb:0,stack:final.next_stack,mode:'flop_only'})
  await ai.decide()
  while (!ai.hand.closed) ai.advance(ai.hand.legal().call ? 'c':'x')
  await ai.finish()

  // One real river action near the fee discontinuity.
  const river = deal({sb:5})
  for (const a of [...folds,'r12','f','c','x','x','x','x','x','r23']) river.advance(a)
  await river.decide()
  if (!river.hand.closed) river.advance('c')
  await river.finish()
  console.log('WPK9 adapter OK — '+tested+' native hands, '+decisions+' C++ decisions, refunds and net carry')
} finally {
  worker.close()
}
