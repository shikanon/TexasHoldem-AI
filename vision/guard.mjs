// Pure checks for the calibrated 1440 x 900 local Trainer screen. A command
// never grants input permission. The driver still consumes a fresh frame once,
// and the controller durably reserves the final command before sending it.
import {isDeepStrictEqual as equal} from 'node:util'

const streets=['翻前','翻牌','转牌','河牌']
const centers={
  fold:[296,779], check:[540,779], call:[540,779], openRaise:[784,779],
  focusAmount:[1230,573], confirmRaise:[723,779]
}
const seats=Array.from({length:9},(_,i)=>i)
const chips=n=>Number.isInteger(n)&&n>=0&&n<=2147483647
const nine=(v,ok)=>Array.isArray(v)&&v.length===9&&seats.every(i=>ok(v[i],i))
const sum=v=>v.reduce((n,x)=>n+x,0)
const check=(ok,reason)=>{if(!ok)throw Error('Guard: '+reason)}
const cardCount=[0,6,8,10]
const time=n=>Number.isFinite(n)&&n>=0
const seconds=n=>Number.isInteger(n)&&n>0&&n<=60

function visible(f) {
  check(f&&chips(f.hand)&&f.hand>0&&seats.includes(f.actor)&&seats.includes(f.button)&&
    [0,1,2,3].includes(f.street)&&typeof f.hole==='string'&&f.hole.length===4&&
    typeof f.board==='string'&&f.board.length===cardCount[f.street]&&
    /^(?:[23456789TJQKA][cdhs])+$/.test(f.hole+f.board)&&
    new Set((f.hole+f.board).match(/../g)).size===(f.hole+f.board).length/2&&
    chips(f.pot)&&nine(f.stacks,chips)&&f.stacks[f.actor]>0&&chips(sum(f.stacks)+f.pot)&&
    nine(f.folded,v=>typeof v==='boolean')&&!f.folded[f.actor]&&
    nine(f.bets,(v,i)=>chips(v)||(v===null&&f.folded[i])),'invalid table')
}
function choice(read) {
  const {frame:f,controls:c}=read
  visible(f)
  check(!read.closed&&c?.stage==='choice'&&seconds(c.seconds)&&
    typeof read.ack==='string'&&nine(read.labels,v=>typeof v==='string')&&
    chips(f.call)&&f.call<=f.stacks[f.actor]&&typeof f.canRaise==='boolean'&&
    c.allIn===(f.call===f.stacks[f.actor]),'invalid choice')
}
function bind(s,d,f) {
  const h=f.actor,q=s.q,l=s.legal
  check(s.hand===f.hand&&s.actor===h&&q.seat===h&&s.street===f.street&&q.button===f.button&&
    q.hole===f.hole&&q.board===f.board&&s.pot===f.pot&&q.bb===f.bb&&
    (q.profile==='wpk9-each-1sb'?q.sb:q.profile==='wpk9-each-1bb'?q.bb:null)===f.ante&&
    equal(s.stacks,f.stacks)&&equal(s.folded,f.folded)&&
    nine(s.bets,(n,i)=>chips(n)&&(f.bets[i]===null||f.bets[i]===n))&&
    l.call===f.call&&l.raise===f.canRaise&&chips(s.turn_seq)&&s.turn_seq<=2048&&
    s.turn_seq===q.actions.length,'snapshot mismatch')
  if(l.raise) check(chips(l.min)&&chips(l.max)&&l.min>Math.max(...s.bets)&&l.min<=l.max&&
    l.max===s.bets[h]+s.stacks[h],'invalid raise bounds')
  check(typeof s.hash==='string'&&/^[a-f0-9]{64}$/.test(s.hash)&&d?.state_hash===s.hash&&
    (d.actor===undefined||d.actor===h)&&(d.pot===undefined||d.pot===s.pot)&&
    (d.call===undefined||d.call===l.call)&&
    (d.raise_to===undefined||(l.raise&&equal(d.raise_to,[l.min,l.max])))&&
    (d.limited===undefined||d.limited===false),'decision mismatch')
}

