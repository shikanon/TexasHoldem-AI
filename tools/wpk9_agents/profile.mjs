import {observations,positionOf,posterior} from '../wepoker9_stats.mjs'
import {check,sum} from './common.mjs'

const seats=Array.from({length:9},(_,s)=>s)
const personal=()=>({context:new Map(),rates:new Map(),recent:[],drifts:0})
const bucket=()=>({n:0,brier:0,log_loss:0})
const pair=()=>({population:bucket(),personal:bucket()})
const period=()=>({...pair(),decisions:0,adjusted:0,changed:0,reasons:{}})
const normal=(counts,prior,weight)=>prior.map((p,i)=>((counts?.[i]??0)+p*weight)/
  ((counts?sum(counts):0)+weight))
function score(out,p,y) {
  out.n++
  out.log_loss-=Math.log(Math.max(1e-12,p[y]))
  out.brier+=sum(p.map((v,i)=>(v-Number(i===y))**2))
}
function results({n,brier,log_loss}) {
  return {n,brier:n?brier/n:null,log_loss:n?log_loss/n:null}
}
const context = ({street,call,pot,can_raise},position) =>
  [street,Number(can_raise),call*3<=pot?0:call*2<=pot?1:2,position].join('/')
const keyOf = sequence=>sequence<=50?'1-50':sequence<=100?'51-100':'101+'
function count(record,key) {
  if (!record.has(key)) record.set(key,[0,0,0])
  return record.get(key)
}
function rates(profile,key) {
  return profile.rates.get(key)??[0,0]
}
function record(profile,key,hit) {
  if (!profile.rates.has(key)) profile.rates.set(key,[0,0])
  const m=profile.rates.get(key)
  m[0]+=hit
  m[1]++
}
const focus=['vpip','pfr','three_bet','fold_to_three_bet','limp','cbet','fold_to_cbet']
function changed(recent) {
  if (recent.length<40) return false
  const delta = i=>Math.abs(sum(recent.slice(0,28).map(a=>a[i]))/28-
    sum(recent.slice(-12).map(a=>a[i]))/12)
  return Math.max(delta(0),delta(1))>=.5
}

