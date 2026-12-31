// Forecasts only. Neither predictor sees the scenario, change times,
// reference probabilities, opponent categories, or the next public line.
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {root,check,hashFile,read,sha,sum} from '../wpk9/config.mjs'
import {others,layout} from '../wpk9/opponents.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {Book} from './model.mjs'
import {AdaptiveBook} from './adaptive.mjs'
import {handEvents} from './events.mjs'

const out=join(root,'reports/wpk9-adaptive-eval.json')
const judge=join(root,'build/wpk2_public')
const settings={
  seed:783291047,replicates:96,length:400,target:3,low:[.09,.20],high:[.33,.58],
  raiseGivenEntry:[.35,.75],showdownGivenLimp:.40,initialHigh:.5,
  abruptStart:[91,281],gradualStart:[101,211],gradualDuration:[80,116],
  rapidStart:[71,113],rapidDwell:[20,44],responseWindow:20,
  matureFirst:101,evidenceThreshold:.01,directionBand:.02
}
const scenarios=['stable','abrupt','gradual','rapid','neutral']
const arms=['prior','book','adaptive'],models=arms.slice(1)
const keys=(list,f)=>Object.fromEntries(list.map(k=>[k,f(k)]))
const avg=xs=>sum(xs)/xs.length
const digest=()=>keys(['adaptive_eval.mjs','model.mjs','adaptive.mjs','adaptive_priors.json','events.mjs',
  '../wepoker9_roster.mjs','../wepoker9_stats.mjs','../wpk9_session/controller.mjs',
  '../wpk9_session/public.cpp','../wpk9/config.mjs','../wpk9/opponents.mjs','../wepoker9_rating.mjs'],
  file=>hashFile(join(import.meta.dirname,file)))
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const uniform=(r,[a,b])=>a+r()*(b-a)
const integer=(r,[a,b])=>a+Math.floor(r()*(b-a+1))

// One reproducible stream per subject and purpose. Schedule and realized
// actions are independent of which forecasts are evaluated.
function stream(...tags){
  let s=parseInt(sha([settings.seed,...tags]).slice(0,8),16)
  return ()=>{
    s=(s+0x6d2b79f5)>>>0
    let x=Math.imul(s^(s>>>15),s|1)
    x^=x+Math.imul(x^(x>>>7),x|61)
    return ((x^(x>>>14))>>>0)/4294967296
  }
}
function schedule(kind,index,prior){
  const c=settings,r=stream(kind,index,'schedule')
  const [low,high]=[uniform(r,c.low),uniform(r,c.high)]
  const raise=uniform(r,c.raiseGivenEntry)
  let [from,to]=r()<c.initialHigh?[high,low]:[low,high]
  const ps=Array(c.length).fill(kind==='neutral'?prior:from)
  // Times in the arrays are zero-based. A gradual event for measuring
  // directional response is aligned to the true crossing of the prior.
  if(kind==='gradual'){
    const start=integer(r,c.gradualStart)-1,len=integer(r,c.gradualDuration)
    for(let t=start;t<ps.length;t++)ps[t]=from+(to-from)*Math.min(1,(t-start+1)/len)
  }else if(kind==='abrupt'||kind==='rapid'){
    let t=integer(r,kind==='abrupt'?c.abruptStart:c.rapidStart)-1
    while(t+c.responseWindow<=ps.length){
      ps.fill(to,t)
      if(kind==='abrupt')break
      const temp=from;from=to;to=temp
      t+=integer(r,c.rapidDwell)
    }
  }
  const turns=[]
  for(let i=1;i<ps.length;i++)if((ps[i]>prior)!==(ps[i-1]>prior))turns.push(i)
  check(turns.every((t,j)=>t>=10&&t+c.responseWindow<=ps.length&&
    (!j||t-turns[j-1]>=c.responseWindow)),'overlapping reaction windows')
  return {ps,raise,turns}
}

