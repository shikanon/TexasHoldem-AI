// Verify, then archive only anonymous aggregates. Keep reused streams
// separate from the new, independently dealt head-to-head comparisons.
import {join} from 'node:path'
import {root,read,name,check,freeze,hashFile,sha,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const file=key=>join(root,'reports','wpk9-recalibrated-'+key+'.json')
const source=key=>hashFile(join(import.meta.dirname,key+'.mjs'))
const local=(folder,key)=>{
  check(name(folder),'expected local study name')
  return read(join(root,'.local/wpk2',folder,key+'.json'))
}
const near=(x,y)=>Math.abs(x-y)<1e-8
const ids=['active','calibrated','online']

function checkForecast(x,base){
  check(x.script===source('online_forecast')&&x.mixture===source('mixture')&&
    x.records===base.records&&x.forecast===sha(base)&&x.planHash===base.planHash&&
    x.source==='active'&&x.blocks===base.blocks,'unlinked forecast stream')
  const panels=Object.keys(base.panels).filter(k=>k!=='R')
  check(sha(Object.keys(x.panels))===sha(panels),'wrong panels')
  for(const k of ['pooled',...panels]){
    const row=k==='pooled'?x.pooled.post:x.panels[k].post
    const ref=k==='pooled'?base.pooled.post:base.panels[k].post
    const w=Object.values(row.weights),b=row.brier.joint
    check(row.n===ref.n&&sha(row.classes)===sha(ref.classes)&&w.length===4&&w.every(v=>v>0&&v<1)&&
      near(sum(w),1)&&near(b.active,ref.brier.joint.active)&&near(b.calibrated,ref.brier.joint.calibrated)&&
      near(b.active-b.online,b.gainVsActive.mean)&&near(b.calibrated-b.online,b.gainVsCalibrated.mean),
      'incorrect paired forecasts')
  }
}
function verifyScores(trial){
  const {plan,scores}=trial,c=plan.config
  const panels=c.lineups
  for(const window of ['all','post']){
    const length=window==='post'?c.hands-c.switch_at:c.hands
    for(const g of ['both',...panels]){
      const w=(g==='both'?scores:scores.panels[g])[window]
      for(const k of ids){
        const p=w.arms[k]
        check(p.hands===length*c.blocks*(g==='both'?2:1)&&p.sessions===c.blocks,'wrong hand counts')
        if(g==='both')check(near(p.bb100,sum(panels.map(j=>scores.panels[j][window].arms[k].bb100))/2),
          'incorrect pooled result')
      }
      for(const k of ['active','calibrated']){
        const d=w.delta[k]
        check(d.diffs.length===c.blocks&&near(w.arms.online.bb100-w.arms[k].bb100,d.mean)&&
          d.wins===d.diffs.filter(x=>x>0).length&&d.losses===d.diffs.filter(x=>x<0).length&&
          d.ties+d.wins+d.losses===c.blocks,'incorrect paired contrast')
        if(g==='both')check(d.diffs.every((x,i)=>near(x,
          sum(panels.map(j=>scores.panels[j][window].delta[k].diffs[i]))/2)),'wrong block pairing')
        for(const [p,v] of [[.025,d],[.025/4,d.simultaneous95]]){
          const e=blockMean(d.diffs,critical(c.blocks-1,p))
          check(['mean','se','lower','upper'].every(key=>near(v[key],e[key])),'bad interval')
        }
      }
    }
  }
  for(const v of Object.values(scores.timing))
    check(v.decisions===v.pre+v.post&&v.raises===v.preRaises+v.postRaises&&v.maxMs>=v.p99Ms,
      'inconsistent timing')
}
function inspect({test,transfer,trial,fresh,audit}){
  checkForecast(test,read(file('forecast')))
  checkForecast(transfer,read(file('transfer')).forecast)
  const {plan,digests,planHash,verified}=trial,c=plan.config
  check(sha(plan)===planHash&&c.seed===982145531&&c.hands===500&&c.switch_at===300&&
    c.blocks===27&&c.lineups.length===2&&ids.every(id=>c.arms[id])&&
    verified===81000&&new Set(digests).size===27,'wrong follow-up')
  for(const [key,v] of Object.entries({...plan.inputs.sources,...plan.extension.code}))
    if(!key.startsWith('build/'))check(hashFile(join(root,key))===v,'changed follow-up source '+key)
  for(const k of ['mixture','online','online_trial'])
    check(plan.extension.code['tools/wpk9_recalibrated/'+k+'.mjs']===source(k),'missing policy source')
  verifyScores(trial)
  check(audit.verified===verified&&audit.distinctDeals===c.hands*c.blocks,'different follow-up audit')
  for(const [label,data] of Object.entries(audit.calibratedVsActive)){
    const scores=label==='both'?trial.scores:trial.scores.panels[label]
    for(const k of ['all','post']){
      const {active,calibrated}=scores[k].delta,d=data[k]
      check(d.diffs.length===c.blocks&&d.diffs.every((v,i)=>near(v,active.diffs[i]-calibrated.diffs[i]))&&
        near(d.mean,active.mean-calibrated.mean),'different independent scores')
    }
  }
  check(fresh.planHash===planHash&&fresh.stage==='online'&&fresh.records===sha(digests)&&
    fresh.script===source('online_forecast')&&fresh.mixture===source('mixture')&&
    fresh.source==='active'&&fresh.forecast===null&&fresh.blocks===c.blocks&&
    sha(Object.keys(fresh.panels))===sha(c.lineups),'unlinked replication')
  const both=fresh.pooled.post,groups=c.lineups.map(k=>fresh.panels[k].post)
  check(both.n===sum(groups.map(p=>p.n))&&both.classes.every((x,i)=>x===sum(groups.map(p=>p.classes[i]))),
    'wrong forecast counts')
  for(const row of [both,...groups]){
    const b=row.brier.joint
    check(row.n>0&&row.n===sum(row.classes)&&near(sum(Object.values(row.weights)),1)&&
      near(b.active-b.online,b.gainVsActive.mean)&&near(b.calibrated-b.online,b.gainVsCalibrated.mean),
      'bad follow-up forecasts')
  }
}
const [op,main,transferRun,followup]=process.argv.slice(2)
if(op==='publish'){
  const plan=local(followup,'plan'),trial={plan,...local(followup,'result')}
  for(const b of blocks(join(root,'.local/wpk2',followup),plan)){
    check(sha(b)===trial.digests[b.index],'changed follow-up ledger')
    for(const p of b.panels)for(const k of ['active','calibrated']){
      const net=(id,start)=>sum(p.results[id][0].history.slice(start).map(h=>h[0]))
      for(const [window,cut] of [['all',0],['post',plan.config.switch_at]]){
        const diff=(net('online',cut)-net(k,cut))*100/(6*(plan.config.hands-cut))
        check(near(trial.scores.panels[p.label][window].delta[k].diffs[b.index],diff),'ledger delta mismatch')
      }
    }
  }
  const published={test:local(main,'online'),transfer:local(transferRun,'online'),trial,
    fresh:local(followup,'online'),audit:local(followup,'audit')}
  inspect(published)
  freeze(file('online'),published)
}else check(op==='check','expected publish MAIN TRANSFER FOLLOWUP or check')
inspect(read(file('online')))
console.log('PASS separately scored online forecasts and fresh paired follow-up')