export function guard(snap,decision,initial,seen,{
  allowAllIn=false,phase,elapsedMs,ageMs,maxChips=2147483647
}={}) {
  check(['choice','edit','focus','filled'].includes(phase)&&typeof allowAllIn==='boolean'&&
    chips(maxChips),'invalid authorization')
  check(time(elapsedMs)&&time(ageMs)&&ageMs<=150,'stale frame')
  choice(initial)
  const f=initial.frame,c=seen.controls,h=f.actor
  bind(snap,decision,f)
  const initialClock=initial.controls.seconds
  // Clocks round upward, the Trainer view refreshes every 250 ms, and
  // sending/verifying an action needs additional headroom under both limits.
  check(seconds(c?.seconds)&&c.seconds<=initialClock&&
    Math.min(10000-elapsedMs,initialClock*1000-1250-elapsedMs,c.seconds*1000-1250-ageMs)>750,
    'insufficient time')
  check(!seen.closed&&initial.ack===seen.ack&&initial.ackSeq===seen.ackSeq&&equal(initial.labels,seen.labels),'changed table')
  if(phase==='choice') {
    choice(seen)
    check(equal(f,seen.frame)&&equal({...initial.controls,seconds:c.seconds},c),'changed choice')
  } else {
    check(c.stage==='edit'&&equal({...f,call:null,canRaise:null},seen.frame),'changed edit state')
  }
  const {call,raise,min,max}=snap.legal
  const action=decision.action
  const make=(role,amount,final,op='click')=>{
    const [x,y]=centers[role]
    return Object.freeze({op,role,x,y,hand:f.hand,turn:snap.turn_seq+1,amount,final})
  }
  if(action==='x'||action==='c'||action==='f') {
    check(phase==='choice'&&((action==='x')===(call===0)),'invalid passive action')
    const amount=action==='c'?call:0
    check(amount<=maxChips&&(allowAllIn||amount<f.stacks[h]),'passive risk limit')
    return make(({x:'check',c:'call',f:'fold'})[action],amount,true)
  }
  check(raise&&typeof action==='string'&&/^r[1-9][0-9]{0,9}$/.test(action),'invalid raise')
  const amount=Number(action.slice(1))
  check(amount>=min&&amount<=max&&amount<=maxChips&&(allowAllIn||amount<max),'raise risk limit')
  if(phase==='choice') return make('openRaise',amount,false)
  check(c.min===min&&c.max===max&&c.amount===(phase==='filled'?amount:min)&&
    c.allIn===(c.amount===max)&&c.focus===(phase!=='edit'),'raise control mismatch')
  if(phase==='edit') return make('focusAmount',0,false)
  if(phase==='focus') return make('focusAmount',amount,false,'fill')
  return make('confirmRaise',amount,true)
}

// The screen's receipt is the most recent visible hero log entry. Require a
// changed, exact line and independent chip/turn evidence. For open hands the
// caller must ALSO replay the new prefix and verify the first appended action.
export function verifyAck(initial,seen,command) {
  choice(initial)
  const f=initial.frame,h=f.actor
  const {op,role,amount,final,hand,turn,x,y}=command
  check(op==='click'&&final===true&&hand===f.hand&&chips(turn)&&turn>0&&turn<=2049&&
    ['fold','check','call','confirmRaise'].includes(role)&&chips(amount)&&
    equal(centers[role],[x,y]),'invalid committed command')
  const activeBet=Math.max(...f.bets.map(v=>v??0))
  const raise=role==='confirmRaise'
  check(raise?f.canRaise&&amount>activeBet:
    role==='call'?amount===f.call&&f.call>0:amount===0&&((role==='check')===(f.call===0)),
    'invalid committed amount')
  const paid=raise?amount-f.bets[h]:amount
  check(paid>=0&&paid<=f.stacks[h],'invalid exposure')
  const verb=raise?(activeBet?'加注至':'下注'):({fold:'弃牌',call:'跟注',check:'过牌'})[role]
  const expected=streets[f.street]+'·训练席'+verb+(paid?amount+'筹码':'')+(paid===f.stacks[h]?'（全下）':'')
  // Consecutive calls may have identical text on the same street. Only a
  // fresh visible ordinal, together with the chip transition, resolves this.
  const fresh=seen.ackSeq===undefined ? initial.ack!==expected :
    chips(initial.ackSeq)&&seen.ackSeq===initial.ackSeq+1
  check(seen.ack===expected&&fresh,'missing fresh receipt')
  const inventory=sum(f.stacks)+f.pot
  if(seen.closed===true) {
    check(seen.hand===hand&&chips(seen.pot)&&seen.pot<=inventory&&nine(seen.stacks,chips),
      'invalid settlement')
    const fee=inventory-sum(seen.stacks)
    const pct=Math.min(3*f.bb,Math.floor(seen.pot*3/100))
    check(fee===0||fee===pct||(fee===100&&seen.pot>=100),'impossible settlement fee')
    const bets=f.bets.map((n,i)=>(n??0)+(i===h?paid:0)).sort((a,b)=>b-a)
    // The local room holds further bot turns until the next observation.
    // A terminal hand may only refund the unmatched part of the high bet.
    const refund=f.pot+paid-seen.pot
    check(refund>=0&&refund<=bets[0]-bets[1]&&seats.every(i=>
      !(f.folded[i]||(i===h&&role==='fold'))||f.stacks[i]===seen.stacks[i]),'settlement mismatch')
  } else {
    const a=seen.frame
    visible(a)
    check(a.hand===hand&&a.button===f.button&&a.ante===f.ante&&a.bb===f.bb&&a.hole===f.hole&&
      a.street>=f.street&&a.board.startsWith(f.board)&&a.pot+sum(a.stacks)===inventory&&
      a.pot>=f.pot+paid&&a.stacks[h]===f.stacks[h]-paid&&a.folded[h]===(role==='fold')&&
      (a.street!==f.street||role==='fold'||a.bets[h]===f.bets[h]+paid)&&
      seats.every(i=>a.stacks[i]<=f.stacks[i]&&(!f.folded[i]||
        (a.folded[i]&&a.stacks[i]===f.stacks[i])))&&
      (a.actor!==h||a.street!==f.street||a.pot!==f.pot),'unconfirmed state change')
  }
  return true
}
