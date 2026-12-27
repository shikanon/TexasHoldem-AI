// Isolated safety checks using real replay states and synthetic pixel-reader
// outputs. No input driver, Trainer process, browser or desktop permission.
import assert from 'node:assert/strict'
import {Tracker,Replay} from '../vision/tracker.mjs'
import {guard,verifyAck} from '../vision/guard.mjs'

const replay=new Replay(), hero=0
const cards=['','2h3dTc','2h3dTcKs','2h3dTcKs9c']
const start=Array(9).fill(600)
const prefix=[[2,'r18'],...[3,4,5,6,7,8].map(i=>[i,'f'])]
const lim={phase:'choice',ageMs:150,elapsedMs:390}
const observations=async (actions,stack=start,ack='')=>{
  const s=await replay.inspect({profile:'wpk9-each-1sb',button:8,sb:3,bb:6,stack,actions})
  const own=s.actor===hero
  return {frame:{button:8,hole:'AsAh',board:cards[s.street],street:s.street,actor:s.actor,
    hand:1,pot:s.pot,ante:3,bb:6,stacks:[...s.stack],bets:s.bet.map((n,i)=>s.live.includes(i)?n:null),
    folded:s.bet.map((n,i)=>!s.live.includes(i)),call:own?s.call:null,canRaise:own?!!s.raise_to:null},
    labels:s.bet.map((n,i)=>s.live.includes(i)?'':'弃牌'),ack,
    controls:own?{seconds:30,allIn:s.stack[hero]===s.call,stage:'choice'}:{stage:'other'}}
}
const view=async (actions,stack=start)=>{
  const t=new Tracker({replay,hero,ante:3,mode:'flop_only',startStack:stack})
  try {
    const initial=await observations(actions,stack)
    const snap=await t.observe(initial.frame,{visibleActions:actions})
    const run=(action,opts={},seen=structuredClone(initial),patch={})=>guard(snap,
      {state_hash:snap.hash,action,...patch},initial,seen,{...lim,...opts})
    function editor(amount,focus) {
      const {min,max}=snap.legal
      const {frame,ack,labels}=structuredClone(initial)
      return {frame:{...frame,call:null,canRaise:null},labels,ack,
        controls:{stage:'edit',min,max,amount,allIn:amount===max,focus,seconds:29}}
    }
    return {initial,snap,run,editor}
  } finally {t.close()}
}
try {
  const {initial,snap,run,editor}=await view(prefix)
  assert.equal(snap.turn_seq,7)
  const fold=run('f'),call=run('c'),open=run('r87')
  assert.deepEqual(fold,{op:'click',role:'fold',x:296,y:779,hand:1,turn:8,amount:0,final:true})
  assert.deepEqual(call,{...fold,role:'call',x:540,amount:15})
  assert.deepEqual(open,{...fold,role:'openRaise',x:784,amount:87,final:false})
  const click=run('r87',{phase:'edit'},editor(30,false))
  assert.deepEqual(click,{...open,role:'focusAmount',x:1230,y:573,amount:0})
  assert.deepEqual(run('r87',{phase:'focus'},editor(30,true)),{...click,op:'fill',amount:87})
  const confirm=run('r87',{phase:'filled'},editor(87,true))
  assert.deepEqual(confirm,{...open,role:'confirmRaise',x:723,final:true})
  assert.equal(Object.isFrozen(confirm),true)
  for(const a of ['r29','r598','r597','r030','r-30','r1.5','x','check',''])
    assert.throws(()=>run(a))
  for(const opts of [{maxChips:86},{maxChips:-1},{maxChips:Infinity},{phase:'bogus'},
    {elapsedMs:9250},{elapsedMs:-1},{ageMs:150.01},{ageMs:NaN},{ageMs:-1},{allowAllIn:'yes'}])
    assert.throws(()=>run('r87',opts))
  assert.throws(()=>run('c',{maxChips:14}))
  assert.equal(run('f',{maxChips:0}).amount,0)
  assert.equal(run('r597',{allowAllIn:true,phase:'filled'},editor(597,true)).amount,597)
  for(const patch of [{state_hash:'0'.repeat(64)},{actor:8},{limited:true},{pot:99},{call:6},
    {raise_to:[31,597]}]) assert.throws(()=>run('r87',{},undefined,patch))
  for(const change of [
    s=>s.frame.hand++,s=>s.frame.actor++,s=>s.frame.button--,s=>s.frame.ante=6,
    s=>s.frame.hole='KdJc',s=>s.frame.pot++,s=>s.frame.stacks[4]--,s=>s.frame.bets[0]++,
    s=>s.frame.folded[3]=false,s=>s.frame.call=12,s=>s.frame.canRaise=false,
    s=>s.labels[0]='弃牌',s=>s.ack='翻前·训练席弃牌',s=>s.controls.seconds=2,
    s=>s.controls.seconds=31,s=>s.controls.allIn=true,s=>s.controls.stage='edit'
  ]) {
    const other=structuredClone(initial)
    change(other)
    assert.throws(()=>run('r87',{},other))
  }
  for(const [phase,amount,focus] of [['edit',87,false],['edit',30,true],['focus',30,false],
    ['focus',87,true],['filled',84,true],['filled',87,false],['filled',597,true]])
    assert.throws(()=>run('r87',{phase},editor(amount,focus)))
  for(const key of ['min','max','allIn']) {
    const state=editor(87,true)
    state.controls[key]=key==='allIn'?true:31
    assert.throws(()=>run('r87',{phase:'filled'},state))
  }

  const reply=await observations([...prefix,[0,'r87']],start,'翻前·训练席加注至87筹码')
  assert.ok(verifyAck(initial,reply,confirm))
  assert.throws(()=>verifyAck(initial,reply,open))
  assert.throws(()=>verifyAck(initial,reply,{...confirm,hand:2}))
  assert.throws(()=>verifyAck(initial,reply,{...confirm,x:722}))
  assert.throws(()=>verifyAck({...initial,ack:reply.ack},reply,confirm))
  const numbered={...initial,ack:reply.ack,ackSeq:1}
  assert.ok(verifyAck(numbered,{...reply,ackSeq:2},confirm))
  for (const ackSeq of [0,1,3,null,undefined])assert.throws(()=>verifyAck(numbered,{...reply,ackSeq},confirm))
  for(const change of [s=>s.ack='',s=>s.ack+='（全下）',s=>s.ack='翻前·训练席加注至84筹码',
    s=>s.ack='翻前·训练席下注87筹码',s=>s.ack='翻牌·训练席加注至87筹码',
    s=>s.frame.hand++,s=>s.frame.stacks[0]++,s=>s.frame.bets[0]++,s=>s.frame.pot--]){
    const other=structuredClone(reply)
    change(other)
    assert.throws(()=>verifyAck(initial,other,confirm))
  }
  const moved=await observations([...prefix,[0,'r84']],start,reply.ack)
  assert.throws(()=>verifyAck(initial,moved,confirm))
  assert.ok(verifyAck(initial,await observations([...prefix,[0,'c']],start,'翻前·训练席跟注15筹码'),call))
  assert.ok(verifyAck(initial,await observations([...prefix,[0,'f']],start,'翻前·训练席弃牌'),fold))
  const flop=[...prefix,[0,'c'],[1,'c']]
  const free=await view(flop)
  const check=free.run('x')
  assert.deepEqual(check,{...call,role:'check',amount:0,turn:10})
  for(const p of ['f','c']) assert.throws(()=>free.run(p))
  const afterCheck=await observations([...flop,[0,'x']],start,'翻牌·训练席过牌')
  assert.ok(verifyAck(free.initial,afterCheck,check))
  assert.throws(()=>verifyAck(free.initial,{...free.initial,ack:afterCheck.ack},check))
  const bet=free.run('r18',{phase:'filled'},free.editor(18,true))
  assert.ok(verifyAck(free.initial,await observations([...flop,[0,'r18']],start,'翻牌·训练席下注18筹码'),bet))

  const short=start.with(0,18)
  const shortView=await view(prefix,short)
  assert.throws(()=>shortView.run('c'))
  assert.ok(shortView.run('f'))
  const allIn=shortView.run('c',{allowAllIn:true})
  const remaining=await observations([...prefix,[0,'c']],short,'翻前·训练席跟注12筹码（全下）')
  assert.ok(verifyAck(shortView.initial,remaining,allIn))
  assert.throws(()=>verifyAck(shortView.initial,{...remaining,ack:'翻前·训练席跟注12筹码'},allIn))

  // An uncalled big blind is refunded when the last opponent folds.
  const folded=await view([2,3,4,5,6,7,8].map(i=>[i,'f']))
  const final=folded.run('f'), stacks=[...folded.initial.frame.stacks]
  stacks[1]+=36
  const end={closed:true,hand:1,pot:33,ack:'翻前·训练席弃牌',stacks}
  assert.ok(verifyAck(folded.initial,end,final))
  for(const patch of [{hand:2},{pot:30},{pot:37},{stacks:stacks.slice(1)},{stacks:stacks.with(0,595)},
    {stacks:stacks.with(1,200)},{ack:'翻前·训练席过牌'}])
    assert.throws(()=>verifyAck(folded.initial,{...end,...patch},final))
  console.log('vision guard: choice, edit, focus, fill, amount, expiry, all-in, receipts and refund passed')
} finally {replay.close()}
