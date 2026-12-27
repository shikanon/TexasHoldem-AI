// Real Trainer Room and C++ settlement. No browser, network, or live room.
import assert from 'node:assert/strict'
import { createTable } from '../vision/room/index.mjs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const trainerDir=process.argv[2]??process.env.TRAINER_DIR??join(homedir(),'Documents/TexasHoldem-Trainer')
const at=(n,fn)=>Array.from({length:n},(_,i)=>fn(i))
const folds=(lo,hi)=>at(hi-lo+1,i=>[lo+i,'f'])
const sum=a=>a.reduce((s,n)=>s+n,0)
const play=(r,type,to)=>{
  const {code,turn}=r.view()
  return {op:'play',code,turn,move:{type,...(to===undefined?{}:{to})}}
}

async function withTable(options,callback) {
  const t=await createTable({trainerDir,...options})
  try {return await callback(t)}
  finally {
    t.close()
    assert.throws(()=>t.view(),/closed/)
    await assert.rejects(t.start(),/closed/)
  }
}
async function autopilot(t) {
  for (let i=t.truth().actions.length;!t.receipt();i++) {
    assert.ok(i<300)
    const s=t.truth(),v=t.view()
    assert.equal(s.actions.length,i)
    assert.equal(s.pot,v.pot)
    assert.equal(s.actor,v.players[v.actor].seat)
    assert.equal(s.call,v.legal?.call??null)
    assert.equal(s.canRaise,v.legal?.raise??null)
    assert.equal(s.board,v.board.join(''))
    assert.equal(s.hole,v.players[v.me].hole.join(''))
    assert.equal(s.stacks.length,9)
    assert.equal(sum(s.stacks)+s.pot,sum(s.opening))
    for (const p of v.players) {
      assert.equal(p.stack,s.stacks[p.seat])
      assert.equal(p.bet,s.bets[p.seat])
      assert.equal(p.folded,s.folded[p.seat])
      if (p.id!==v.me) assert.equal(p.hole,undefined)
    }
    if (s.actor===s.hero) await t.play(play(t,'call'))
    else await t.bot()
    assert.equal(t.view().turn,s.turn+1)
  }
  const r=t.receipt(),v=t.view(),s=t.truth()
  assert.deepEqual(r.actions,s.actions)
  assert.equal(s.actor,-1)
  assert.equal(r.pot,sum(r.paid))
  assert.equal(r.pot,sum(r.won)+r.fee)
  assert.equal(sum(r.net)+r.fee,0)
  assert.equal(r.hero_net,r.net[s.hero])
  assert.deepEqual(r.next_stack,s.stacks)
  assert.deepEqual(r.next_stack,r.opening.map((n,i)=>n+r.net[i]))
  assert.equal(v.net,r.next_stack[s.hero]-v.players[0].bought)
  for (const p of v.players) assert.equal(p.stack,r.next_stack[p.seat])
  await assert.rejects(t.bot(),/pending/)
  return r
}

const sample={holes:{0:'AsAh'},script:[[2,'r18'],...folds(3,8)]}
await withTable({fixtures:[sample],mode:'every_hand'},async t=>{
  assert.equal(t.receipt(),null)
  assert.throws(()=>t.truth(),/current hand/)
  const start=await t.start()
  assert.equal(start.pot,36)
  assert.equal(start.players[0].seat,0)
  assert.equal(start.actor,2)
  assert.ok(!('reserve' in start))
  assert.ok(start.players.every(p=>!('key' in p)))
  start.players[0].hole.length=0
  assert.equal(t.truth().hole,'AsAh')
  await assert.rejects(t.start(),/active/)
  await assert.rejects(t.play(play(t,'fold')),/source/)
  for (let i=0;i<7;i++) await t.bot()
  const v=t.view()
  assert.deepEqual(v.legal,{call:15,min:30,max:597,raise:true})
  assert.equal(v.pot,54)
  const cmd=play(t,'raise',87)
  await assert.rejects(t.play({...cmd,turn:v.turn-1}),/stale/)
  await assert.rejects(t.play({...cmd,code:'different'}),/invalid/)
  await assert.rejects(t.play({...cmd,extra:true}),/invalid/)
  await assert.rejects(t.play(play(t,'nonsense')),/invalid/)
  for (const n of [29,598,30.5,'87',NaN,null]) await assert.rejects(t.play(play(t,'raise',n)),/raise/)
  assert.equal(t.view().turn,v.turn)
  await assert.rejects(t.bot(),/source/)
  const a=await Promise.allSettled([t.play(cmd),t.play(cmd)])
  assert.deepEqual(a.map(x=>x.status),['fulfilled','rejected'])
  assert.equal(t.truth().stacks[0],510)
  assert.equal(t.truth().pot,138)
  assert.equal(t.truth().actor,1)
  assert.deepEqual(t.truth().actions.at(-1),[0,'r87'])
  await assert.rejects(t.play(cmd))
})

