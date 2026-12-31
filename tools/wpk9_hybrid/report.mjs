// Lock exactly one development candidate. No raw cards, accounts, timings
// per hand or histories are published.
import {join} from 'node:path'
import {existsSync,writeFileSync} from 'node:fs'
import {root,read,sha,check,name,hashFile,freeze} from '../wpk9/config.mjs'
import {score} from './score.mjs'
import {blockPath} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const choice=join(import.meta.dirname,'selection.json')
const archive=join(root,'reports/wpk9-hybrid-match.json')
const verifiedCount=c=>c.blocks*c.hands*c.rotations*c.lineups.length*Object.keys(c.arms).length
function inspect(run,stage){
  check(name(run),'use a local run name')
  const dir=join(root,'.local/wpk2',run)
  const plan=read(join(dir,'plan.json')),result=read(join(dir,'result.json'))
  check(plan.extension.stage===stage&&result.planHash===sha(plan)&&
    result.verified===verifiedCount(plan.config),'unverified run')
  check(sha(score(dir,plan))===sha(result.scores),'scores changed')
  check(result.digests.length===plan.config.blocks&&
    result.digests.every((d,i)=>read(blockPath(dir,i)).hash===d),'ledger changed')
  return {plan,...result}
}
function pick({planHash,scores:s}){
  const values=Object.fromEntries(['recover','initiative'].map(id=>[id,
    .50*s.panels.Swaps.post.delta[id].mean+.25*s.post.delta[id].mean+.25*s.panels.R.all.delta[id].mean]))
  const mode=values.recover>=values.initiative?'recover':'initiative'
  return {stage:'locked',mode,planHash,values}
}
function decision({scores:s}){
  const clean=Object.values(s.timing).every(t=>!t.overBudget&&!t.timeouts&&!t.fallbacks)
  const robust=s.post.delta.hybrid.lower>0&&s.all.delta.hybrid.lower>0&&
    ['Swaps','Reverse','Wave'].every(k=>s.panels[k].post.delta.hybrid.mean>0)
  return {clean,robust,passed:clean&&robust,eligibleForPromotion:false}
}
function verify(report){
  const {dev,test}=report
  for(const r of [dev,test]){
    const {plan,verified,digests}=r,c=plan.config
    check(sha(plan)===r.planHash&&verified===verifiedCount(c)&&digests.length===c.blocks&&
      new Set(digests).size===c.blocks,'incomplete run')
    for(const [file,hash] of Object.entries({...plan.inputs.sources,...plan.extension.code})){
      if(file.startsWith('build/'))continue
      check(hashFile(join(root,file))===hash,'stale report source '+file)
    }
    const t=critical(c.blocks-1,.025)
    for(const period of [r.scores.all,r.scores.post,...Object.values(r.scores.panels).flatMap(p=>Object.values(p))]){
      for(const [id,row] of Object.entries(period.delta)){
        const near=(x,y)=>Math.abs(x-y)<1e-7
        const calc=blockMean(row.diffs,t)
        check(row.diffs.length===c.blocks&&near(row.mean,period.arms[id].bb100-period.arms.active.bb100)&&
          ['mean','lower','upper'].every(k=>near(row[k],calc[k]))&&
          row.wins===row.diffs.filter(x=>x>0).length&&row.losses===row.diffs.filter(x=>x<0).length&&
          row.wins+row.losses+row.ties===c.blocks,
          'paired scores disagree')
      }
    }
  }
  check(dev.plan.config.seed!==test.plan.config.seed&&dev.plan.config.phase==='pilot'&&
    test.plan.config.phase==='holdout'&&sha(dev.plan.inputs)===sha(test.plan.inputs)&&
    sha(dev.plan.extension.code)===sha(test.plan.extension.code)&&
    sha(pick(dev))===sha(test.plan.extension.selection)&&sha(pick(dev))===sha(read(choice))&&
    sha(decision(test))===sha(report.decision),'unmatched holdout')
}
function companionFiles(test,folder){
  const files={}
  for(const key of ['matched','windows','reaction','runouts']){
    const source=key==='matched'?'branch':key
    const path=join(root,'reports','wpk9-hybrid-'+key+'.json')
    const file=folder?join(root,'.local/wpk2',folder,key==='matched'?'matched/result.json':key+'.json'):path
    const r=read(file)
    check(r.planHash===test.planHash&&r.records===sha(test.digests)&&
      r.script===hashFile(join(import.meta.dirname,source+'.mjs')),'unmatched analysis '+key)
    if(key==='matched')check(r.verified===108000&&r.newContinuations===32400,'incomplete replay')
    files[path]=r
  }
  return files
}
const [op,first,second]=process.argv.slice(2)
if(op==='select'){
  const winner=pick(inspect(first,'dev'))
  if(existsSync(choice)&&read(choice).stage==='locked')check(sha(read(choice))===sha(winner),'winner already frozen')
  else writeFileSync(choice,JSON.stringify(winner,null,2)+'\n')
  console.log(winner)
}else if(op==='publish'){
  const dev=inspect(first,'dev'),test=inspect(second,'test')
  const report={dev,test,decision:decision(test)}
  verify(report)
  const files=companionFiles(test,second)
  for(const [path,data] of Object.entries(files))freeze(path,data)
  freeze(archive,report)
  console.log(report.decision)
}else if(op==='check'){
  const report=read(archive)
  verify(report)
  companionFiles(report.test)
  console.log('verified hybrid aggregates',report.decision)
}else throw Error('select DEV | publish DEV TEST | check')
