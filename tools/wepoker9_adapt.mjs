// Opt-in, observer-local ablation. Each instance belongs to exactly one
// rotation, fee rule and observer. No population labels or hidden cards.
import { bindHand } from './wepoker9_roster.mjs'
import { observations, posterior } from './wepoker9_stats.mjs'

const seat=x=>Number.isInteger(x) && x>=0 && x<9
const chips=x=>Number.isSafeInteger(x) && x>=0
const ageLimit=96
const roster=players=>bindHand({session_id:'arena',hand_id:'local',players}).bySeat
const clamp=x=>Math.max(0,Math.min(1,x))
const rule=q=>JSON.stringify([q.profile,q.sb,q.bb,q.mode,q.rounding,q.allocation])
function check(ok,why) { if (!ok) throw Error('WPK9 adapt: '+why) }

// Two posterior standard deviations are a deliberately conservative signal,
// not a calibrated probability of profit. Opposite recent behavior vetoes it.
function evidence(history,key,prior,n,sequence) {
  const samples=(history.get(key)??[]).filter(([hand])=>sequence-hand<ageLimit)
  if (samples.length<n) return undefined
  const sum=xs=>xs.reduce((s,[,hit])=>s+hit,0)
  const hits=sum(samples)
  if (samples.length>=20) {
    const recent=sum(samples.slice(-8))
    if (Math.abs(recent/8-(hits-recent)/(samples.length-8))>.35) return undefined
  }
  const p=posterior(hits,samples.length,prior,12)
  return {low:p.mean-2*p.sd,high:p.mean+2*p.sd}
}
function signals(h,sequence) {
  const v=evidence(h,'vpip',.30,20,sequence)
  const r=evidence(h,'pfr',.19,20,sequence)
  if (!v || !r) return {tight:0,sticky:0,aggressive:0}
  return {
    tight:clamp((.24-v.high)/.12),
    sticky:clamp(Math.min((v.low-.42)/.17,(.26-r.high)/.12)),
    aggressive:clamp((r.low-.31)/.18),
  }
}

