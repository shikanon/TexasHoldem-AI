// Archive only aggregate diagnostics. Raw public actions, dealt cards and
// per-player model weights stay outside the report and the practice bundle.
import {join} from 'node:path'
import {root,read,freeze,check,hashFile,sha,sum,name} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
const parts=['match','forecast','timing']
const file=key=>join(root,'reports','wpk9-offline-'+key+'.json')
const source=key=>hashFile(join(import.meta.dirname,key+'.mjs'))
const map=(keys,fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
const arms=['active','online','guarded','trained','offline']
const learning=['trained','offline']
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
function quantiles(xs){
  if(!xs.length)return null
  const sorted=xs.slice().sort((a,b)=>a-b)
  const q=p=>sorted[Math.ceil(xs.length*p)-1]
  return {n:xs.length,median:q(.5),p95:q(.95),p99:q(.99),max:sorted.at(-1)}
}
function summarize(logs){
  const jobs=logs.flatMap(l=>l.events)
  const count=key=>sum(logs.map(l=>l[key]))
  const metrics=map(['training','failed','pending','accepted','holdout','future'],
    k=>jobs.filter(j=>j.result===k).length)
  const latency=map([100,200,300,400],h=>{
    const set=jobs.filter(j=>j.through===h&&Number.isFinite(j.wallMs))
    return map(['wallMs','fitMs','computeMs','enqueueMs'],k=>quantiles(set.map(j=>j[k])))
  })
  const signals=map(['count','scaled','abstained','valueScale','active','changed'],
    k=>sum(logs.map(l=>l.signals[k])))
  return {sessions:logs.length,launches:jobs.length,completed:count('trained'),sessionsUsed:logs.filter(l=>l.accepted).length,
    activatedHands:sum(logs.map(l=>l.quality.handsActive)),rolledBack:count('rolledBack'),
    late:count('late'),metrics,latency,signals}
}
function collect(folder){
  check(name(folder),'invalid trial')
  const dir=join(root,'.local/wpk2',folder),get=k=>read(join(dir,k+'.json'))
  const plan=get('plan'),result=get('result'),audit=get('audit')
  const stats=map(learning,()=>[]),tail=map(arms,()=>({large:0,rest:0,losses50:0,wins50:0}))
  let hands=0,large=0
  for(const b of blocks(dir,plan)){
    check(sha(b)===result.digests[b.index],'changed ledger')
    for(const p of b.panels){
      for(const k of learning){
        const r=p.results[k][0]
        stats[k].push(r.stats.adapters[(r.rot+2)%9].learning)
      }
      for(let i=300;i<500;i++){
        const net=map(arms,k=>p.results[k][0].history[i][0])
        const high=arms.some(k=>Math.abs(net[k])>=300)
        hands++
        if(high)large++
        for(const k of arms){
          tail[k][high?'large':'rest']+=net[k]
          tail[k].losses50+=Number(net[k]<=-300)
          tail[k].wins50+=Number(net[k]>=300)
        }
      }
    }
  }
  for(const k of arms)for(const key of ['large','rest'])tail[k][key]*=100/(6*hands)
  const match={plan,...result,audit,learning:map(learning,id=>summarize(stats[id])),
    post:{hands,large,tail},eligibleForPromotion:false,
    method:'Large is the same subset for every arm. Absolute net at least 50 BB for any arm. Divide both contributions by all post hands.'}
  return {match,forecast:get('analysis'),timing:map(['isolated','concurrent'],get)}
}
function verify({match,forecast,timing}){
  const {plan,digests,planHash,verified,scores,audit,post}=match,c=plan.config
  check(sha(plan)===planHash&&verified===135000&&c.seed===628395041&&c.hands===500&&
    c.blocks===27&&c.switch_at===300&&c.lineups.join()==='Transfer,Novel'&&
    Object.keys(c.arms).join()===arms.join()&&new Set(digests).size===27&&
    plan.extension.eligibleForPromotion===false&&match.eligibleForPromotion===false,'different design')
  for(const [key,v] of Object.entries({...plan.inputs.sources,...plan.extension.code}))
    if(!key.startsWith('build/'))check(hashFile(join(root,key))===v,'source mismatch '+key)
  check(audit.verified===verified&&audit.distinctDeals===13500&&audit.planHash===planHash&&
    audit.pairedChecks===30&&Object.keys(audit.disjointFrom).length===6&&
    audit.allPrefixesIdentical===true,'different audit or unmatched prefix')
  check(post.hands===10800&&post.large<=post.hands,'inconsistent tail sample')
  for(const id of arms){
    const v=scores.timing[id],p=post.tail[id]
    check(v.decisions===v.pre+v.post&&v.maxMs>=v.p99Ms&&near(p.large+p.rest,scores.post.arms[id].bb100),
      'timing or tail mismatch')
  }
  for(const key of ['post','all']){
    for(const label of ['both',...c.lineups]){
      const w=label==='both'?scores[key]:scores.panels[label][key]
      const length=(label==='both'?2:1)*(key==='post'?200:500)
      for(const v of Object.values(w.arms))
        check(v.sessions===c.blocks&&v.hands===c.blocks*length,'wrong denominator')
      for(const ref of ['active','online','guarded','trained','trainingOnly']){
        const x=ref==='trainingOnly',a=x?'trained':'offline',b=x?'online':ref
        const d=x?w.trainingOnly:w.delta[ref]
        check(near(w.arms[a].bb100-w.arms[b].bb100,d.mean)&&d.diffs.length===c.blocks&&
          d.wins===d.diffs.filter(v=>v>0).length&&d.losses===d.diffs.filter(v=>v<0).length&&
          d.wins+d.losses+d.ties===c.blocks,'contrast mismatch')
        if(label==='both'){
          const parts=c.lineups.map(g=>scores.panels[g][key]).map(p=>x?p.trainingOnly:p.delta[ref])
          check(d.diffs.every((v,i)=>near(v,(parts[0].diffs[i]+parts[1].diffs[i])/2)),'unpaired groups')
        }
        for(const [p,actual] of [[.025,d],[.0025,d.simultaneous95]]){
          const expected=blockMean(d.diffs,critical(c.blocks-1,p))
          for(const k of ['mean','lower','upper','se'])check(near(actual[k],expected[k]),'wrong interval')
        }
      }
    }
  }
  check(forecast.planHash===planHash&&forecast.records===sha(digests)&&forecast.refits===432&&
    forecast.script===source('analysis'),'detached public replay')
  for(const id of learning){
    const s=match.learning[id],m=s.metrics
    check(s.sessions===54&&s.launches===270&&sum(Object.values(m))===s.launches&&
      s.completed+s.metrics.training+s.metrics.failed===s.launches&&s.activatedHands<=54*350&&
      s.signals.active<=scores.timing[id].decisions&&s.signals.abstained<=s.signals.scaled&&
      s.signals.scaled<=s.signals.count,'learning count mismatch')
    for(const r of Object.values(forecast.results[id])){
      check(r.post.n===r.switching.n+r.stable.n,'wrong role count')
      for(const window of Object.values(r))for(const metric of ['brier','log','raise']){
        const v=window[metric]
        check(window.n>=window.used&&Object.entries(v.gains).every(([k,d])=>near(v[k]-v.gated,d.mean)),
          'wrong predictive loss')
      }
    }
  }
  const baseline=read(join(root,'reports/wpk9-recalibrated-online.json')).trial
  for(const [k,t] of Object.entries(timing)){
    check(t.script===source('bench')&&t.load===k&&t.archive===baseline.planHash&&
      sha(t.digests)===sha(baseline.digests.slice(0,10))&&t.decisions.jobs>0&&
      t.decisions.busy.n===200&&t.decisions.idle.n===200&&t.epochs===16&&t.maximum===5000&&
      t.cold100.model===t.warm[100].model,'wrong timing sample')
    for(const [size,r] of Object.entries({...t.warm,cold100:t.cold100})){
      check(r.model===(size==='cold100'?timing.isolated.cold100:timing.isolated.warm[size]).model&&
        r.wall.n===20&&r.wall.median>=r.compute.median&&r.compute.median>=r.fit.median&&
        r.wall.median<=r.wall.p95&&r.wall.p95<=r.wall.max,'inconsistent repeated fits')
    }
  }
}
const [op,folder]=process.argv.slice(2)
if(op==='publish'){
  const data=collect(folder)
  verify(data)
  for(const k of parts)freeze(file(k),data[k])
}else check(op==='check','report.mjs publish NAME | check')
verify(map(parts,k=>read(file(k))))
console.log('PASS five-arm contrasts, scheduled updates, independent audit, public refits and repeated timings')

