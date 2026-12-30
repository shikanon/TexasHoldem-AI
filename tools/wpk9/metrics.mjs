import {rate,critical,blockMean} from '../wepoker9_rating.mjs'
import {check,sha,sum,line,llms} from './config.mjs'
import {blocks} from './run.mjs'
const ratio=(a,b)=>b?a/b:null
const median=xs=>(xs[(xs.length-1)>>1]+xs[xs.length>>1])/2
const compare=(a,b)=>a-b
function tally(to,from) {
  for(const [k,v] of Object.entries(from)){
    if(typeof v==='number')to[k]=(to[k]??0)+v
    else if(v&&typeof v==='object'&&!Array.isArray(v))tally(to[k]??={},v)
  }
}
// Observer identities move with the rotation. Combine like policies, using
// sample counts for each proper score, never adding percentiles or seat IDs.
function observer(out,record,hero) {
  const {kind,max_weight,decision_ms,request_ms,prediction,summary_prediction,
    reasons,signals,actions,periods,calibration}=record
  const o=out[(hero?'hero/':'opponent/')+kind]??={}
  for(const k of ['calls','summary_calls','decisions','adjusted','changed','repairs','fallbacks','timeouts',
    'raw_invalid','raw_moves','executed_invalid','prompt_tokens','completion_tokens','usage_missing',
    'accounted_usd','audit_errors','hands','drifts'])if(record[k]!=null)o[k]=(o[k]??0)+record[k]
  for(const [k,v] of Object.entries({max_weight,decision_ms:decision_ms?.max,request_ms:request_ms?.max}))
    if(v!=null)o[k]=Math.max(o[k]??0,v)
  tally(o,{reasons,signals,actions})
  function merge(m,k,s) {
    if(!s?.n)return
    const dst=m[k]??={n:0}
    for(const key of ['brier','log_loss','confidence','accuracy'])if(s[key]!=null)
      dst[key]=((dst[key]??0)*dst.n+s[key]*s.n)/(dst.n+s.n)
    dst.n+=s.n
  }
  for(const [k,s] of Object.entries({...prediction,...summary_prediction}))merge(o,k,s)
  for(const [k,s] of Object.entries(periods??{})){
    const dst=(o.periods??={})[k]??={}
    const {population,personal,...counters}=s
    tally(dst,counters)
    merge(dst,'personal',personal);merge(dst,'population',population)
  }
  calibration?.forEach((s,i)=>merge(o.calibration??={},i,s))
}
function empty() {
  return {hands:0,chips:0,positive:0,showdowns:0,won:0,split:0,fees:0,direct:0,feeHands:0,burned:0,
    rebuys:0,topup:0,drawdown:0,ended:0,profiles:{},search:{decisions:0,fallbacks:0,timeouts:0,limited:0},
    segments:{},times:new Map(),windows:[],byBlock:[]}
}
function consume(o,r,c) {
  const {history,search}=r
  o.hands+=history.length
  o.ended+=Number(history.length!==c.hands)
  o.chips+=r.chips
  o.fees+=r.fees
  const {adapters,...counts}=r.stats
  tally(o.profiles,counts)
  for(const row of Object.values(adapters??{}))observer(o.profiles.adapters??={},row,row.seat===(r.rot+2)%9)
  for(const k in o.search)o.search[k]+=search[k]
  for(const t of r.times)o.times.set(t,(o.times.get(t)??0)+1)
  let net=0,peak=0
  for(const [idx,[chips,fee,direct,pot,pos,path,post,sd,topup,pots,stack,fall]] of history.entries()){
    o.rebuys+=Number(topup>0);o.topup+=topup;o.positive+=Number(chips>0)
    o.direct+=direct;o.feeHands+=Number(fee>0);o.burned+=Number(pot===fee&&fee>0)
    o.showdowns+=Number(!!sd);o.won+=Number(sd===1);o.split+=Number(sd===2)
    net+=chips;peak=Math.max(peak,net);o.drawdown=Math.max(o.drawdown,peak-net)
    const segments=[pos,path,post===0?'no_post':post===2?'heads_up':post<=4?'3_to_4':'5_plus',
      pots>1?'side_pots':'main_only',stack<300?'short':stack>900?'deep':'middle',
      pot<90?'<90':pot<=110?'90..110':'>110',fall?'with_fallback':'without_fallback',
      idx<50?'first50':idx<100?'next50':'after100',idx<c.switch_at?'before_switch':'after_switch']
    if(post>=3)segments.push('multiway')
    for(const label of segments) {
      const v=o.segments[label]??={n:0,chips:0}
      v.n++;v.chips+=chips
    }
    if((idx+1)%100===0){
      o.windows.push(sum(history.slice(idx-99,idx+1).map(x=>x[0]))/6)
    }
  }
}
function finish(o) {
  const {hands:n,positive,fees,direct,showdowns,won,split,drawdown,topup,windows,times,byBlock,...summary}=o
  const q=p=>{
    let left=Math.ceil(p*o.search.decisions)
    for(const [us,count] of [...times].sort(([a],[b])=>a-b)) if((left-=count)<=0)return us/1000
    return null
  }
  windows.sort(compare)
  for(const d of Object.values(o.segments)){
    d.frequency=d.n/n;d.bb100=d.chips*100/(6*d.n);d.contribution=d.chips*100/(6*n)
  }
  return {...summary,hands:n,bb100:o.chips*100/(6*n),handWin:positive/n,showdowns,won,split,
    showdownWin:ratio(won,showdowns),showdownSplit:ratio(split,showdowns),
    tableFeePerSeat:fees*100/(6*9*n),feeImpact:direct*100/(6*n),maxDrawdownBB:drawdown/6,topupBB:topup/6,
    latencyMs:{p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)},
    windows:windows.length,profit100:ratio(windows.filter(x=>x>0).length,windows.length),
    median100:windows.length?median(windows):null}
}