for (const ante of [3,6]) for (const mode of ['native','flop_only','every_hand','fixed100']) {
  await withTable({mode,ante,fixtures:[{script:folds(2,8)}]},async t=>{
    await t.start()
    assert.equal(t.truth().pot,9*ante+9)
    for (let i=0;i<7;i++) await t.bot()
    await t.play(play(t,'fold'))
    const r=t.receipt()
    assert.equal(r.pot,ante*9+6)
    assert.equal(r.fee,mode==='every_hand'&&ante===6?1:0)
    assert.equal(r.ui_only,mode==='native')
    if (mode!=='native') assert.equal(r.returned[1],3)
    assert.equal(r.live.length,1)
    assert.equal(t.truth().board,'')
    assert.equal(t.view().players.filter(p=>p.hole).length,1)
    const snap=t.receipt()
    snap.next_stack.fill(9)
    assert.deepEqual(t.receipt(),r)
    await t.start()
    assert.equal(t.truth().hand,2)
    assert.equal(t.truth().button,0)
    assert.deepEqual(t.truth().opening,r.next_stack)
    assert.equal(t.receipt(),null)
  })
}

// An all-in before the flop runs out the board. Both percentage modes
// charge only once and never more than three big blinds across the hand.
for (const mode of ['flop_only','every_hand']) await withTable({
  hero:1,mode,fixtures:[{script:[[2,'r597'],...folds(3,8),[0,'f']]}]
},async t=>{
  await t.start()
  const r=await autopilot(t)
  assert.equal(r.saw_flop,true)
  assert.equal(r.street,0)
  assert.equal(r.pot,1224)
  assert.equal(r.fee,18)
  assert.equal(sum(r.won),1206)
})

// All-in with varying main pot and a matched side pot. The fixed charge
// applies once across the whole hand. A board royal flush tests odd chips.
const allin={board:'TsJsQsKsAs',script:[[2,'r24'],...folds(3,7),[8,'c'],[0,'f']]}
const short=(delta)=>at(9,i=>i===1?delta+3:i===2||i===8?27:600)
for (const delta of [21,22,23]) await withTable({
  hero:1,mode:'fixed100',initialStacks:short(delta),fixtures:[allin]
},async t=>{
  await t.start()
  const r=await autopilot(t)
  assert.equal(r.pot,78+delta)
  assert.equal(r.fee,delta===21?0:100)
  assert.equal(r.pots.length,2)
  assert.equal(sum(r.pots.map(p=>p.fee)),r.fee)
  assert.equal(t.truth().board,allin.board)
  assert.equal(r.street,0)
  assert.equal(r.saw_flop,true)
  if (r.pot===100) {
    assert.equal(sum(r.won),0)
    assert.equal(t.view().summary,'无派彩')
  }
  await t.start()
  const s=t.truth()
  assert.deepEqual(s.opening,r.next_stack.map((v,i)=>v+s.topups[i]))
  if (r.pot===100) {
    assert.equal(s.topups[1],600)
    assert.equal(s.topups[2],600)
    assert.equal(s.topups[8],600)
  }
})

