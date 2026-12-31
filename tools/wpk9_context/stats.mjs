// Statistics over independent deck blocks. Each lineup and each arm within a
// block sees the same deal sequence. Never treat their hands as independent.
import {blocks} from '../wpk9/run.mjs'
import {check,sha,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const rate=(chips,n)=>n?100*chips/(6*n):null
const tests=6 // V1..V3 versus active, pooled multi and pooled post
const periods=['early','mid','late']

// This is computed at settlement from visible actions. History[6] alone
// misses all-ins and opponents who fold before hero gets a flop decision.
export function flopCount({saw_flop,actions},hero){
  if(!saw_flop)return 0
  let live=9
  for(const a of actions){
    if(a.street!==0)break
    if(a.action==='f'){
      if(a.seat===hero)return 0
      live--
    }
  }
  return live
}

// Independently recover the first street boundary in an already verified
// ledger, where actions carry no explicit street markers. At most one live
// stack can skip its turn if it has already paid the price. Ante-only and
// short all-in seats still contest the pot after their stack reaches zero.
export function ledgerFlop(q,hero){
  if(!q.board.length)return 0
  const remaining=q.stack.map(n=>n-(q.profile==='wpk9-each-1sb'?q.sb:q.bb))
  const paid=Array(9).fill(0)
  paid[(q.button+1)%9]=q.sb
  paid[(q.button+2)%9]=q.bb
  let active=remaining.filter((n,i)=>n>paid[i]).length
  let target=q.bb,folds=0,acted=0,live=9
  function pending(){
    for(let i=0;i<9;i++)if(!(folds>>i&1)&&paid[i]<remaining[i]&&
      (paid[i]<target||(!(acted>>i&1)&&active>1)))return true
    return false
  }
  for(const [seat,move] of q.actions){
    if(!pending())break
    acted|=1<<seat
    if(move==='f'){
      if(seat===hero)return 0
      folds|=1<<seat
      active--;live--
    }else{
      if(move[0]==='r')target=Number(move.slice(1))
      paid[seat]=Math.min(target,remaining[seat])
      if(paid[seat]===remaining[seat])active--
    }
  }
  check(!pending()&&live>=2,'invalid preflop boundary')
  return live
}

function contrast(diffs,adjust){
  const n=diffs.length
  const estimate=p=>blockMean(diffs,n>1?critical(n-1,p):null)
  const total=sum(diffs)
  const deleted=n<2?[]:diffs.map(v=>(total-v)/(n-1))
  return {...estimate(.025),diffs,
    ...(adjust?{simultaneous95:estimate(.025/tests)}:{}),
    wins:diffs.filter(v=>v>0).length,losses:diffs.filter(v=>v<0).length,ties:diffs.filter(v=>!v).length,
    leaveOneOut:n<2?null:{min:Math.min(...deleted),max:Math.max(...deleted)}}
}
function tail(nets){
  const sorted=nets.slice().sort((a,b)=>a-b)
  const n=sorted.length,k=Math.floor(n/20)
  const tail=20*sum(sorted.slice(0,k))+(n%20)*sorted[k]
  return {worstSessionBB:sorted[0]/6,es5LossBB:-tail/(6*n)}
}

function score(rows,ids,base,adjust){
  const sessions=rows.flat(),n=rows.length,hands=sum(sessions.map(r=>r.hands))
  const size=hands/n
  check(size>0&&rows.every(row=>sum(row.map(r=>r.hands))===size),'unequal paired blocks')
  const arms=by(ids,id=>{
    const nets=sessions.map(r=>r.arms[id].chips)
    const included=sum(sessions.map(r=>r.arms[id].included))
    const chips=sum(nets)
    return {sessions:sessions.length,hands,included,chips,bb100:rate(chips,hands),
      perIncluded100:rate(chips,included),...tail(nets)}
  })
  function compare(id,against,primary){
    const diffs=rows.map(row=>rate(sum(row.map(r=>r.arms[id].chips-r.arms[against].chips)),size))
    const d=contrast(diffs,primary)
    check(Math.abs(d.mean-arms[id].bb100+arms[against].bb100)<1e-7,'unpaired contrast')
    return d
  }
  const delta=by(ids.filter(id=>id!==base),id=>compare(id,base,adjust&&['v1','v2','v3'].includes(id)))
  const result={blocks:n,arms,delta}
  if(arms.v3&&arms.v2)result.v3MinusV2=compare('v3','v2',false)
  if(sessions[0].overlap)for(const [id,d] of Object.entries(delta)){
    // This reports entry/exit effects without conditioning the primary
    // comparison on either arm's choice of which flops to play.
    d.overlap=by(['both','candidateOnly','baselineOnly'],k=>{
      const count=sum(sessions.map(r=>r.overlap[id][k].n))
      const chips=sum(sessions.map(r=>r.overlap[id][k].chips))
      return {count,chips,bb100:rate(chips,hands)}
    })
    const o=d.overlap
    check(o.both.count+o.candidateOnly.count===arms[id].included&&
      o.both.count+o.baselineOnly.count===arms[base].included&&
      sum(Object.values(o).map(x=>x.chips))===arms[id].chips-arms[base].chips,'multiway decomposition')
  }
  return result
}

function segment(data,ids,base,start,end,multi=false){
  const arms=by(ids,()=>({included:0,chips:0}))
  const challengers=ids.filter(id=>id!==base)
  const overlap=multi?by(challengers,()=>by(['both','candidateOnly','baselineOnly'],()=>({n:0,chips:0}))):null
  for(let i=start;i<end;i++){
    for(const id of ids){
      const r=data[id][i]
      if(multi&&r.live<3)continue
      arms[id].included++
      arms[id].chips+=r.chips
    }
    if(multi)for(const id of challengers){
      const a=data[id][i],b=data[base][i],has=a.live>=3,was=b.live>=3
      if(!has&&!was)continue
      const slot=overlap[id][has?(was?'both':'candidateOnly'):'baselineOnly']
      slot.n++
      slot.chips+=(has?a.chips:0)-(was?b.chips:0)
    }
  }
  return {arms,hands:end-start,overlap}
}

function latency(times,budget){
  times.sort((a,b)=>a-b)
  const n=times.length
  const q=p=>n?times[Math.ceil(p*n)-1]/1000:null
  return {decisions:n,p50Ms:q(.5),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1),
    overBudget:times.filter(t=>t>budget*1000).length,atLeast3000Ms:times.filter(t=>t>=3000000).length}
}

