// Descriptive scores on completed, matched blocks. Ledger replay and the
// decision to publish are separate from this synchronous aggregation.
import {blocks} from '../wpk9/run.mjs'
import {check,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const bb=6
const moving=['Swaps','Reverse','Wave']
const labels=['R',...moving]
const map=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const ratio=(x,n)=>n?x/n:null
const ordered=xs=>xs.sort((a,b)=>a-b)
const nonnegative=n=>Number.isSafeInteger(n)&&n>=0

// Ties, signs and leave-one-block-out directions are computed on integer
// chips. Equal denominators make this exact, even near zero BB/100.
function contrast(chips,handsPerBlock,t){
  const n=chips.length,net=sum(chips)
  const rate=x=>x*100/(bb*handsPerBlock)
  const diffs=chips.map(rate)
  const leave=n>1?chips.map(x=>net-x):[]
  const count=(xs,sign)=>xs.filter(x=>Math.sign(x)===sign).length
  return {...blockMean(diffs,t),diffs,
    wins:count(chips,1),losses:count(chips,-1),ties:count(chips,0),
    leaveOneOut:n>1?{
      min:rate(Math.min(...leave))/(n-1),max:rate(Math.max(...leave))/(n-1),
      positive:count(leave,1),negative:count(leave,-1),zero:count(leave,0),
      sameDirection:net!==0&&count(leave,Math.sign(net))===n
    }:null}
}

// Windows are individual sessions for descriptive tails and are pooled
// WITHIN their deck block for inference, including the three-way average.
function windowScore(rows,ids,base,length,t){
  const byBlock=map(ids,id=>rows.map(row=>sum(row[id])))
  const sessions=rows.length*rows[0][base].length
  const hands=sessions*length
  const arms=map(ids,id=>{
    const chips=ordered(rows.flatMap(row=>row[id]))
    check(chips.length===sessions,'unpaired window')
    // A full observation has mass 20 in the worst 5% tail. Include
    // exactly the needed fraction of the next observation at the cutoff.
    const whole=Math.floor(sessions/20),rem=sessions%20
    const tail=20*sum(chips.slice(0,whole))+(rem?rem*chips[whole]:0)
    return {sessions,hands,bb100:sum(byBlock[id])*100/(bb*hands),
      worstSessionBB:chips[0]/bb,es5LossBB:-tail/(bb*sessions)}
  })
  const delta=map(ids.filter(id=>id!==base),id=>{
    const chips=byBlock[id].map((x,b)=>x-byBlock[base][b])
    return contrast(chips,hands/rows.length,t)
  })
  return {arms,delta}
}

const traceCounts=['mixed','changed','raises','preRaises','pre','postRaises','post']
const searchCounts=['decisions','limited','timeouts','fallbacks']
function clock(){
  return {sessions:0,hands:0,times:[],weight:0,correction:0,
    ...map([...traceCounts,...searchCounts],()=>0)}
}
function collect(acc,r){
  const x=r.stats.adapters[(2+r.rot)%9].trace,d=r.search.decisions
  check(r.times.length===d&&r.times.every(nonnegative)&&searchCounts.every(k=>nonnegative(r.search[k])),
    'invalid timing data')
  check(traceCounts.every(k=>nonnegative(x[k]))&&x.mixed<=d&&x.changed<=d&&
    x.raises===x.preRaises+x.postRaises&&x.preRaises<=x.pre&&x.postRaises<=x.post&&x.pre+x.post<=d,
    'invalid hero counters')
  acc.sessions++
  acc.hands+=r.history.length
  for(const k of traceCounts)acc[k]+=x[k]
  for(const k of searchCounts)acc[k]+=r.search[k]
  for(const k of ['weight','correction']){
    check(Number.isFinite(x[k])&&x[k]>=0&&x[k]<=d+1e-6,'invalid '+k+' total')
    acc[k]+=x[k]
  }
  for(const us of r.times)acc.times.push(us)
}
function timing({times,...totals},budgetMs){
  ordered(times)
  const n=times.length
  const quantile=q=>n?times[Math.ceil(q*n)-1]/1000:null
  return {...totals,p50Ms:quantile(.50),p95Ms:quantile(.95),p99Ms:quantile(.99),maxMs:quantile(1),
    overBudget:times.filter(us=>us>budgetMs*1000).length,
    atLeast3000Ms:times.filter(us=>us>=3000000).length,
    meanWeight:ratio(totals.weight,n),meanWeightWhenMixed:ratio(totals.weight,totals.mixed),
    meanCorrection:ratio(totals.correction,n),mixedRate:ratio(totals.mixed,n),
    changedRate:ratio(totals.changed,n),raiseRate:ratio(totals.raises,n),
    preRaiseRate:ratio(totals.preRaises,totals.pre),postRaiseRate:ratio(totals.postRaises,totals.post)}
}

// Exposed separately for read-only in-memory arithmetic tests. The public
// score entry point uses the original block digests and structure checks.
export function summarize(c,source){
  const {hands,switch_at:cut,baseline:base}=c,ids=Object.keys(c.arms)
  check(base==='active'&&ids.includes(base)&&ids.length>1&&cut>=1&&cut<hands&&
    c.room_ids.length===1&&c.lineups.length===labels.length&&labels.every(l=>c.lineups.includes(l)),
    'unexpected hybrid design')
  // Zero-based half-open indices. The first changed hand is cut+1.
  const ranges={all:[0,hands],before:[0,cut],post:[cut,hands],
    first20:[cut,Math.min(hands,cut+20)],first50:[cut,Math.min(hands,cut+50)]}
  const scopes=Object.keys(ranges),clocks=map(ids,clock),data=[]
  // Retain only the session totals per requested window and decision
  // durations. The raw ledgers can be released after each iteration.
  for(const b of source){
    check(b.index===data.length&&b.panels.length===labels.length,'unexpected block sequence')
    const byName=Object.fromEntries(b.panels.map(p=>[p.label,p.results]))
    data.push(map(labels,l=>map(ids,id=>{
      const rows=byName[l][id]
      check(rows.length===c.rotations,'incomplete rotations')
      return rows.map(r=>{
        check(r.history.length===hands,'truncated session')
        collect(clocks[id],r)
        const prefix=[0]
        for(const [net] of r.history)prefix.push(prefix.at(-1)+net)
        return map(scopes,w=>prefix[ranges[w][1]]-prefix[ranges[w][0]])
      })
    })))
  }
  check(data.length>0&&data.length===c.blocks,'incomplete paired blocks')
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  function scope(groups,w){
    const rows=data.map(b=>map(ids,id=>groups.flatMap(g=>b[g][id].map(r=>r[w]))))
    const [lo,hi]=ranges[w]
    return windowScore(rows,ids,base,hi-lo,t)
  }
  return {all:scope(labels,'all'),post:scope(moving,'post'),
    panels:map(labels,g=>map(scopes,w=>scope([g],w))),
    timing:map(ids,id=>timing(clocks[id],c.budget_ms))}
}

export function score(dir,plan){
  return summarize(plan.config,blocks(dir,plan))
}
