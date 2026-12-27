// Offline protocol and transitions. All cards and screen observations synthetic.
// Requires: make -j1 build/wepoker9 build/wepoker9_replay
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync,appendFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {Tracker,Replay,digest,scopeOf} from '../vision/tracker.mjs'
import {Engine} from '../vision/engine.mjs'
import {Worker,defaultBinary} from '../tools/wepoker9_worker.mjs'
import {createHash} from 'node:crypto'

const fixtures=JSON.parse(readFileSync(new URL('../docs/texasholdem-vision/engine-fixtures.json',import.meta.url)))
const tmp=mkdtempSync(join(tmpdir(),'vision-contract-'))
const replay=new Replay()
const fromSeat=(hero,opts={})=>new Tracker({ante:3,hero,mode:'flop_only',replay,...opts})
const opts={continuation:'research',seed:29,iterations:169,budget_ms:900}
const base=fixtures.replay.aba_posts.input
const prefix=fixtures.replay.sb_turn.input.actions
const heroCards='AsAh'
const board=['','7d8sQh','7d8sQh9h','7d8sQh9hKd']
const obs=(state,hero,changes={})=>({
  hand:1,button:8,ante:3,bb:6,actor:state.actor,hole:heroCards,board:board[state.street],
  street:state.street,stacks:[...state.stack],pot:state.pot,
  folded:Array.from({length:9},(_,i)=>!state.live.includes(i)),
  bets:state.bet.map((x,i)=>state.live.includes(i)?x:null),
  call:state.actor===hero?state.call:null,canRaise:state.actor===hero?!!state.raise_to:null,...changes
})
const frame=async (actions,hero,changes={})=>obs(await replay.inspect({...base,actions}),hero,changes)
async function until(predicate) {
  for(let i=0;i<200&&!predicate();i++) await delay(5)
  assert.ok(predicate(),'background work did not finish')
}
function fixtureBinary(name,src){
  const p=join(tmp,name+'.mjs')
  writeFileSync(p,'#!'+process.execPath+'\n'+src,{mode:0o700})
  return p
}

async function protocols() {
  for(const entry of Object.values(fixtures.replay)) {
    if(entry.output.error) await assert.rejects(replay.inspect(entry.input))
    else assert.deepEqual(await replay.inspect(entry.input),entry.output)
  }
  const w=new Worker()
  try {
    for(const [kind,{input,output}] of Object.entries(fixtures.decision)) {
      if(output.error) {
        // Use raw binary test fixtures separately for fields stripped by Worker.
        if(kind!=='private_field') await assert.rejects(w.request(input))
        else assert.ok((await w.request(input)).action)
        continue
      }
      const r=await w.request(input)
      for(const k of ['pot','call','actor','raise_to']) assert.deepEqual(r[k],output[k])
    }
  } finally {w.close()}
}