export class Adapt {
  #last=0
  #observer
  #room
  #bb
  #bySeat=Array(9)
  observe({players,hero,receipt}) {
    const {button,bb,sequence,actions,live,saw_flop}=receipt
    check(Number.isSafeInteger(sequence) && sequence>0,'invalid sequence')
    if (sequence<=this.#last) return false
    check(sequence===this.#last+1,'missing completed hand')
    const rows=roster(players)
    check(seat(hero) && rows[hero].user_id!==null &&
      (!this.#observer || this.#observer===rows[hero].user_id),'observer mismatch')
    check(!this.#bb || this.#bb===bb,'changed blind')
    // Explicit projection: even when the host retains a full dealer receipt
    // the statistical view contains no payoffs, board, showdown or hole cards.
    const samples=observations({button,bb,live,saw_flop,actions:actions.map(
      ({seat,action,street,pot,call,bet,to_call,can_raise})=>
        ({seat,action,street,pot,call,bet,to_call,can_raise}))})
    this.#observer=rows[hero].user_id
    this.#bb=bb
    this.#last=sequence
    this.#bySeat=rows.map(({seat,user_id})=>{
      if (seat===hero || user_id===null) return undefined
      const prev=this.#bySeat[seat]
      return prev?.id===user_id ? prev : {id:user_id,history:new Map()}
    })
    for (const {seat,metric,hit} of samples) {
      const history=this.#bySeat[seat]?.history
      if (!history || !['vpip','pfr'].includes(metric) &&
          !/^(flop|turn|river)_bet_(le33|le67)_fold$/.test(metric)) continue
      if (!history.has(metric)) history.set(metric,[])
      const list=history.get(metric)
      if (list.at(-1)?.[0]===sequence) continue
      list.push([sequence,hit])
      while (sequence-list[0][0]>=ageLimit) list.shift()
    }
    return true
  }

  policy({players,hero,q,base}) {
    const actions=[...base.actions], prob=[...base.prob]
    check(prob.length>0 && actions.length===prob.length && new Set(actions).size===actions.length &&
      prob.every(x=>Number.isFinite(x) && x>=0 && x<=1) &&
      Math.abs(prob.reduce((a,b)=>a+b,0)-1)<1e-8,'invalid base')
    const unchanged=reason=>({actions,prob,weight:0,reason})
    const move=(from,to,confidence,reason)=>{
      // Maintain the support of the hero's base policy. Limit total variation,
      // the fraction removed, and the relative increase in a rare action.
      if (from<0 || to<0 || !(confidence>0) || prob[from]<.01 || prob[to]<.01)
        return unchanged('low_support')
      const weight=Math.min(.05*confidence,.20*prob[from],.50*prob[to])
      prob[from]-=weight
      prob[to]+=weight
      return {actions,prob,weight,reason}
    }
    const {pot,call}=base
    if (!seat(hero) || q.seat!==hero || !seat(q.button) || !chips(pot) || !pot || !chips(call) ||
        !chips(q.bb) || !q.bb || !Array.isArray(q.actions) || !Array.isArray(q.stack) ||
        q.stack.length!==9 || !q.stack.every(chips) ||
        typeof q.hole!=='string' || typeof q.board!=='string' ||
        !/^(?:[2-9TJQKA][cdhs]){2}$/.test(q.hole) ||
        !/^(?:[2-9TJQKA][cdhs]){0,5}$/.test(q.board) || ![0,6,8,10].includes(q.board.length))
      return unchanged('invalid_context')
    let people
    try { people=roster(players) } catch { return unchanged('identity') }
    if (!people[hero].user_id || this.#observer && this.#observer!==people[hero].user_id)
      return unchanged('identity')
    if (this.#bb && this.#bb!==q.bb || this.#room && this.#room!==rule(q))
      return unchanged('rule')
    this.#room??=rule(q)
    if (q.mode==='fixed100' && pot<100) return unchanged('fee_cliff')
    const active=new Set(Array.from({length:9},(_,i)=>i))
    const bets=[]
    for (const item of q.actions) {
      if (!Array.isArray(item) || item.length!==2 || !active.has(item[0]) ||
          typeof item[1]!=='string' || !/^(?:c|x|f|r[1-9][0-9]*)$/.test(item[1]))
        return unchanged('invalid_history')
      if (item[1]==='f') active.delete(item[0])
      else bets.push(item)
    }
    if (!active.delete(hero) || !active.size) return unchanged('invalid_history')
    const foes=[...active]
    if (foes.some(i=>!people[i].user_id || this.#bySeat[i]?.id!==people[i].user_id))
      return unchanged('unknown')
    const depth=Math.min(q.stack[hero],...foes.map(i=>q.stack[i]))
    if (depth<=Math.max(q.bb*12,pot+call)) return unchanged('stack_risk')
    const profile=i=>this.#bySeat[i].history
    const board=(q.board.match(/../g)??[])
    const cards=[...q.hole.match(/../g),...board]
    if (new Set(cards).size!==cards.length) return unchanged('invalid_cards')
    const rank=c=>'23456789TJQKA'.indexOf(c[0])+2
    const [hi,lo]=cards.slice(0,2).map(rank).sort((a,b)=>b-a)
    const F=actions.indexOf('f'),C=actions.indexOf('c'),X=actions.indexOf('x')
    const raises=actions.map((a,i)=>[i,a[0]==='r' ? Number(a.slice(1)) : 0])
      .filter(([,to])=>chips(to) && to>0 && to+pot+call<depth).sort((a,b)=>a[1]-b[1])
    if (!board.length) {
      const strong=hi===lo && hi>=10 || hi===14 && lo>=12
      const speculative=hi!==lo && !strong && (hi>=12 || (q.hole[1]===q.hole[3] && hi-lo<=2 && hi>=7))
      const read=i=>signals(profile(i),this.#last)
      const all=metric=>Math.min(...foes.map(i=>read(i)[metric]))
      // Evidence must cover at least half the relevant players, including
      // two distinct opponents. Unknown tendencies contribute zero.
      const partial=xs=>xs.filter(x=>x>0).length>=Math.max(2,xs.length/2)
        ? .25*xs.reduce((a,b)=>a+b,0)/xs.length : 0
      const lightRaise=raises.findLast(([i,to])=>prob[i]>=.01 && to<=Math.min(pot+call,10*q.bb))
      if (speculative && lightRaise && bets.length>=2 && call<=q.bb &&
          bets.every(([i,a])=>i!==hero && a==='c') && new Set(bets.map(([i])=>i)).size===bets.length) {
        const limpers=bets.map(([i])=>read(i))
        const passive=partial(limpers.map(s=>s.sticky))
        if (passive && limpers.every(s=>!s.tight && !s.aggressive))
          return move(lightRaise[0],call ? C : X,passive,'reduce_light_isolation')
      }
      if (!bets.length && call>0 && call<=q.bb) {
        const opening=raises.find(([,to])=>to>=2*q.bb && to<=3*q.bb)
        if (!opening) return unchanged('no_small_open')
        const r=opening[0]
        if (strong) return move(C,r,all('sticky'),'value_open')
        if (speculative && foes.length<=3 && all('tight')>0)
          return move(F,r,all('tight'),'late_steal')
        if (speculative) {
          const field=foes.map(read)
          const risks=field.map(s=>Math.max(s.sticky,s.aggressive))
          const caution=Math.min(...risks)
          if (caution && prob[r]>=.01) return move(r,F,caution,'reduce_light_open')
          if (lightRaise && !field.some(s=>s.tight) && partial(risks))
            return move(lightRaise[0],F,partial(risks),'reduce_field_open')
        }
      }
      if (foes.length===1 && bets.length===1 && bets[0][0]===foes[0] && bets[0][1][0]==='r' &&
          Number(bets[0][1].slice(1))<=4*q.bb && call>0 && call<=3*q.bb) {
        if (speculative && all('tight')>0) return move(C,F,all('tight'),'tight_open')
        if (strong || hi===lo && hi>=7 || hi===14 && lo>=10)
          return move(F,C,all('aggressive'),'wide_open')
      }
      return unchanged('no_preflop_signal')
    }
    // Only heads-up after an out-of-position check. Keep all-in and
    // multiway pots outside the adaptation experiment.
    const opp=foes[0]
    if (call || foes.length!==1 || bets.at(-1)?.[0]!==opp || bets.at(-1)[1]!=='x' ||
        (hero+8-q.button)%9 < (opp+8-q.button)%9) return unchanged('no_checked_spot')
    const ranks=board.map(rank), top=Math.max(...ranks)
    const strong=hi===lo && hi>top || hi===top && lo>=11 || lo===top && hi>=11 ||
      ranks.filter(r=>r===hi || r===lo).length>=2
    const street=({3:'flop',4:'turn',5:'river'})[board.length]
    for (const [i,to] of raises) {
      if (3*to>2*pot) continue
      const bucket=3*to<=pot ? 'le33' : 'le67'
      const s=evidence(profile(opp),street+'_bet_'+bucket+'_fold',.44,16,this.#last)
      if (!s) continue
      const sticky=clamp((.30-s.high)/.18)
      const overfold=clamp((s.low-.55)/.20)
      if (strong && sticky) return move(X,i,sticky,'value_bet')
      // Avoid inferring a bluff from nothing more than an unpaired river.
      const air=board.length===3 && hi!==lo && !ranks.includes(hi) && !ranks.includes(lo) &&
        !cards.some(c=>cards.filter(x=>x[1]===c[1]).length>=4) &&
        ![1,2,3,4,5,6,7,8,9,10].some(low=>
          [0,1,2,3,4].filter(d=>cards.some(c=>rank(c)===(low+d===1 ? 14 : low+d))).length>=4)
      if (air && sticky) return move(i,X,sticky,'reduce_bluff')
      if (air && overfold) return move(X,i,overfold,'small_bluff')
    }
    return unchanged('no_postflop_signal')
  }
}
