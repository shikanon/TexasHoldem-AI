// Local synthetic Trainer room. This server object (including truth() and
// receipt()) must be inaccessible to the vision agent. Only view() is sent
// to the normal Trainer React renderer; only screenshots go to perception.
import { randomInt } from 'node:crypto'
import { Worker, defaultBinary } from '../../tools/wepoker9_worker.mjs'
import { populationAction, profiles } from '../../tools/wepoker9_population.mjs'
import { baseRequest,bySeat,button,check,deal,loadTrainer,scenario,seatOf,seats,sum,words } from './trainer.mjs'
import { settle } from './ledger.mjs'

const allowedModes=['native','flop_only','every_hand','fixed100']
const allowedLineups=['native','mix',...profiles]
const chips=n=>Number.isSafeInteger(n) && n>=0 && n<=0x7fffffff

function token(move,legal) {
  check(move && typeof move==='object' && !Array.isArray(move),'invalid move')
  if (move.type==='raise') {
    check(Object.keys(move).length===2 && chips(move.to) && legal.raise &&
      move.to>=legal.min && move.to<=legal.max,'invalid raise')
    return 'r'+move.to
  }
  check(Object.keys(move).length===1,'unexpected action fields')
  if (move.type==='fold' && legal.call>0) return 'f'
  check(move.type==='call','invalid passive move')
  return legal.call?'c':'x'
}
const scripted=t=>t==='f'?{type:'fold'}:t==='c'||t==='x'?{type:'call'}:{type:'raise',to:Number(t.slice(1))}

function checkFixtures(fixtures,mode) {
  check(Array.isArray(fixtures),'fixtures must be an array')
  for (const entry of fixtures) {
    check(entry && typeof entry==='object' && Object.keys(entry).every(k=>
      ['holes','board','script','insurance'].includes(k)),'invalid fixture')
    if (entry.script!==undefined) check(Array.isArray(entry.script) && entry.script.every(pair=>
      Array.isArray(pair) && pair.length===2 && seats.includes(pair[0]) &&
      typeof pair[1]==='string' && /^(?:x|c|f|r[1-9]\d{0,9})$/.test(pair[1])),'invalid script')
    if (entry.insurance!==undefined) check(mode!=='native' && Array.isArray(entry.insurance?.quotes) &&
      Array.isArray(entry.insurance?.settlements??[]),'invalid insurance fixture')
  }
}