// Fractional bottom 5% ES. Draw whole blocks with replacement. Retain all
// rotations of each drawn block. The two tails are independently re-ranked.
export function bootstrapTail(rows,id,baseline,count,alpha,seed) {
  if(rows.length<40)return null
  const n=rows.length, weights=new Uint32Array(n)
  function flatten(k) {
    return rows.flatMap(({scores},b)=>scores[k].map(x=>[x,b])).sort(([x],[y])=>x-y)
  }
  const left=flatten(id),right=flatten(baseline)
  const loss=ordered=>{
    let remain=ordered.length, v=0
    for(const [x,b] of ordered){
      const take=Math.min(remain,20*weights[b])
      v+=x*take
      remain-=take
      if(remain===0)break
    }
    return -v/(6*ordered.length)
  }
  let s=seed>>>0
  const random=()=>{
    s=(s+0x6D2B79F5)>>>0
    let t=Math.imul(s^(s>>>15),1|s)
    t^=t+Math.imul(t^(t>>>7),61|t)
    return ((t^(t>>>14))>>>0)/4294967296
  }
  weights.fill(1)
  const point=loss(left)-loss(right),sample=[]
  for(let i=0;i<count;i++){
    weights.fill(0)
    for(let j=0;j<n;j++)weights[Math.floor(random()*n)]++
    sample.push(loss(left)-loss(right))
  }
  sample.sort(compare)
  const enough=count*alpha>=5&&sample[0]!==sample.at(-1)
  return {point,count,alpha,lower:enough?sample[Math.floor(count*alpha)]:null,
    upper:enough?sample[Math.ceil(count*(1-alpha))-1]:null}
}

export function panelScores(c,rows,totals,comparisons) {
  const ids=Object.keys(c.arms),base=c.baseline
  const out={},complete=ids.every(k=>totals[k].ended===0)
  const adjusted=rows.length>1?critical(rows.length-1,.05/comparisons):null
  const t95=rows.length>1?critical(rows.length-1,.025):null
  const tail=complete&&c.hands===100?rate(rows,{...c,comparisons}).ratings:null
  const xs=Object.fromEntries(ids.map(k=>[k,rows.map(r=>sum(r.scores[k])*100/(6*c.hands*c.rotations))]))
  for(const id of ids){
    const values=xs[id],diff=values.map((x,i)=>x-xs[base][i])
    const counts=totals[id].byBlock
    const windows=counts.map((v,i)=>v-totals[base].byBlock[i])
    const count=c.phase==='holdout'?Math.max(c.bootstrap,100*comparisons+1):c.bootstrap
    if(id!==base&&tail&&rows.length>=40)check(count<=1000000,'split the league into a smaller hypothesis family')
    const boot=id!==base&&tail?bootstrapTail(rows,id,base,count,.05/comparisons,c.seed):null
    if(boot)check(Math.abs(boot.point-tail[id].paired_es5.mean)<1e-7,'tail accounting mismatch')
    const delta=complete?blockMean(diff,t95):null
    out[id]={...finish(totals[id]),complete,
      absolute95:complete?blockMean(values,t95):null,delta95:delta,pairedBlocks:complete?diff:null,
      absolute:complete?blockMean(values,adjusted):null,delta:complete?blockMean(diff,adjusted):null,
      positiveBlocks:complete?diff.filter(x=>x>0).length:null,
      profitDelta95:complete&&c.hands===100?blockMean(windows,t95):null,
      es5:tail?.[id].es5??null,tailChange:tail?.[id].paired_es5??null,bootstrap:boot,
      blocksFor5:delta?.se>0?Math.ceil(((1.644854+.841621)*delta.se*Math.sqrt(rows.length)/5)**2):null}
  }
  return out
}

