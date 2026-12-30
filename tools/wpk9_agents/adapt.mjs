import {positionOf} from '../wepoker9_stats.mjs'
import {allowed,check,sum} from './common.mjs'

function select(actions,prob,u) {
  let choice
  for (let i=0;i<prob.length;i++) if (prob[i]) {
    choice=actions[i]
    if (u<prob[i]) break
    u-=prob[i]
  }
  return choice
}

function classify(seat,memory,button) {
  const pos=positionOf(seat,button)
  const v=memory.evidence(seat,'vpip',.30,pos)
  const r=memory.evidence(seat,'pfr',.19,pos)
  if (Math.min(v.n,r.n)<24) return 'insufficient'
  if (v.high<.24) return 'tight'
  if (r.low>.31) return 'aggressive'
  if (v.low>.42 && r.high<.26) return 'station'
  return 'uncertain'
}
function agreement(labels) {
  if (labels.includes('insufficient')) return 'insufficient'
  if (labels.includes('uncertain')) return 'uncertain'
  return new Set(labels).size>1?'conflict':labels[0]
}

// Cap total variation and both relative changes. Only existing supported
// actions are eligible and all comparison arms use the same random draw.
export function adapt({kind,state,legal,base,u,memory}) {
  const {board,hole,actions:history,seat,pot,call,stack,bb,button}=state
  const actions=[...base.actions], prob=[...base.prob]
  check(prob.length>0 && actions.length===prob.length && new Set(actions).size===actions.length &&
    actions.every(a=>allowed(a,legal)) && prob.every(p=>Number.isFinite(p) && p>=0 && p<=1) &&
    Math.abs(sum(prob)-1)<1e-8 && Number.isFinite(u) && u>=0 && u<1,'invalid strategy')
  const original=select(actions,prob,u)
  const stay=reason=>({actions,prob,action:original,weight:0,changed:false,reason})
  const move=(a,b,signal)=>{
    const i=actions.indexOf(a),j=actions.indexOf(b)
    if (i<0 || j<0 || i===j || prob[i]<.01 || prob[j]<.01) return stay('no_alternative')
    const weight=Math.min(.05,.20*prob[i],.50*prob[j])
    prob[i]-=weight
    prob[j]+=weight
    const action=select(actions,prob,u)
    const changed=action!==original
    return {actions,prob,weight,action,signal,changed,reason:changed?'changed':'same_draw'}
  }
  const active=new Set(stack.keys()), paid=[]
  for (const [actor,action] of history) {
    if (!active.has(actor)) throw Error('invalid history')
    if (action==='f') active.delete(actor)
    else paid.push([actor,action])
  }
  check(active.delete(seat) && active.size,'invalid actor')
  const foes=[...active], depth=Math.min(stack[seat],...foes.map(s=>stack[s]))
  if (kind==='adaptive_hu' && foes.length!==1) return stay('heads_up_only')
  if (!legal.raise || state.mode==='fixed100' && pot<100 ||
    depth<=Math.max(12*bb,pot+call+bb)) return stay('risk')
  const sizes=actions.filter((a,i)=>a[0]==='r' && prob[i]>=.01).map(a=>Number(a.slice(1)))
    .filter(n=>n<legal.max && n+pot+call+bb<depth).sort((a,b)=>a-b)
  const face='23456789TJQKA'
  const [hi,lo]=[hole[0],hole[2]].map(c=>face.indexOf(c)+2).sort((a,b)=>b-a)
  const strong=hi===lo && hi>=10 || hi===14 && lo>=12
  const light=!strong && hi!==lo && (hi>=12 || (hole[1]===hole[3] && hi-lo<=2 && hi>=7))
  const blocked=s=>['insufficient','uncertain','conflict'].includes(s)
  if (!board) {
    const read=s=>classify(s,memory,button)
    // Distinguish limpers from players yet to act. A squeeze risk in
    // either blind can veto an otherwise attractive light isolation.
    const limpers=paid.filter(([,a])=>a==='c').map(([s])=>s)
    const unacted=foes.filter(s=>!limpers.includes(s))
    if (limpers.length && paid.length===limpers.length && unacted.length && call<=bb && light) {
      const behind=agreement(unacted.map(read))
      if (blocked(behind)) return stay(behind)
      const limped=agreement(limpers.map(read))
      if (blocked(limped)) return stay(limped)
      if (limped==='aggressive') return stay('conflict')
      const n=sizes.findLast(n=>n<=Math.min(pot+call,10*bb))
      if (!n) return stay('no_alternative')
      const flat=call?'c':'x'
      if (behind==='aggressive') return move('r'+n,flat,'avoid_squeeze')
      if (behind==='tight' && limped==='tight') return move(flat,'r'+n,'isolate')
      return stay('conflict')
    }
    const label=agreement(foes.map(read))
    if (blocked(label)) return stay(label)
    if (!paid.length && call<=bb) {
      const n=sizes.find(n=>n>=2*bb && n<=3*bb)
      if (!n) return stay('no_alternative')
      if (strong && label==='station') return move('c','r'+n,'value_open')
      if (light && label==='tight' && foes.length<=3) return move('f','r'+n,'late_steal')
      if (light && label!=='tight') return move('r'+n,'f','tighten_open')
    }
    if (foes.length===1 && paid.length===1 && paid[0][1].startsWith('r') && call<=3*bb) {
      if (light && label==='tight') return move('c','f','tight_defence')
      if (label==='aggressive' && (strong || hi===lo && hi>=7 || hi===14 && lo>=10))
        return move('f','c','wide_defence')
    }
    return stay('no_alternative')
  }
  // Only act in position once every live opponent has checked. The same
  // direction must be supported independently for every active opponent.
  if (call || paid.length<foes.length) return stay('risk')
  const last=paid.slice(-foes.length)
  if (!foes.every(s=>last.some(([a,x])=>a===s && x==='x'))) return stay('risk')
  const n=sizes.find(n=>n*3<=2*pot)
  if (!n) return stay('no_alternative')
  const street=board.length===6?'flop':board.length===8?'turn':'river'
  const metric=street+'_bet_'+(3*n<=pot?'le33':'le67')+'_fold'
  const label=agreement(foes.map(s=>{
    const p=memory.evidence(s,metric,.44,positionOf(s,button))
    return p.n<20?'insufficient':p.low>.55?'overfold':p.high<.30?'sticky':'uncertain'
  }))
  if (blocked(label)) return stay(label)
  const ranks=board.match(/../g).map(c=>face.indexOf(c[0])+2)
  const value=hi===lo && hi>Math.max(...ranks) || [hi,lo].includes(Math.max(...ranks))
  if (value && label==='sticky') return move('x','r'+n,'value_bet')
  if (street==='flop' && hi!==lo && !ranks.includes(hi) && !ranks.includes(lo)) {
    const cards=(hole+board).match(/../g)
    if (cards.some(c=>cards.filter(x=>x[1]===c[1]).length>=4)) return stay('risk')
    const all=new Set([...ranks,hi,lo])
    if (all.has(14)) all.add(1)
    for (let i=1;i<=10;i++) if ([...all].filter(x=>x>=i && x<i+5).length>=4) return stay('risk')
    return label==='overfold'?move('x','r'+n,'small_bluff'):move('r'+n,'x','reduce_bluff')
  }
  return stay('no_alternative')
}
