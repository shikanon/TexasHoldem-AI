// A standalone synthetic opponent. Never use a deal seed, external strategy,
// other seat's cards, session history or the caller's random stream here.
import {createHash} from 'node:crypto'

const ranks='23456789TJQKA'
const deck=Array.from(ranks,r=>Array.from('cdhs',s=>r+s)).flat()
const trials=48
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x))
const chips=n=>Number.isSafeInteger(n) && n>=0 && n<=2147483647
const seat=n=>chips(n) && n<9
function check(ok) { if (!ok) throw Error('WPK9 equity: invalid decision') }

// An ordinal starting-hand heuristic. Rank all 1326 physical combinations
// once and mix within ties, so play widths are defined in combo space.
function startingScore(a,b) {
  const x=ranks.indexOf(a[0]),y=ranks.indexOf(b[0])
  const hi=Math.max(x,y),lo=Math.min(x,y)
  if (hi===lo) return 720+40*hi
  return 38*hi+26*lo+(a[1]===b[1]?72:0)+
    (hi===12?120:hi===11?30:0)+(hi-lo<=2?66:hi-lo===3?30:0)
}
const widths=new Map()
for (const [i,a] of deck.entries()) for (let j=0;j<i;j++) {
  const score=startingScore(a,deck[j])
  widths.set(score,(widths.get(score)??0)+1)
}
let above=0
for (const score of [...widths.keys()].sort((a,b)=>b-a)) {
  const n=widths.get(score)
  widths.set(score,[above,n])
  above+=n
}

// A position and seat relabeling must leave a fixed equity estimate alone.
// A fresh private sampler is derived solely from visible cards and field size.
// The two styles therefore face the same samples at the same decision.
function sampler(hole,board,live) {
  const key=JSON.stringify(['wpk9.equity.v1',hole,board,live])
  let counter=0,bytes,at=32
  function next() {
    if (at===32) {
      bytes=createHash('sha256').update(key).update(String(counter++)).digest()
      at=0
    }
    const value=bytes.readUInt32LE(at)
    at+=4
    return value
  }
  return n=>{
    const end=2**32-2**32%n
    let value
    do { value=next() } while (value>=end)
    return value%n
  }
}

function estimate(hole,board,live,evaluate) {
  const visible=new Set([...hole,...board])
  const unknown=deck.filter(c=>!visible.has(c))
  const pick=sampler(hole,board,live)
  let total=0,constantTie=true
  const needed=5-board.length
  for (let j=0;j<trials;j++) {
    // Partial Fisher-Yates. Sampling opponents and remaining board cards
    // from a single deck prevents collisions within one trial.
    const pool=unknown.slice()
    function take() {
      const i=pick(pool.length),c=pool[i]
      pool[i]=pool.at(-1)
      pool.pop()
      return c
    }
    const runout=board.concat(Array.from({length:needed},take))
    const hero=evaluate([...hole,...runout])
    check(Number.isFinite(hero))
    let tied=1,beaten=false
    for (let s=1;s<live;s++) {
      const rival=evaluate([take(),take(),...runout])
      check(Number.isFinite(rival))
      beaten ||= rival>hero
      if (rival===hero) tied++
    }
    if (!beaten) total+=1/tied
    if (tied!==live) constantTie=false
  }
  return {equity:total/trials,constantTie}
}

export function equityRule(kind,q,view,u,evaluate) {
  const loose=kind==='equity_loose'
  const {call,raise,min,max}=view.legal
  const {bet,pot}=view
  check((loose || kind==='equity_tight') && Number.isFinite(u) && u>=0 && u<1 &&
    seat(q.seat) && seat(q.button) && chips(q.bb) && q.bb>0 && chips(pot) && pot>0 &&
    chips(bet) && bet<=pot && chips(call) && call<=bet && typeof raise==='boolean' &&
    (!raise || chips(min) && chips(max) && min>bet && min<=max) &&
    typeof q.hole==='string' && q.hole.length===4 && typeof q.board==='string' &&
    [0,6,8,10].includes(q.board.length) && /^(?:[2-9TJQKA][cdhs])+$/.test(q.hole+q.board) &&
    Array.isArray(q.actions))
  const hole=q.hole.match(/../g).sort()
  const board=(q.board.match(/../g)??[]).sort()
  check(new Set([...hole,...board]).size===2+board.length)
  const folded=new Set()
  let raises=0,flats=0
  for (const [s,move] of q.actions) {
    check(seat(s) && !folded.has(s) && typeof move==='string' && /^(f|c|x|r[1-9][0-9]{0,9})$/.test(move))
    if (move==='f') folded.add(s)
    if (move==='c') flats++
    if (move[0]==='r') { raises++;flats=0 }
  }
  const live=9-folded.size
  check(live>=2 && !folded.has(q.seat))
  const pay=call?'c':'x'
  const price=call?(view.minimumEquity??call/(pot+call)):0
  check(Number.isFinite(price) && price>=0 && price<=1)
  const raiseTo=n=>'r'+clamp(Math.round(n),min,max)
  if (!board.length) {
    const [stronger,tied]=widths.get(startingScore(...hole))
    const percentile=(stronger+tied*u)/1326
    const pos=(q.seat-q.button+6)%9
    const opening=[.13,.14,.16,.18,.21,.26,.35,.32,.36][pos]
    const blind=pos>=7
    const factor=loose?1.35:.92
    if (!raises) {
      const width=opening*factor
      const attack=width*(flats?(loose?.85:.62):.94)
      if (raise && percentile<attack)
        return raiseTo(q.bb*((loose?3:2.5)+.8*flats))
      return !call || percentile<width+(blind?.1:0)+(flats?.04:0)?pay:'f'
    }
    const pressure=clamp(1.35-1.9*price,.5,1.25)
    const defend=(raises===1?(blind?.20:.14):raises===2?.068:.032)*factor*pressure
    const attack=(raises===1?(loose?.085:.047):raises===2?.026:.014)*pressure
    if (raise && percentile<attack)
      return raiseTo(bet+(pot+call)*(loose?1.05:.78))
    return !call || percentile<defend?pay:'f'
  }

  check(typeof evaluate==='function')
  const {equity,constantTie}=estimate(hole,board,live,evaluate)
  if (constantTie) return price<=1/live?pay:'f'
  // Uniform ranges can overstate strength against voluntary bets. Demand
  // extra equity for calls, especially multiway. The optional capped price
  // comes from the host's public side-pot calculation.
  const extra=Math.min(.09,.015*(live-2))
  const margin=(loose?.02:.08)+extra
  const target=call?Math.max(price+margin+.11,(loose?.48:.60)+extra):
    Math.max(loose?.29:.38,1/live+(loose?.04:.12))
  const value=equity>=target
  const bluff=!call && live<=3 && board.length<5 && equity>.12 &&
    u<(loose?.21:.045)/(live-1)
  if (raise && (value || bluff)) {
    const fraction=bluff?.44:loose?.85:.60
    return raiseTo(bet+fraction*(pot+call))
  }
  return !call || equity>=price+margin?pay:'f'
}