function inspect(row,c,summary,changed){
  const hero=(2+row.rot)%9,observer=row.stats.adapters[hero]
  check(row.ledger.length===c.hands&&row.history.length===c.hands&&
    observer.flopLive.length===c.hands&&observer.hands===c.hands,'incomplete session evidence')
  const {timing,trace,account}=summary
  let j=0
  const data=row.ledger.map(({request:q,net,fee,turns},i)=>{
    const live=ledgerFlop(q,hero),chips=net[hero]
    check(live===observer.flopLive[i],'observer and ledger disagree on flop')
    check(q.bb===6&&net.length===9&&sum(net)+fee===0&&chips===row.history[i][0]&&
      fee===row.history[i][1],'settlement mismatch')
    for(let k=0;k<9;k++)account.netChips[k]+=net[(hero+k)%9]
    account.tableFeeChips+=fee
    account.flopLive[live]++
    let acted=false
    for(const t of turns){
      const time=row.times[j++]
      check(Number.isSafeInteger(time)&&time>=0,'bad timing')
      timing.all.push(time)
      if(changed&&i>=c.switch_at)timing.post.push(time)
      if(t.street!=='pre'){
        check(t.live<=live&&t.live>=2,'unexpected postflop decision')
        if(t.live>=3){timing.multi.push(time);acted=true}
      }
    }
    if(acted)account.multiwayHandsWithDecision++
    return {live,chips}
  })
  check(j===row.times.length&&j===row.search.decisions&&j===observer.decisions&&
    sum(data.map(r=>r.chips))===row.chips,'inconsistent session totals')
  for(const k of ['limited','timeouts','fallbacks'])summary[k]+=row.search[k]
  for(const [k,v] of Object.entries(observer.trace??{}))if(Number.isFinite(v))trace[k]=(trace[k]??0)+v
  return data
}

