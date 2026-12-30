// One fresh simulated test and an observational check using the next PHH
// files. Neither score can change the published practice eligibility rules.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {hashFile,read,check,sha,freeze,root,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
const dir=join(root,'versions/wpk9-v2/recall')
const data=k=>join(dir,k+'.json'),gate=join(dir,'mixture.wpm')
const recipe=read(data('recipe')),fit=read(data('fit'))
const pair=read(data('parity'))
const hashes=paths=>Object.fromEntries(paths.map(k=>[k,hashFile(join(root,k))]))
const aggregate=(rows,f)=>sum(rows.map(f))
const claim=recipe.verify
const metrics=['combined','lateStable','changes20','steady','switch','abrupt','gradual','return','early','mid','late']
const hashesOk=m=>Object.values(m).every(s=>/^[0-9a-f]{64}$/.test(s))
const groups=['ps2','ps4','ftp25','ftp400']
const prefix='versions/wpk9-v2/'
const fileChecks=m=>Object.entries(m).every(([k,h])=>k.startsWith('build/')||h===hashFile(join(root,k)))
function design(){
  const r=fit.samples
  check(r.split==='training'&&sha(r.settings)===sha(recipe.training)&&r.hands===1966080&&
    r.rows===3809280&&fileChecks(r.sources)&&hashesOk(r.parts)&&
    Object.keys(r.parts).length===recipe.training.chunks,'training set changed')
  check(fit.parameters===2198&&fit.weights===hashFile(gate)&&fit.settings.dev===30&&fit.settings.parity===31&&
    fit.script===hashFile(join(root,'tools/wpk9_recall/learn.py'))&&sha(fit.settings)===sha(recipe.fit)&&
    fit.history.length===recipe.fit.epochs&&fit.history.every((x,i)=>x.epoch===i+1&&x.rows===3563520)&&
    fit.chosen===fit.history.slice().sort((a,b)=>a.development-b.development)[0].epoch,'fit changed')
  check(pair.n===fit.validation.n&&pair.n===119040&&pair.error<1e-5&&
    Math.abs(pair.groups.combined.learned/pair.n-fit.validation.nll)<2e-6,'parity failure')
  return {format:'wpk2-recall-test-1',test:recipe.test,claim,groups,metrics,
    tests:'old minus learned, total public log loss per eligible seat-hand',
    sources:hashes([...['collect.cpp','data.py','learn.py','study.mjs','extra.py','public.cpp','score.cpp']
        .map(k=>'tools/wpk9_recall/'+k),
      ...['fit.json','mixture.wpm','segments.json','recipe.json','parity.json'].map(k=>prefix+'recall/'+k),
      'tools/wpk9_phh/extract.py',prefix+'phh/catalog.json','tools/wepoker9_rating.mjs',
      ...recipe.test.players.map(k=>prefix+k+'.wpk')])}
}
function clocks(v){
  check(v.length===6&&v.every(x=>x>=.01999&&x<=.96001)&&[0,3].every(i=>
    Math.abs(sum(v.slice(i,i+3))-1)<1e-6),'invalid mixture')
  return v
}
export function summarize(chunks){
  const c=recipe.test
  check(chunks.length===c.chunks&&chunks.every(b=>b.n===2*c.episodes*(c.hands-10)&&
    b.groups.combined.rows===b.n&&b.groups.steady.rows===b.n/2&&
    aggregate(metrics.slice(3,8),k=>b.groups[k].rows)===b.n&&
    aggregate(metrics.slice(8),k=>b.groups[k].rows)===b.n),'invalid holdout')
  const summary={}
  for(const key of metrics){
    const rows=chunks.map(t=>t.groups[key])
    const totals=aggregate(rows,x=>x.rows)
    check(rows.every(z=>Number.isInteger(z.rows)&&z.rows>0&&z.rows===rows[0].rows&&
      ['original','separate','originalPre','medium','mediumPre','learned','learnedPre'].every(k=>
        Number.isFinite(z[k])&&z[k]>0)&&clocks(z.weights.map(v=>v/z.rows))),'invalid row '+key)
    const names=['original','medium','separate','learned','originalPre','mediumPre','learnedPre']
    const means=Object.fromEntries(names.map(k=>[k,aggregate(rows,r=>r[k])/totals]))
    const dx=rows.map(x=>(x.original-x.learned)/x.rows)
    const weights=clocks(rows[0].weights.map((_,j)=>aggregate(rows,r=>r.weights[j])/totals))
    summary[key]={n:totals,...means,weights,paired:blockMean(dx,critical(dx.length-1,.025)),
      corrected:claim.public.some(x=>x.name===key)?blockMean(dx,critical(dx.length-1,.025/claim.family)):null}
  }
  const decided=Object.fromEntries(claim.public.map(({name,minLower})=>
    [name,Number.isFinite(summary[name].corrected.lower)&&summary[name].corrected.lower>minLower]))
  return {summary,decided,advance:Object.values(decided).every(Boolean)}
}
export function publicScores(history){
  const {counts:c,rows}=history
  const expected=aggregate(Object.values(read(data('segments'))),a=>a.members.length)
  check(history.format==='wpk2-recall-phh-1'&&c.files===expected&&c.files===725&&c.overlap===0&&
    c.original_keys>1000000&&c.raw===c.public+c.filtered&&c.public===aggregate(rows,x=>x.ok+x.rejected)&&
    rows.every((x,i)=>x.group===i&&groups.includes(x.source)&&x.day>0&&x.day<=23&&
      x.eligible<=9*x.ok&&x.eligible>=x.early.n+x.late.n)&&
    new Set(rows.map(x=>x.source+'-'+x.day)).size===rows.length,'public replay counts')
  const days=[...new Set(rows.map(x=>x.day))].sort((a,b)=>a-b)
  function summary(rows,bins=['early','late']){
    const bundle=rows.flatMap(x=>bins.map(k=>x[k]))
    const n=aggregate(bundle,x=>x.n)
    if(!n)return {n}
    const means=Object.fromEntries(['original','medium','learned','permuted'].map(k=>
      [k,[0,1].map(i=>aggregate(bundle,x=>x[k][i])/n)]))
    return {n,...means,weights:clocks(Array.from({length:6},(_,j)=>aggregate(bundle,x=>x.weights[j])/n))}
  }
  const overall=summary(rows)
  check(overall.n>0&&days.length>=2,'not enough new examples')
  const leaveOneOut=days.map(day=>{
    const r=summary(rows.filter(x=>x.day!==day))
    return {day,pre:r.original[0]-r.learned[0],joint:r.original[1]-r.learned[1]}
  })
  return {reviewed:aggregate(rows,r=>r.ok),rejected:aggregate(rows,r=>r.rejected),days:days.length,
    overall,early:summary(rows,['early']),late:summary(rows,['late']),leaveOneOut,
    groups:Object.fromEntries(groups.map(k=>[k,summary(rows.filter(x=>x.source===k))]))}
}
export function verify(r){
  const spec=read(data('design')),c=recipe.test,b=r.shards
  check(sha(spec)===sha(design())&&r.plan===hashFile(data('design')),'unmatched study')
  check(r.format==='wpk2-recall-result-1'&&b.split==='test'&&sha(b.settings)===sha(c)&&fileChecks(b.sources)&&
    b.sources['build/wpk2_recall_data']===fit.samples.sources['build/wpk2_recall_data']&&hashesOk(b.parts)&&
    Object.keys(b.parts).length===c.chunks&&b.hands===c.episodes*c.chunks*c.hands&&
    b.rows===c.chunks*c.episodes*(c.hands-10)*2&&r.evaluation.summary.combined.n===b.rows&&
    sha(r.evaluation)===sha(summarize(r.raw))&&sha(r.heldout)===sha(publicScores(r.external)),'invalid result')
  return r.evaluation.advance
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,temp,output]=process.argv.slice(2)
  if(op==='plan'){
    check(!existsSync(data('result')),'results exist')
    freeze(data('design'),design())
    console.log('Frozen',hashFile(data('design')))
  }else if(op==='capture'){
    check(sha(read(data('design')))===sha(design()),'study changed')
    const work=resolve(temp),input=join(work,'test')
    const raw=execFileSync(join(root,'build/wpk2_recall_score'),[gate,input,String(recipe.test.chunks)],
      {encoding:'utf8',maxBuffer:1<<24}).trim().split('\n').map(s=>JSON.parse(s))
    const external=read(join(work,'extra.json')),shards=read(join(input,'shards.json'))
    const r={format:'wpk2-recall-result-1',plan:hashFile(data('design')),raw,external,shards,
      evaluation:summarize(raw),heldout:publicScores(external)}
    verify(r)
    freeze(output?resolve(output):data('result'),r)
    console.log('PASS',shards.rows,r.heldout.overall.n,r.evaluation.decided)
  }else{
    check(op==='verify','study.mjs plan | capture DIR [OUT] | verify')
    const r=read(data('result'))
    console.log('PASS independent prediction scores and calibration checks, advance',verify(r))
  }
}
