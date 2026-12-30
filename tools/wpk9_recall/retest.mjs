import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {hashFile,read,check,sha,freeze,root,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {verify as first} from './study.mjs'
const prefix='versions/wpk9-v2/recall/',dir=join(root,prefix)
const data=k=>join(dir,k+'.json')
const spec=read(data('revision')),fit=read(data('revised')),parity=read(data('parity2'))
const model=join(dir,'calibrated.wpm')
const sources=['tools/wpk9_recall/retest.mjs','tools/wpk9_recall/holdout.py','tools/wpk9_recall/revise.py',
  ...['revision.json','next.json','calibrated.wpm','parity2.json','revised.json','result.json',
      'design.json'].map(k=>prefix+k),...spec.holdout.players.map(k=>'versions/wpk9-v2/'+k+'.wpk')]
const total=(rows,f)=>sum(rows.map(f))
export function design(){
  check(!first(read(data('result'))),'missing prior limitation')
  const h=fit.history,t=spec.training
  const control=read(data('recipe')).verify
  check(sha(control.public.map(x=>x.name))===sha(spec.tests.public)&&
    sha(control.public.map(x=>x.minLower))===sha(spec.tests.thresholds)&&control.family===spec.tests.family,
    'changed requirement')
  check(fit.weights===hashFile(model)&&fit.parent===hashFile(data('fit'))&&sha(fit.policy)===sha(t)&&
    fit.source===hashFile(join(root,'tools/wpk9_recall/revise.py'))&&
    h.length===t.epochs*t.factors.length&&h.every((r,i)=>r.epoch===i%t.epochs+1&&r.rows===3563520&&
      r.factor===t.factors[Math.floor(i/t.epochs)]&&
      Math.abs(r.quality-sum(r.gains.map((v,j)=>v*t.choice[j])))<1e-10)&&
    sha(h.slice().sort((a,b)=>b.quality-a.quality)[0])===sha(fit.selected),'model changed')
  check(parity.n===119040&&parity.error<1e-5&&
    Math.abs(parity.groups.combined.learned/parity.n-fit.validation)<2e-6,'parity failure')
  return {format:'wpk2-recall-confirm-1',spec,source:Object.fromEntries(sources.map(k=>[k,hashFile(join(root,k))])),
    screen:'Both first-action and joint average losses must beat the original and be within 0.0005 of fixed medium.'}
}
const groups=['ps2','ps4','ftp25','ftp400']
export function publicScores(r){
  const cells=r.rows,c=r.counts
  const files=total(Object.values(read(data('next'))),s=>s.members.length)
  const dates=[...new Set(cells.map(t=>t.day))]
  check(c.previous>1900000&&c.files===files&&c.overlap===0&&c.public===total(cells,t=>t.ok+t.rejected)&&
    c.raw===c.public+c.filtered&&dates.length>=2&&cells.every((t,i)=>t.group===i&&groups.includes(t.source)&&
       t.day>=1&&t.day<=23&&t.eligible<=9*t.ok&&t.early.n+t.late.n<=t.eligible)&&
    new Set(cells.map(t=>t.source+t.day)).size===cells.length,'not new public hands')
  function group(records,stages=['early','late']){
    const rows=records.flatMap(t=>stages.map(k=>t[k]))
    const n=total(rows,t=>t.n)
    if(!n)return {n}
    const means=Object.fromEntries(['original','learned','medium','permuted'].map(k=>
      [k,[0,1].map(j=>total(rows,t=>t[k][j])/n)]))
    const weights=Array.from({length:6},(_,i)=>total(rows,t=>t.weights[i])/n)
    check(weights.every(y=>Number.isFinite(y)&&y>=.01999&&y<=.96001)&&
      [0,3].every(i=>Math.abs(sum(weights.slice(i,i+3))-1)<1e-6)&&
      Object.values(means).flat().every(x=>Number.isFinite(x)&&x>0),'invalid checks')
    return {n,...means,weights}
  }
  const overall=group(cells)
  const leaveOneOut=dates.map(day=>{
    const z=group(cells.filter(t=>t.day!==day))
    return {day,pre:z.original[0]-z.learned[0],joint:z.original[1]-z.learned[1]}
  })
  const pass=[0,1].every(k=>overall.learned[k]<overall.original[k]&&
    overall.learned[k]<overall.medium[k]+spec.tests.external.marginVsMedium)
  return {reviewed:total(cells,t=>t.ok),rejected:total(cells,t=>t.rejected),days:dates.length,
    overall,early:group(cells,['early']),late:group(cells,['late']),leaveOneOut,pass,
    groups:Object.fromEntries(groups.map(k=>[k,group(cells.filter(x=>x.source===k))]))}
}
export function verify(r){
  check(sha(design())===sha(read(data('revision-plan')))&&r.plan===hashFile(data('revision-plan')),
    'different test plan')
  const set=r.shards,c=spec.holdout,d=read(data('recipe'))
  check(sha(set.settings)===sha(c)&&c.seed!==d.test.seed&&c.seed!==d.training.seed&&
    Object.keys(set.parts).length===c.chunks&&Object.entries(set.parts).every(([k,h],i)=>
        k==='part-'+i+'.bin'&&/^[0-9a-f]{64}$/.test(h))&&set.rows===c.chunks*c.episodes*2*(c.hands-10)&&
    set.hands===c.chunks*c.episodes*c.hands&&set.inputs['build/wpk2_recall_data']===
    read(data('fit')).samples.sources['build/wpk2_recall_data']&&
    Object.entries(set.inputs).every(([k,s])=>k.startsWith('build/')||s===hashFile(join(root,k))),
    'different simulation')
  check(r.raw.every(x=>x.n===2*c.episodes*(c.hands-10)&&x.groups.combined.rows===x.n&&
    x.groups.steady.rows===x.n/2&&x.groups.changes20.rows===2*c.episodes*20*5/8)&&
    r.raw.length===c.chunks&&sha(r.evaluation)===sha(totals(r.raw))&&
    sha(publicScores(r.external))===sha(r.heldout)&&r.advance===(r.evaluation.advance&&r.heldout.pass),
    'wrong assessment')
  return r.advance
}
function totals(raw){
  // All metric and interval definitions remain unchanged. Only the number
  // and length of fresh sessions differ from the exploratory measurement.
  const summary={}
  for(const name of Object.keys(raw[0].groups)){
    const rows=raw.map(r=>r.groups[name])
    check(rows[0].rows>0&&rows.every(r=>r.rows===rows[0].rows),'different exposure')
    const n=total(rows,x=>x.rows)
    const keys=['original','medium','separate','learned','originalPre','mediumPre','learnedPre']
    const means=Object.fromEntries(keys.map(k=>[k,total(rows,x=>x[k])/n]))
    const values=rows.map(x=>(x.original-x.learned)/x.rows)
    const weights=rows[0].weights.map((_,j)=>total(rows,r=>r.weights[j])/n)
    check(weights.every(x=>x>=.01999&&x<=.96001)&&[0,3].every(i=>
      Math.abs(sum(weights.slice(i,i+3))-1)<1e-6),'unexpected weights')
    const calc=a=>blockMean(values,critical(rows.length-1,a))
    summary[name]={n,...means,weights,paired:calc(.025),
      corrected:spec.tests.public.includes(name)?calc(.025/spec.tests.family):null}
  }
  const decided=Object.fromEntries(spec.tests.public.map((k,i)=>[k,Number.isFinite(summary[k].corrected.lower)&&
    summary[k].corrected.lower>spec.tests.thresholds[i]]))
  return {summary,decided,advance:Object.values(decided).every(Boolean)}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,tmp,dest]=process.argv.slice(2)
  if(op==='plan'){
    check(!existsSync(data('retest')),'already assessed')
    freeze(data('revision-plan'),design())
    console.log('Frozen',hashFile(data('revision-plan')))
  }else if(op==='capture'){
    const work=resolve(tmp),input=join(work,'simulated')
    check(sha(design())===sha(read(data('revision-plan'))),'changed source')
    const raw=execFileSync(join(root,'build/wpk2_recall_score'),[model,input,String(spec.holdout.chunks)],
      {encoding:'utf8',maxBuffer:1<<24}).trim().split('\n').map(x=>JSON.parse(x))
    const external=read(join(work,'public.json')),shards=read(join(input,'shards.json'))
    const evaluation=totals(raw),heldout=publicScores(external)
    const r={format:'wpk2-recall-confirmed-1',plan:hashFile(data('revision-plan')),
      raw,shards,external,evaluation,heldout,advance:evaluation.advance&&heldout.pass}
    verify(r)
    freeze(dest?resolve(dest):data('retest'),r)
    console.log('PASS',shards.rows,heldout.overall.n,evaluation.decided,'public',heldout.pass)
  }else{
    check(op==='verify','retest.mjs plan | capture DIR [OUT] | verify')
    console.log('PASS fresh memory confirmation, advance',verify(read(data('retest'))))
  }
}