// The caller first invokes verifyLedger() to validate the deck, room,
// legality, balances, fees, exposure and all showdown results.
export function summarize(dir,plan,verified,auditRoutes){
  return summarizeBlocks(blocks(dir,plan),plan,verified,auditRoutes)
}

export function summarizeBlocks(source,plan,verified,auditRoutes){
  const c=plan.config,base=c.baseline,ids=Object.keys(c.arms),labels=c.lineups
  const fixed=labels.filter(label=>label==='Stable'),changed=labels.filter(label=>label!=='Stable')
  const start=c.switch_at,end=c.hands
  check(changed.length>0&&start<end&&c.rotations===1&&c.room_ids.length===1,'unsupported panel design')
  const times=by(ids,()=>({timing:{all:[],post:[],multi:[]},limited:0,timeouts:0,fallbacks:0,trace:{},
    account:{netChips:Array(9).fill(0),tableFeeChips:0,flopLive:Array(10).fill(0),multiwayHandsWithDecision:0}}))
  const rows=[],digests=[]
  const cuts=[start,Math.min(start+50,end),Math.min(start+150,end),end]
  const windows=periods.filter((_,k)=>cuts[k+1]>cuts[k])
  for(const b of source){
    auditRoutes?.(b,plan)
    check(b.index===rows.length&&b.panels.length===labels.length,'out of order')
    digests.push(sha(b))
    const row={}
    for(const p of b.panels){
      const change=changed.includes(p.label)
      check(labels.includes(p.label)&&!row[p.label],'unmatched panel')
      const data=by(ids,id=>inspect(p.results[id][0],c,times[id],change))
      const part=(a,b,m)=>segment(data,ids,base,a,b,m)
      const r=row[p.label]={all:part(0,end),multi:part(0,end,true)}
      if(change){
        r.post=part(start,end)
        r.postMulti=part(start,end,true)
        for(const [k,key] of windows.entries())r[key]=part(cuts[k],cuts[k+1])
      }
    }
    rows.push(row)
  }
  check(rows.length===c.blocks&&verified===c.blocks*end*ids.length*labels.length,'incomplete trial')
  const metric=(groups,key,adjust=false)=>score(rows.map(r=>groups.map(l=>r[l][key])),ids,base,adjust)
  const pool=(groups,postGroups,primary=false)=>({
    all:metric(groups,'all'),multi:metric(groups,'multi',primary),
    ...(postGroups.length?{post:metric(postGroups,'post',primary),postMulti:metric(postGroups,'postMulti'),
      windows:by(windows,k=>metric(postGroups,k))}:{})})
  const scores=pool(labels,changed,true)
  scores.panels=by(labels,l=>pool([l],changed.includes(l)?[l]:[]))
  if(fixed.length)scores.stable=scores.panels.Stable.all
  scores.timing=by(ids,id=>{
    const {timing,...stats}=times[id]
    const {netChips,tableFeeChips,flopLive}=stats.account
    check(netChips[0]===scores.all.arms[id].chips&&sum(netChips)===-tableFeeChips&&
      sum(flopLive.slice(3))===scores.multi.arms[id].included,'inconsistent multiway ledger')
    return {...latency(timing.all,c.budget_ms),...stats}
  })
  scores.postTiming=by(ids,id=>latency(times[id].timing.post,c.budget_ms))
  scores.multiTiming=by(ids,id=>latency(times[id].timing.multi,c.budget_ms))
  return {planHash:sha(plan),verified,digests,scores}
}