// One object per observer in a fixed, anonymous seating. Only validated,
// settled public actions are admitted. Score the whole hand before learning it.
export function publicMemory(observer) {
  const profiles=seats.map(personal), forecasts=new Map()
  const periods={'1-50':period(),'51-100':period(),'101+':period()}
  const bins=Array.from({length:5},()=>({n:0,confidence:0,hits:0}))
  const paired={numeric:bucket(),with_summary:bucket()}
  const total=pair()
  const others=seats.filter(s=>s!==observer)
  const population=new Map()
  let last=0,blind,drifts=0
  function observe({sequence,button,bb,actions,live,saw_flop}) {
    check(Number.isSafeInteger(sequence) && sequence>0,'invalid sequence')
    if (sequence<=last) return false
    check(sequence===last+1,'missing completed hand')
    check(!blind || bb===blind,'changed blind')
    const events=Array.from(actions,({seat,action,street,pot,call,bet,to_call,can_raise})=>
      ({seat,action,street,pot,call,bet,to_call,can_raise}))
    const rows=observations({button,bb,actions:events,live:Array.from(live),saw_flop})
    const segment=periods[keyOf(sequence)]
    const updates=[]
    for (const e of events) {
      if (!e.call || e.seat===observer) continue
      const y=e.action==='f'?0:e.action==='c'?1:2
      const key=context(e,positionOf(e.seat,button))
      const prior=e.can_raise?[.45,.4,.15]:[.5,.5,0]
      const group=normal(population.get(key),prior,12)
      const own=normal(profiles[e.seat].context.get(key),group,12)
      for (const scores of [total,segment]) {
        score(scores.population,group,y)
        score(scores.personal,own,y)
      }
      const best=Math.max(...own), bin=bins[Math.min(4,Math.floor(best*5))]
      bin.n++
      bin.confidence+=best
      bin.hits+=Number(own.indexOf(best)===y)
      // Summary calls before this hand may predict the next *future* bet
      // response only. Forecasts are consumed once, even if a hand reopens.
      const {p,after}=forecasts.get(e.seat)??{}
      if (p && sequence>after && e.can_raise) {
        score(paired.numeric,own,y)
        score(paired.with_summary,own.map((v,i)=>.75*v+.25*p[i]),y)
        forecasts.delete(e.seat)
      }
      updates.push([e.seat,key,y])
    }
    for (const [seat,key,y] of updates) {
      count(profiles[seat].context,key)[y]++
      count(population,key)[y]++
    }
    const recent=seats.map(()=>({}))
    for (const {seat,position,metric,hit} of rows) if (seat!==observer &&
        (focus.includes(metric) || /^(flop|turn|river)_bet_le(33|67)_fold$/.test(metric))) {
      recent[seat][metric]=hit
      record(profiles[seat],metric,hit)
      record(profiles[seat],metric+'/'+position,hit)
    }
    for (const seat of others) {
      const {vpip,pfr}=recent[seat], p=profiles[seat]
      if (vpip===undefined || pfr===undefined) continue
      p.recent.push([vpip,pfr])
      if (p.recent.length>40) p.recent.shift()
      if (changed(p.recent)) {
        for (const [key,counts] of p.context) counts.forEach((n,i)=>population.get(key)[i]-=n)
        forecasts.delete(seat)
        profiles[seat]={...personal(),drifts:p.drifts+1}
        drifts++
      }
    }
    blind=bb
    last=sequence
    return true
  }

  function evidence(seat,metric,prior,position) {
    const [hits,n]=rates(profiles[seat],metric)
    let past=0,count=0
    for (const other of others) if (other!==seat) {
      const [h,k]=rates(profiles[other],metric)
      past+=h
      count+=k
    }
    const pooled=posterior(past,count,prior,24).mean
    const overall=posterior(hits,n,.5*prior+.5*pooled,12)
    const [h,k]=rates(profiles[seat],metric+'/'+position)
    const local=posterior(h,k,overall.mean,24)
    // Do not count the position subset as independent extra evidence.
    const center=.7*overall.mean+.3*local.mean
    const width=2*overall.sd+Math.abs(center-overall.mean)
    return {n,at_position:k,low:center-width,high:center+width}
  }
  function summary() {
    return others.map(seat=>{
      const p=profiles[seat]
      return {seat,...Object.fromEntries(focus.slice(0,3).map(k=>[k,[...rates(p,k)]]))}
    }).filter(s=>s.vpip[1]>0)
  }
  function stats() {
    const normalized=({population,personal,...data})=>({...data,population:results(population),personal:results(personal)})
    return {hands:last,drifts,profiles:summary(),prediction:normalized(total),
      calibration:bins.map(({n,confidence,hits})=>({n,confidence:n?confidence/n:null,accuracy:n?hits/n:null})),
      summary_prediction:{numeric:results(paired.numeric),with_summary:results(paired.with_summary)},
      periods:Object.fromEntries(Object.entries(periods).map(([k,p])=>[k,normalized(p)]))}
  }
  return {stats,observe,evidence,summary,
    checkHand(sequence,bb) {
      check(sequence===last+1,'out of sequence')
      check(!blind || blind===bb,'changed blind')
      blind=bb
    },
    note(sequence,{weight,changed,reason}) {
      const p=periods[keyOf(sequence)]
      p.decisions++
      p.adjusted+=Number(weight>0)
      p.changed+=Number(!!changed)
      if (reason) p.reasons[reason]=(p.reasons[reason]??0)+1
    },
    forecast:(seat,p)=>forecasts.set(seat,{p,after:last+1}),
    forecasts:()=>Array.from(forecasts,([seat,{p}])=>({seat,fcr:p.map(v=>Math.round(1000*v)/1000)}))}
}