export async function createTable({trainerDir,seed=17,hero=0,ante=3,mode='native',lineup='native',
  depthBB=100,fixtures=[],initialStacks=null,seconds=30}={}) {
  check(Number.isSafeInteger(seed)&&seed>=0 && seats.includes(hero) && [3,6].includes(ante) &&
    allowedModes.includes(mode) && allowedLineups.includes(lineup) && [15,30,45,60].includes(seconds) &&
    Number.isInteger(depthBB) && depthBB>=2 && depthBB<=2000,'invalid table configuration')
  checkFixtures(fixtures,mode)
  fixtures=structuredClone(fixtures)
  initialStacks=structuredClone(initialStacks)
  const {Room,defaults,deck,boardSize,legal,decisionView,localDecision}=await loadTrainer(trainerDir)
  const block=scenario(trainerDir,{seed,hero,ante,mode,lineup,depthBB,fixtures,initialStacks,seconds},
    mode!=='native'||lineup!=='native'?defaultBinary:null)
  const cfg={...defaults,title:'九人训练房',mode:'holdem',capacity:9,blind:6,depth:depthBB,
    ante,seconds,minutes:480,random:false,straddle:false,twice:false,full:false,mute:true,approval:false}
  // A cosmetic Trainer code is separate from the host's per-session URL
  // capability and never participates in the deck or opponent seeds.
  const code=String(randomInt(100000,1000000))
  let room=new Room(code,cfg,'vision-owner','训练席')
  if (hero!==0) {
    room.command(room.members[0],{op:'stand'})
    room.command(room.members[0],{op:'sit',seat:hero})
  }
  for (let i=0;i<8;i++) room.command(room.members[0],{op:'bot'})
  if (initialStacks!==null) {
    check(Array.isArray(initialStacks) && initialStacks.length===9 &&
      seats.every(i=>chips(initialStacks[i]) && initialStacks[i]>0) &&
      sum(initialStacks)<=0x7fffffff,'invalid initial stacks')
    for (const p of room.members) p.stack=p.bought=initialStacks[p.seat]
  }
  const worker=new Worker()
  let hand=null,receipt=null,closed=false,busy=false
  function roster(r) {
    check(r.seated.length===9 && r.members.length===9 && r.members[0].seat===hero &&
      r.seated.every((p,i)=>p.seat===i && !p.pending && p.bot===(p.seat!==hero)),'incomplete roster')
  }
  function live() {check(!closed,'closed table')}
  async function step(run) {
    live()
    check(!busy,'transition in progress')
    busy=true
    try {return await run()} finally {busy=false}
  }
  function view() {
    live()
    room.members[0].seen=Date.now()
    return structuredClone(room.view(room.members[0]))
  }
  function truth() {
    live()
    check(!!hand,'no current hand')
    const {game}=room, sorted=bySeat(room), actor=room.active?seatOf(room,room.actor):-1
    const limits=actor===hero?legal(game):null
    const shown=game.reveals?5:boardSize[game.street]
    return structuredClone({hand:room.hands,turn:room.turn,hero,actor,street:game.street,button:button(room),
      hole:sorted[hero].hole.join(''),board:game.board.slice(0,shown).join(''),pot:game.pot,
      stacks:sorted.map(s=>s.stack),bets:sorted.map(s=>s.bet),folded:sorted.map(s=>s.folded),
      call:limits?.call??null,canRaise:limits?.raise??null,raiseTo:limits?.raise?[limits.min,limits.max]:null,
      ante,bb:6,sb:3,opening:hand.opening,actions:hand.actions,topups:hand.topups})
  }

  function start() {
    return step(()=>{
      check(!room.active && !room.closed && (!hand || receipt),'hand already active')
      check(!receipt?.insurance || receipt.insurance.complete,'insurance pending')
      const next=room.copy()
      roster(next)
      const first=next.hands===0
      const sb=first?0:next.lastBB,bb=(sb+1)%9
      const topups=Array(9).fill(0)
      for (const p of next.members) {
        if (p.away) next.command(p,{op:'back'})
        const required=ante+(p.seat===sb?3:p.seat===bb?6:0)
        if (p.stack<required) {
          check(!first,'insufficient initial forced post')
          const before=p.stack
          next.command(p,{op:'rebuy'})
          topups[p.seat]=p.stack-before
        }
        check(p.stack>=required,'short forced post')
      }
      const opening=next.seated.map(p=>p.stack)
      check(sum(opening)<=0x7fffffff && next.ready.length===9,'invalid hand inventory')
      if (receipt) check(opening.every((n,i)=>n===receipt.next_stack[i]+topups[i]),'carry mismatch')
      next.command(next.members[0],{op:'start'})
      check(next.active && next.game.seats.length===9 && next.lastBB===bb &&
        bySeat(next).every((s,i)=>s.stack+s.paid===opening[i]),'invalid nine-seat deal')
      const cards=deal(next,deck,seed,fixtures[next.hands-1])
      hand={hand:next.hands,block,lineup,fixture:!!fixtures[next.hands-1]||initialStacks!==null,
        opening,topups,cards,actions:[],sources:[],timeouts:0}
      receipt=null
      room=next
      return view()
    })
  }

  async function botMove(actor) {
    const g=room.game
    const sample=fixtures[room.hands-1]?.script?.[hand.actions.length]
    if (sample) {
      check(sample[0]===actor && token(scripted(sample[1]),legal(g))===sample[1],'script diverged')
      return scripted(sample[1])
    }
    const v=decisionView(g)
    // Count actions from the beginning of this street, independently per seat.
    const ordinal=hand.sources.filter(x=>x.seat===actor && x.street===g.street).length
    const word=words('opponent',seed,room.hands,actor,g.street,ordinal)
    const random=()=>word()/2**32
    if (lineup==='native') return localDecision(v,random)
    const style=lineup==='mix'?profiles[(room.actor-1)%profiles.length]:lineup
    // Native has no matching fee model. Its UI-only tests use the untrained
    // prior, with no profitability claims. Fee rooms use trained policies.
    const base=await worker.request({...baseRequest(room,hand,mode==='native'?'flop_only':mode),
      op:'decide',seat:actor,hole:v.hole.join(''),board:v.board.join(''),
      continuation:mode==='native'?'prior':'blueprint',iterations:1,budget_ms:250,seed:word()&0x7fffffff})
    check(base.pot===v.pot && base.actor===actor && base.call===v.legal.call &&
      (!!base.raise_to===v.legal.raise) &&
      (!base.raise_to || (base.raise_to[0]===v.legal.min && base.raise_to[1]===v.legal.max)),
      'bot legal mismatch')
    return populationAction(style,v,base,random)
  }

  async function advance(kind,command) {
    check(room.active,'no pending action')
    const actor=seatOf(room,room.actor)
    check((kind==='bot')===(actor!==hero),'wrong action source')
    const limits=legal(room.game)
    const next=room.copy(), member=next.members[next.actor]
    let move
    if (kind==='bot') move=await botMove(actor)
    else if (kind==='timeout') move={type:limits.call?'fold':'call'}
    else {
      check(command && command.op==='play' && command.code===code && command.turn===room.turn &&
        Object.keys(command).length===4 && Object.hasOwn(command,'move'),'stale or invalid play')
      check(room.deadline>Date.now(),'expired turn')
      move=command.move
    }
    const action=token(move,limits)
    if (kind==='timeout') {
      next.deadline=1
      next.tick()
    } else {
      next.command(member,{op:'play',code,turn:room.turn,move})
    }
    check(next.turn===room.turn+1,'failed to advance exactly once')
    const candidate={...hand,actions:[...hand.actions,[actor,action]],
      sources:[...hand.sources,{seat:actor,street:room.game.street,kind}],
      timeouts:hand.timeouts+Number(kind==='timeout')}
    const final=next.active?null:await settle(next,candidate,mode,worker,hero,fixtures[room.hands-1]?.insurance)
    live()
    hand=candidate
    room=next
    receipt=final
    return view()
  }
  return Object.freeze({
    start,view,truth,
    play:command=>step(()=>advance('play',structuredClone(command))),
    bot:()=>step(()=>advance('bot')),
    timeout:()=>step(()=>advance('timeout')),
    receipt(){live();return structuredClone(receipt)},
    close(){closed=true;worker.close()}
  })
}