// Insurance is a separate wallet recorded only from explicit test receipts.
const quotes=[{id:'flop1',seat:1,street:1,pots:[0],outs:3,base:60,offers:[{coverage:30,premium:7}]}]
for (const paid of [false,true]) await withTable({
  hero:1,mode:'flop_only',initialStacks:short(22),fixtures:[{...allin,insurance:{quotes,
    settlements:paid?[{id:'flop1',payout:20}]:[]}}]
},async t=>{
  await t.start()
  const r=await autopilot(t)
  assert.equal(r.insurance.decisions[0].reason,'half')
  assert.equal(r.hero_total,paid?r.hero_net+13:null)
  if (paid) {
    await t.start()
    assert.equal(t.truth().opening[1],r.next_stack[1])
  } else await assert.rejects(t.start(),/insurance pending/)
})

await withTable({hero:2},async t=>{
  await t.start()
  await t.timeout()
  assert.ok(t.view().players[0].away)
  assert.deepEqual(t.truth().actions,[[2,'f']])
  assert.equal(t.truth().turn,2)
})

// Four live players. A short jam does not reopen raising for someone
// who already raised to 18, but the next street must reset that right.
const shortJam={initialStacks:Array(9).fill(600).with(4,26),mode:'every_hand',fixtures:[{
  script:[[2,'r18'],[3,'c'],[4,'r23'],[5,'c'],...folds(6,8),[0,'f'],[1,'f'],[2,'c'],[3,'c']]
}]}
await withTable({...shortJam,hero:2},async t=>{
  await t.start()
  await t.play(play(t,'raise',18))
  for (let i=0;i<8;i++) await t.bot()
  const s=t.truth()
  assert.equal(s.actor,2)
  assert.equal(s.stacks[4],0)
  assert.equal(s.folded.filter(f=>!f).length,4)
  assert.equal(s.call,5)
  assert.equal(s.canRaise,false)
  await assert.rejects(t.play(play(t,'raise',40)),/raise/)
  await t.play(play(t,'call'))
  await t.bot()
  assert.equal(t.truth().street,1)
  assert.equal(t.truth().call,0)
  assert.equal(t.truth().canRaise,true)
  const r=await autopilot(t)
  assert.equal(r.events[9].can_raise,false)
})
await withTable({...shortJam,hero:4},async t=>{
  await t.start()
  await t.bot()
  await t.bot()
  assert.deepEqual(t.truth().raiseTo,[23,23])
  await assert.rejects(t.play(play(t,'raise',22)),/raise/)
  await t.play(play(t,'raise',23))
  assert.equal(t.truth().stacks[4],0)
  await autopilot(t)
})
await withTable({initialStacks:Array(9).fill(600).with(1,8)},async t=>{
  await assert.rejects(t.start(),/insufficient/)
  assert.equal(t.view().hands,0)
})
await withTable({fixtures:[{holes:{0:'AsAc'},board:'As2c3c4c5c'}]},async t=>{
  await assert.rejects(t.start(),/duplicate/)
  assert.equal(t.view().hands,0)
})

const views=[]
for (const board of ['AsQsTs9c8s','2s2h5c8d9d']) await withTable({
  fixtures:[{board,holes:{0:'KhKd',1:board[0]==='A'?'3d3c':'4d4s'}}]},async t=>{
  await t.start()
  const {deadline,serverTime,ends,code,...visible}=t.view()
  assert.match(code,/^[1-9]\d{5}$/)
  views.push({visible,truth:t.truth()})
})
assert.deepEqual(views[0],views[1])

// Nine physical rotations, every population, both antes, all three fee modes.
const cases=['native','mix','reg','nit','station','maniac','fit_or_fold','mix','mix']
const histories=[]
for (const hero of [...cases.keys(),8]) {
  const mode=['flop_only','every_hand','fixed100'][hero%3]
  await withTable({hero,lineup:cases[hero],mode,ante:hero%2?6:3,seed:212},async t=>{
    const results=[]
    for (let n=0;n<3;n++) {
      await t.start()
      assert.equal(t.truth().hero,hero)
      assert.equal(t.view().players[t.view().me].seat,hero)
      const r=await autopilot(t)
      results.push(r)
    }
    if (hero===8) histories.push(results)
  })
}
assert.deepEqual(histories[0],histories[1])
console.log('Vision room OK — real Room, 9 rotations, 6 fee panels, 5 profiles, native, r87, hidden cards, stale turns, timeouts, 99/100/101, side pots, insurance, carry')
