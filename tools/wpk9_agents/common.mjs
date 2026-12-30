import {positionOf} from '../wepoker9_stats.mjs'

export const isSeat = s => Number.isInteger(s) && s >= 0 && s < 9
export const chips = x => Number.isInteger(x) && x >= 0 && x <= 2147483647
export const sum = xs => xs.reduce((a,b)=>a+b,0)
export function check(ok, message) { if (!ok) throw Error('WPK9 agents: '+message) }

const move = x => typeof x === 'string' && /^(f|c|x|r[1-9][0-9]{0,9})$/.test(x)
export function allowed(action,{call,raise,min,max}) {
  if (!move(action)) return false
  if (action[0] !== 'r') return call ? action === 'f' || action === 'c' : action === 'x'
  const n = Number(action.slice(1))
  return raise && chips(n) && n >= min && n <= max
}

// An explicit projection even for nested arrays. No dealer object, seed,
// model probabilities, continuation, seat identity or native toJSON hook.
export function stateFor(seat,q,legal,base) {
  const {profile,sb,bb,button,mode,board,hole} = q
  check(q.seat === seat && isSeat(button) && (base?.actor === undefined || base.actor === seat),
    'observer mismatch')
  check(['wpk9-each-1sb','wpk9-each-1bb'].includes(profile) &&
    ['fixed100','every_hand','flop_only'].includes(mode) && chips(sb) && sb>0 && bb===2*sb,
    'room rules')
  check(typeof board==='string' && [0,6,8,10].includes(board.length) && typeof hole==='string' &&
    hole.length===4 && /^(?:[2-9TJQKA][cdhs])+$/.test(hole+board) &&
    new Set((hole+board).match(/../g)).size===2+board.length/2, 'invalid visible cards')
  check(Array.isArray(q.stack) && q.stack.length===9 && Array.isArray(q.actions) &&
    q.actions.length<=2048,'invalid projection')
  const stack = Array.from({length:9},(_,s)=>q.stack[s])
  check(stack.every(chips),'invalid stack')
  const actions = Array.from({length:q.actions.length},(_,i)=>{
    const a=q.actions[i]
    check(Array.isArray(a) && a.length===2 && isSeat(a[0]) && move(a[1]),'invalid public action')
    return [a[0],a[1]]
  })
  const {call,raise,min,max}=legal, pot=base?.pot
  check(chips(pot) && pot>0 && chips(call) && typeof raise==='boolean' &&
    (!raise || chips(min) && chips(max) && min>0 && max>=min) &&
    (base.call===undefined || base.call===call),'inconsistent price')
  return {seat,position:positionOf(seat,button),button,sb,bb,ante:profile==='wpk9-each-1sb'?sb:bb,
    mode,stack,actions,hole,board,pot,call,...(raise?{raise_to:[min,max]}:{})}
}

export function describe(times) {
  const a=times.slice().sort((x,y)=>x-y)
  const at=p=>a.length?Math.round(1000*a[Math.ceil(a.length*p)-1])/1000:null
  return {p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)}
}