function settle(lines){
  const input=lines.map(({button,stack,actions},i)=>
    JSON.stringify({op:'complete',button,stack,actions,request_id:i+1})).join('\n')+'\n'
  const result=execFileSync(judge,[],{input,env:{},timeout:15000,encoding:'utf8',maxBuffer:8*1024*1024})
  const rows=result.trim().split('\n')
  check(rows.length===lines.length,'incomplete public replay')
  return rows.map((line,i)=>{
    const {button,bb,actions,live,saw_flop,request_id}=JSON.parse(line)
    check(request_id===i+1&&bb===6&&Array.isArray(actions),'referee rejected public hand')
    return {button,bb,actions,live,saw_flop}
  })
}
function templates(){
  // UTG folds or opens uncontested, or limps and faces a flop bet or
  // checks through against the BB. This is not a poker profit simulator.
  const folds=[4,5,6,7,8,0,1].map(i=>[i,'f'])
  const limp=[[3,'c'],...folds,[2,'x']]
  const actions=[
    [[3,'f'],...folds],[[3,'r18'],...folds,[2,'f']],
    [...limp,[2,'r12'],[3,'f']],
    [...limp,[2,'x'],[3,'x'],[2,'x'],[3,'x'],[2,'x'],[3,'x']]
  ]
  const facts=settle(actions.map(x=>({button:0,stack:Array(9).fill(600),actions:x})))
  for(const [i,row] of facts.entries()){
    const [n,y]=handEvents(row)[settings.target].counts.vpip
    check(n===1&&y===Number(i!==0),'wrong synthetic VPIP target')
  }
  return facts
}

function forecast(profile,adaptive){
  const {mean,weight}=profile.metrics.vpip
  check(mean>0&&mean<1&&unit(weight)&&unit(profile.trust),'invalid forecast')
  const row={p:mean,weight,trust:profile.trust}
  if(adaptive){
    const {stable,slow,fast}=profile.speeds
    check([stable,slow,fast,profile.change].every(unit)&&Math.abs(stable+slow+fast-1)<1e-6,
      'invalid speed posterior')
    Object.assign(row,{stable,slow,fast,change:profile.change})
  }
  return row
}
function observers(){
  const book=new Book(),adaptive=new AdaptiveBook()
  return (hand,roster)=>{
    const a=book.begin({hand,roster}),b=adaptive.begin({hand,roster})
    return {
      predict:i=>({book:forecast(a.profile(i),false),adaptive:forecast(b.profile(i),true)}),
      commit:facts=>{
        const receipt={...facts,sequence:hand}
        a.commit(receipt)
        b.commit(receipt)
      }
    }
  }
}
const row=()=>({events:0,hits:0,brier:keys(arms,()=>0),logLoss:keys(arms,()=>0),
  signals:keys(models,()=>({weight:0,trust:0,active:0,wrong:0,wrongWeight:0,wrongDirection:0})),
  speed:{stable:0,slow:0,fast:0,change:0}})
function record(r,prior,forecasts,y,truth=null){
  r.events++
  r.hits+=y
  for(const arm of arms){
    const p=arm==='prior'?prior:forecasts[arm].p
    r.brier[arm]+=(p-y)**2
    r.logLoss[arm]-=y?Math.log(p):Math.log1p(-p)
    if(arm==='prior')continue
    const {weight,trust}=forecasts[arm],s=r.signals[arm]
    s.weight+=weight
    s.trust+=trust
    const active=weight>=settings.evidenceThreshold
    s.active+=Number(active)
    if(truth!==null&&(p-prior)*(truth-prior)<=0){
      s.wrong+=Number(active)
      s.wrongWeight+=weight
      s.wrongDirection+=Number(Math.abs(p-prior)>settings.directionBand)
    }
  }
  for(const k of Object.keys(r.speed))r.speed[k]+=forecasts.adaptive[k]
}
const cutoff=new Map()
function interval(xs){
  if(!cutoff.has(xs.length))cutoff.set(xs.length,critical(xs.length-1,.025))
  return blockMean(xs,cutoff.get(xs.length))
}
function summarize(rows,known=true){
  check(rows.length>=2&&rows.every(x=>x.events>0),'missing eligible events')
  function losses(metric){
    const v=keys(arms,k=>rows.map(x=>x[metric][k]/x.events))
    const diff=k=>interval(v.adaptive.map((a,i)=>a-v[k][i]))
    return {...keys(arms,k=>avg(v[k])),adaptiveMinusBook:diff('book'),adaptiveMinusPrior:diff('prior')}
  }
  const fields=['weight','trust','active',...(known?['wrong','wrongWeight','wrongDirection']:[])]
  const signals=keys(models,k=>keys(fields,f=>avg(rows.map(r=>r.signals[k][f]/r.events))))
  const speed=keys(Object.keys(rows[0].speed),k=>avg(rows.map(r=>r.speed[k]/r.events)))
  return {blocks:rows.length,events:sum(rows.map(x=>x.events)),hits:sum(rows.map(x=>x.hits)),
    brier:losses('brier'),logLoss:losses('logLoss'),signals,speed}
}