export function score(dir,plan,multiple=1) {
  const c=plan.config,ids=Object.keys(c.arms)
  const panels=[],commits=[]
  for(const room of c.room_ids)for(const label of c.lineups)panels.push({room,label,
    rows:[],totals:Object.fromEntries(ids.map(id=>[id,empty()]))})
  for(const b of blocks(dir,plan)){
    commits.push(sha(b))
    for(const [j,p] of b.panels.entries()){
      const cell=panels[j],row={block:b.index,scores:{}}
      for(const id of ids){
        const rs=p.results[id]
        row.scores[id]=rs.map(r=>r.chips)
        for(const r of rs)consume(cell.totals[id],r,c)
        cell.totals[id].byBlock.push(rs.filter(x=>x.chips>0).length/rs.length)
      }
      cell.rows.push(row)
    }
  }
  check(Number.isSafeInteger(multiple)&&multiple>=1,'invalid multiplicity')
  const comparisons=2*c.lineups.length*c.room_ids.length*(ids.length-1)*3*multiple
  const report={format:'wpk9-results-v1',plan:sha(plan),records:sha(commits),multiple,comparisons,config:c,
    panels:panels.map(({room,label,rows,totals})=>({room,label,arms:panelScores(c,rows,totals,comparisons)}))}
  report.replayed=sum(report.panels.flatMap(p=>Object.values(p.arms).map(r=>r.hands)))
  return report
}

function ceiling(estimate,max) {
  if(estimate?.upper==null)return null
  return estimate.upper<=max?true:estimate.lower>max?false:null
}
function floor(estimate,min) {
  if(estimate?.lower==null)return null
  return estimate.lower>min?true:estimate.upper<=min?false:null
}
export function gates(checks) {
  const a=Object.values(checks)
  return a.includes(false)?'reject':a.includes(null)?'insufficient':'pass'
}

// A pilot is evidence, never authority to promote. Formal promotion is
// evaluated room by room. Extra lineups cannot buy off a failed strong table.
export function assess(report,id,room) {
  const c=report.config
  check(id!==c.baseline&&Object.hasOwn(c.arms,id)&&c.room_ids.includes(room),'unknown challenger or room')
  const pp=report.panels.filter(p=>p.room===room),target=pp.find(p=>p.label===c.primary).arms[id]
  const checks={blind:c.phase==='holdout'&&c.rotations===9&&c.hands===100&&c.balance==='carry'&&
    c.blocks>=c.require_blocks&&Object.keys(c.arms).length===2&&c.jobs===1?true:null,
    controls:c.strong.length?true:null,improved:floor(target.delta,0)}
  for(const {label,arms} of pp){
    const r=arms[id],b=arms[c.baseline]
    checks['baseline/'+label]=b.complete&&b.search.decisions>0?
      b.search.timeouts===0&&b.latencyMs.max!=null&&b.latencyMs.max<3000&&b.search.fallbacks/b.search.decisions<=c.max_fallback:null
    if(c.strong.includes(label))checks['strong/'+label]=floor(r.delta,-2)
    checks['tail/'+label]=gates({jack:ceiling(r.tailChange,5),resample:ceiling(r.bootstrap,5)})==='pass'?true:
      [ceiling(r.tailChange,5),ceiling(r.bootstrap,5)].includes(false)?false:null
    checks['timing/'+label]=r.latencyMs.max===null?null:r.latencyMs.max<3000&&r.search.timeouts===0
    checks['coverage/'+label]=r.complete&&r.search.decisions>0?r.search.fallbacks/r.search.decisions<=c.max_fallback:null
    if(line(c,label).some(x=>llms.includes(x)))checks['external/'+label]=null
  }
  return {id,room,checks,result:gates(checks),positiveNet:floor(target.absolute,0)}
}