async function rotations() {
  for(const button of Array.from({length:9},(_,i)=>i)) for(const ante of [3,6]) {
    const hero=(button+3)%9
    const t=fromSeat(hero,{ante,startStack:600})
    const o=obs(await replay.inspect({...base,button,profile:ante===3?'wpk9-each-1sb':'wpk9-each-1bb'}),
      hero,{button,ante,foreign_hole:'AdAc',player:'not visible'})
    try {
      const s=await t.observe(o)
      assert.equal(s.actor,hero)
      assert.equal(s.pot,9*ante+9)
      assert.deepEqual(s.legal,{call:6,raise:true,min:12,max:600-ante})
      assert.ok(!JSON.stringify(s).includes('foreign_hole'))
      assert.equal(s,await t.observe(o))
      assert.throws(()=>{s.q.stack[hero]=0},TypeError)
      o.stacks[hero]=0
      assert.notEqual(s.stacks[hero],0)
      await assert.rejects(t.observe(o))
      assert.throws(()=>scopeOf(s),/stale/)
    } finally {t.close()}
  }
}
async function transitions() {
  const t=fromSeat(0), e=new Engine()
  try {
    const first=await t.observe(await frame([],0))
    assert.equal(first.q.seat,0)
    await assert.rejects(e.decide(first,opts),/not hero/)
    for(const len of [1,3,5]) {
      const s=await t.observe(await frame(prefix.slice(0,len),0))
      assert.deepEqual(s.q.actions,prefix.slice(0,len))
      assert.equal(s.turn_seq,len)
    }
    const turn=await t.observe(await frame(prefix,0))
    const {request_id,...input}=fixtures.decision.small_blind.input
    assert.deepEqual({...turn.q,...opts},input)
    assert.equal(turn.pot,54)
    assert.deepEqual(turn.legal,{call:15,raise:true,min:30,max:597})
    const answer=await e.decide(turn,opts)
    assert.equal(answer.state_hash,turn.hash)
    assert.equal(answer.source,'engine')
    assert.equal(answer.fallback,'paired_multiway')
    assert.equal(answer,await e.decide(turn,opts))
    assert.equal(e.stats.foreground,1)
    await assert.rejects(e.decide(turn,{...opts,seed:31}),/already sampled/)
    await assert.rejects(e.decide({...turn},opts),/unverified/)
    const strict=new Engine({allowPaired:false})
    try {await assert.rejects(strict.decide(turn,opts),/paired fallback/)} finally {strict.close()}
    const after=await t.observe(await frame([...prefix,[0,'r87']],0))
    assert.equal(after.pot,138)
    assert.equal(after.stacks[0],510)
    assert.equal(after.legal.call,81)
    await assert.rejects(e.decide(turn,opts),/stale/)
    await assert.rejects(t.observe(await frame(prefix,0)))
  } finally {e.close();t.close()}

  // Closing preflop BB can immediately lead the next street if SB folded.
  const a=[...prefix,[0,'f']]
  const b=[...a,[1,'c'],[1,'r21']]
  const c=[...b,[2,'c']]
  const t2=fromSeat(2,{startStack:600})
  try {
    await t2.observe(await frame([],2))
    await assert.rejects(t2.observe(await frame(a,2)),/two actions/)
    const bb=await t2.observe(await frame(a,2),{visibleActions:a})
    assert.equal(bb.actor,1)
    const flop=await t2.observe(await frame(b,2))
    assert.deepEqual(flop.q.actions,b)
    assert.equal(flop.street,1)
    assert.equal(flop.legal.call,21)
    assert.equal(flop.q.board,board[1])
    await assert.rejects(t2.observe(await frame(c,2,{board:'Ac8sQh9h'})),/drift/)
    const turn=await t2.observe(await frame(c,2))
    assert.equal(turn.street,2)
    assert.equal(turn.actor,1)
    const river=await t2.observe(await frame([...c,[1,'x'],[2,'x']],2))
    assert.equal(river.street,3)
    assert.deepEqual(river.bets,Array(9).fill(0))
    await assert.rejects(t2.observe(await frame(b,2)),/drift/)
  } finally {t2.close()}
}
async function rejection() {
  const t=fromSeat(2,{startStack:600}), f=await frame([],2)
  try {
    for(const patch of [{bb:10},{ante:6},{hand:0},{actor:-1},{hole:'AsAs'},{board:'2s3d4s'},
      {pot:34},{button:0},{call:0},{canRaise:false},{bets:[null,...f.bets.slice(1)]},
      {folded:Array(9).fill(false).with(4,true)},{stacks:Array(8).fill(600)},
      {stacks:f.stacks.with(4,580)},{stacks:f.stacks.with(4,NaN)}])
      await assert.rejects(t.observe({...f,...patch}))
    const s=await t.observe(f)
    await assert.rejects(t.observe({...f,hand:2}),/drift/)
    assert.throws(()=>scopeOf(s))
    await assert.rejects(t.observe(await frame(prefix,2),{visibleActions:prefix.slice(1)}))
    const r=await t.observe(await frame(prefix,2),{visibleActions:prefix})
    await assert.rejects(t.observe(await frame(prefix,2),{visibleActions:[...prefix].reverse()}),/conflicting/)
    assert.throws(()=>scopeOf(r))
  } finally {t.close()}
  await assert.rejects(t.observe(f))
  const unsupported=fromSeat(2)
  try {await assert.rejects(unsupported.observe(await frame(prefix,2),{visibleActions:prefix}),/unknown/)}
  finally {unsupported.close()}
}
async function ponder() {
  const t=fromSeat(3),e=new Engine()
  const fast={...opts,continuation:'blueprint'}
  try {
    const first=await t.observe(await frame([],3))
    assert.equal(e.ponder(first,fast),3)
    await until(()=>e.stats.cached===3&&!e.stats.running)
    const now=await t.observe(await frame([[2,'c']],3))
    const r=await e.decide(now,fast)
    assert.equal(r.source,'ponder')
    assert.equal(e.stats.cached,0)
    assert.equal(e.stats.foreground,0)
    const direct=new Engine()
    try {assert.equal(r.action,(await direct.decide(now,fast)).action)}
    finally {direct.close()}
  } finally {e.close();t.close()}

  for(const reason of ['seed','new hand','ttl','cancel','off path','failed read']) {
    const t=fromSeat(3), e=new Engine({ttlMs:reason==='ttl'?10:6000})
    let other
    try {
      const first=await t.observe(await frame([],3))
      e.ponder(first,fast)
      if(reason==='ttl') await until(()=>e.stats.expired>0)
      else if(reason==='cancel') e.cancel()
      else await until(()=>e.stats.cached===3)
      if(reason==='new hand') {
        other=fromSeat(3)
        await other.observe(await frame([],3))
      }
      if(reason==='failed read') await assert.rejects(t.observe(await frame([],3,{pot:0})))
      const turn=await (other??t).observe(await frame([[2,reason==='off path'?'r37':'c']],3))
      assert.equal((await e.decide(turn,{...fast,seed:reason==='seed'?30:29})).source,'engine')
    } finally {e.close();t.close();other?.close()}
  }
}
async function book() {
  // A synthetic sample with the real executable digest tests admission
  // and isolation. No existing policy or experimental data are overwritten.
  const binary=readFileSync(defaultBinary)
  const hash=createHash('sha256').update(binary).digest('hex')
  const result={method:'wpk9_research_v4',leaf:'range_weighted',limited:false,iterations:16,
    actor:2,pot:36,call:6,raise_to:[12,597],actions:['f','c','r12','r597'],
    rows:{AA:{visits:16,effective_visits:16,prob:[0,0,1,0]}}}
  const data={schema:'wpk9-public-book-v1',engine_sha256:hash,config:{iterations:16,continuation:'research'},
    runs:[{seed:17,result},{seed:29,result}]}
  const file=join(tmp,'book.json')
  writeFileSync(file,JSON.stringify({data,sha256:digest(data)}))
  const e=new Engine({book:[file]})
  for(const mode of ['flop_only','every_hand']) {
    const t=fromSeat(2,{mode})
    try {
      const turn=await t.observe(await frame([],2))
      const r=await e.decide(turn,opts)
      assert.equal(r.source,mode==='flop_only'?'book':'engine')
      if(r.source==='book') assert.equal(r.action,'r12')
    } finally {t.close()}
  }
  assert.equal(e.stats.book_hits,1)
  e.close()
}
async function faults() {
  const t=fromSeat(2)
  const turn=await t.observe(await frame([],2))
  const sleeper=fixtureBinary('timeout','setTimeout(()=>{},10000)')
  const timeout=new Engine({binary:sleeper,timeoutMs:40})
  try {await assert.rejects(timeout.decide(turn,opts),/transport timeout/)} finally {timeout.close()}
  const frozen=new Engine({binary:sleeper})
  const late=frozen.decide(turn,opts)
  frozen.cancel()
  await assert.rejects(late,/cancelled/)
  frozen.close()
  const slow=new Replay({binary:sleeper,timeoutMs:30})
  await assert.rejects(slow.inspect(base),/timeout/)
  slow.close()

  const bad=fixtureBinary('bad',`
    import {createInterface} from 'node:readline'
    for await(const line of createInterface({input:process.stdin})) {
      const q=JSON.parse(line)
      const r={request_id:q.request_id,actor:q.seat,pot:36,call:6,raise_to:[12,597],method:'wpk9_research_v4',
        limited:false,iterations:q.iterations,visits:32,effective_visits:32,actions:['f','c','r12'],action:'c'}
      const failures=[{pot:45},{limited:true},{method:'other'},{fallback:'insufficient_budget'},
        {raise_to:[13,597]},{request_id:0},{action:'x'}]
      console.log(JSON.stringify({...r,...failures[q.seed]}))
    }`)
  const rejected=new Engine({binary:bad})
  try {
    for(let seed=0;seed<7;seed++) await assert.rejects(rejected.decide(turn,{...opts,seed}))
    appendFileSync(bad,'\n')
    await assert.rejects(rejected.decide(turn,opts),/engine changed/)
  } finally {rejected.close(); t.close()}
}
try {
  await protocols()
  await rotations()
  await transitions()
  await rejection()
  await ponder()
  await book()
  await faults()
  console.log('Vision tracker and engine OK — replay, 18 rotations, two-step recovery, drift, denial, ponder, book and IPC faults')
} finally {replay.close();rmSync(tmp,{recursive:true,force:true})}