// First pair of consecutive forecasts on the new side of the prior,
// with an optional minimum evidence weight. Time zero is the pre-action
// forecast for the first changed hand. A miss costs the full window.
function delay(seq,start,direction,prior,arm,weighted){
  let last=false
  for(let t=0;t<settings.responseWindow;t++){
    const {p,weight}=seq[start+t][arm]
    const ok=direction*(p-prior)>settings.directionBand&&
      (!weighted||weight>=settings.evidenceThreshold)
    if(last&&ok)return t
    last=ok
  }
  return settings.responseWindow
}
function trial(kind,index,prior,lines){
  const {ps,raise,turns}=schedule(kind,index,prior)
  const next=observers(),roster=Array(9).fill(null)
  roster[settings.target]='target'
  const uniformDraw=stream(kind,index,'actions'),seq=[],draws=[]
  const scores={all:row(),mature:row()}
  for(let t=0;t<ps.length;t++){
    const table=next(t+1,roster),pred=table.predict(settings.target)
    const y=Number(uniformDraw()<ps[t])
    const move=!y?0:uniformDraw()<raise?1:uniformDraw()<settings.showdownGivenLimp?3:2
    record(scores.all,prior,pred,y,ps[t])
    if(t+1>=settings.matureFirst)record(scores.mature,prior,pred,y,ps[t])
    seq.push(pred);draws.push(move)
    table.commit(lines[move])
  }
  const delays=[]
  if(turns.length){
    scores.before=row();scores.first10=row();scores.next10=row()
    for(const t of turns){
      const direction=Math.sign(ps[t]-prior)
      for(let i=t-10;i<t+20;i++){
        const section=i<t?'before':i<t+10?'first10':'next10'
        record(scores[section],prior,seq[i],Number(draws[i]!==0),ps[i])
      }
      delays.push(keys(models,k=>({
        direction:delay(seq,t,direction,prior,k,false),
        evidence:delay(seq,t,direction,prior,k,true)
      })))
    }
  }
  return {scores,delays,trace:sha({ps,raise,draws})}
}
function response(rows){
  const transitions=sum(rows.map(x=>x.delays.length))
  if(!transitions)return null
  check(rows.every(x=>x.delays.length>0),'no transitions')
  const summary=keys(['direction','evidence'],field=>{
    const per=keys(models,k=>rows.map(r=>r.delays.map(d=>d[k][field])))
    const means=keys(models,k=>per[k].map(avg))
    const within=(k,n)=>avg(per[k].map(ds=>avg(ds.map(t=>Number(t<n)))))
    const stats=keys(models,k=>({cappedDelay:avg(means[k]),by10:within(k,10),by20:within(k,20)}))
    return {...stats,adaptiveMinusBook:interval(means.adaptive.map((x,i)=>x-means.book[i]))}
  })
  return {transitions,...summary}
}
function synthetic(prior){
  const lines=templates()
  const trials=keys(scenarios,k=>Array.from({length:settings.replicates},(_,i)=>trial(k,i,prior,lines)))
  const groups=keys(scenarios,k=>{
    const rows=trials[k],names=Object.keys(rows[0].scores)
    return {...keys(names,w=>summarize(rows.map(r=>r.scores[w]))),response:response(rows)}
  })
  // Each replicate combines one independent sequence from each non-null
  // scenario. All 400 hands are used, including the initial warm-up.
  const macro=Array.from({length:settings.replicates},(_,i)=>{
    const pooled=row()
    for(const k of scenarios)if(k!=='neutral'){
      const part=trials[k][i].scores.all
      pooled.events+=part.events
      pooled.hits+=part.hits
      for(const loss of ['brier','logLoss'])for(const arm of arms)pooled[loss][arm]+=part[loss][arm]
    }
    return pooled
  })
  const {blocks,events,brier,logLoss}=summarize(macro)
  return {groups,macro:{blocks,events,brier,logLoss},templateDigest:sha(lines),
    sequenceDigest:sha(scenarios.map(k=>trials[k].map(x=>x.trace)))}
}

// Repeat the old shift diagnostic at precisely its original scope. It is
// already known data. Keep it out of the independent synthetic comparison.
const strata=['switch','stable']
const windows={pre:[1,50],post:[51,100],first10:[51,60],next10:[61,70],last30:[71,100]}
function rescore(panel,prior){
  const sessions=panel.results.origin.filter(r=>r.rot===0)
  check(sessions.length===1&&sessions[0].ledger.length===100,'wrong origin rotation')
  const lines=settle(sessions[0].ledger.map(({request:{op,button,stack,actions,sb,bb}})=>{
    check(op==='settle'&&sb===3&&bb===6,'unexpected hand')
    return {button,stack,actions}
  }))
  const scores=keys(strata,()=>keys(Object.keys(windows),row))
  const next=observers(),roster=Array.from({length:9},(_,i)=>others.includes(i)?'observer-local-'+i:null)
  for(const [t,facts] of lines.entries()){
    const hand=t+1,table=next(hand,roster)
    const predictions=keys(others,i=>table.predict(i))
    const events=handEvents(facts)
    for(const i of others){
      const [n,y]=events[i].counts.vpip
      check((n===0||n===1)&&(y===0||y===1)&&y<=n,'invalid VPIP event')
      if(!n)continue
      const group=panel.roster.byId[i]==='switch'?'switch':'stable'
      for(const [w,[first,last]] of Object.entries(windows))
        if(hand>=first&&hand<=last)record(scores[group][w],prior,predictions[i],y)
    }
    table.commit(facts)
  }
  return scores
}
function reused(prior){
  const dir=join(root,'.local/wpk2/poolExam'),version=join(root,'versions/wpk9-v2'),file='pool/exam.json'
  const archiveHash=readFileSync(join(version,'SHA256SUMS'),'utf8').split(/\r?\n/)
    .find(line=>line.endsWith('  '+file))?.slice(0,64)
  check(hashFile(join(version,file))===archiveHash,'unverified previous archive')
  const archive=read(join(version,file)),plan=read(join(dir,'plan.json')),c=plan.config
  const previous=read(join(root,'reports/wpk9-bayes-shift.json'))
  check(archive.key==='exam'&&archive.replayed===archive.verified&&archive.plan===sha(plan)&&
    sha(archive)===sha(read(join(dir,'result.json')))&&sha(c)===sha(archive.config)&&
    previous.archive===archiveHash&&previous.plan===archive.plan&&previous.records===archive.records&&
    c.phase==='holdout'&&c.blocks===48&&c.hands===100&&c.switch_at===50&&c.rotations===9&&
    c.custom.Changing.join()==='switch,station,switch,lag,switch,squeeze,switch,tag',
    'different previous design')
  const hashes=[],blocks=[]
  for(let i=0;i<c.blocks;i++){
    const {hash,data}=read(join(dir,'block-'+i+'.json'))
    check(hash===sha(data)&&data.plan===archive.plan&&data.index===i,'unverified block '+i)
    hashes.push(hash)
    const panels=data.panels.filter(p=>p.label==='Changing'&&p.room===0)
    const order=layout(c.custom.Changing,i)
    check(panels.length===1&&others.every((s,j)=>panels[0].roster.byId[s]===order[j]),'wrong roster')
    blocks.push(rescore(panels[0],prior))
  }
  check(sha(hashes)===archive.records,'ledger mismatch')
  const results=keys(strata,g=>keys(Object.keys(windows),w=>{
    const value=summarize(blocks.map(b=>b[g][w]),false),old=previous.results[g][w]
    check(value.events===old.events&&value.hits===old.hits&&
      ['brier','logLoss'].every(l=>Math.abs(value[l].book-old[l].person)<1e-12&&
        Math.abs(value[l].prior-old[l].prior)<1e-12),'previous benchmark did not reproduce')
    return value
  }))
  return {label:'Previously seen simulator data. Exploratory diagnostic only.',
    source:'poolExam',archive:archiveHash,plan:archive.plan,records:archive.records,
    reference:sha(previous),lineup:'Changing',arm:'origin',rotation:0,blocks:48,hands:4800,
    groups:{switch:'4 seats play nit 1–50, maniac 51–100',stable:'station, lag, squeeze, tag'},
    windows,results}
}

const method={
  target:'Pre-hand VPIP forecast before observing any part of that hand. Same public actions and eligible events for all arms. Profiles reset between sequences only. No cards or winnings used.',
  arms:'prior uses a fixed development frequency. book and adaptive are the original Book and AdaptiveBook. Predictions do not receive schedules, labels or latent rates.',
  metric:'Mean squared probability error (Brier) and natural log loss. Lower is better. Negative loss differences favor AdaptiveBook.',
  uncertainty:'Normalize within each sequence or reused ledger block, then average equally. Paired two-sided 95% Student t intervals on block differences. Only the macro Brier contrast against Book is primary. All other comparisons exploratory and unadjusted.',
  aggregation:'One synthetic macro block averages four independent 400-hand paths of the same replicate index, one per non-neutral scenario. Includes warm-up. Neutral is a separate false-signal control.',
  generator:'Independent Mulberry32 streams, seeded from the first 32 bits of SHA256(JSON.stringify([seed,scenario,zeroBasedReplicate,purpose])). Purposes schedule and actions. Continuous uniform rates, inclusive discrete uniform hand times.',
  setting:'Synthetic single tracked UTG with button at seat 0, nine 600 stacks, blinds 3/6 and ante 3. Public referee validates four templates. Fold, open to 18 and win unopposed, or limp against BB and fold to 12 on flop or check through. Conditional raise probability sampled once per sequence.',
  schedule:'Start high or low with equal probability. Stable holds the initial rate, neutral holds the exact prior, abrupt jumps once, gradual linearly interpolates to the other rate, rapid alternates between the same two rates while full response windows fit.',
  windows:'all includes every hand. mature starts at matureFirst. before is the preceding ten, first10 and next10 the first and second ten from the first hand on the new side of the prior. For gradual this is the latent crossover. A rapid window may overlap the next before window.',
  response:'Require two consecutive pre-action forecasts beyond directionBand on the new side of the prior. Evidence also requires both VPIP weights >= evidenceThreshold. Delay counts observations since the change before the second qualifying forecast, capped at 20 for misses. by10 and by20 are fractions succeeding within those windows. Average transitions within a path first.',
  signals:'weight is mean VPIP evidence weight, trust is mean player trust, active is the fraction with weight >= evidenceThreshold. wrong is the fraction active and on the wrong side of the prior, wrongWeight is mean weight on that side counting all other hands as zero, wrongDirection uses directionBand without a weight test. In neutral any side counts as wrong. These are forecast diagnostics, not frequencies of action changes.',
  speed:'Mean pre-action AdaptiveBook posteriors for stable, slow and fast. change is the mean posterior that the previous observation began a new state.',
  limits:'Synthetic behavioral prediction only. Does not measure human play, profitability, exploitability or action quality. Reused multi-seat simulator records are excluded from the primary comparison.'
}
function run(){
  const code=digest(),workerDigest=hashFile(judge)
  const prior=new Book().begin({hand:1,roster:Array(9).fill(null)}).profile(0).metrics.vpip.prior
  check(prior===read(join(import.meta.dirname,'adaptive_priors.json')).metrics.vpip.mean,'unequal VPIP priors')
  const result={format:'wpk9-adaptive-eval-1',primary:'synthetic.macro.brier.adaptiveMinusBook',
    settings,prior,method,code,workerDigest,synthetic:synthetic(prior),reused:reused(prior)}
  check(sha(code)===sha(digest())&&workerDigest===hashFile(judge),'code changed during scoring')
  return result
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const mode=process.argv[2]
  check(process.argv.length===3&&['--write','--check'].includes(mode),'expected --write or --check')
  const result=run()
  const json=JSON.stringify(result,(_,v)=>{
    check(typeof v!=='number'||Number.isFinite(v),'non-finite aggregate')
    return v
  },2)+'\n'
  if(mode==='--write')writeFileSync(out,json,{flag:'wx'})
  check(sha(result)===sha(read(out)),'different adaptive forecast summary')
  console.log('PASS adaptive VPIP forecasts',sha(result),result.synthetic.macro.brier.adaptiveMinusBook)
}
