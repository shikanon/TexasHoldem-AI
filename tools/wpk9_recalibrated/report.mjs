// Publish anonymous, ledger-bound aggregates only. In the portable
// checks we compare source fingerprints, not platform-specific executables.
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {root,read,name,check,freeze,hashFile,sha} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {score} from '../wpk9_hybrid/score.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {select} from './select.mjs'

const file=key=>join(root,'reports/wpk9-recalibrated-'+key+'.json')
const same=(a,b)=>sha(a)===sha(b)
const near=(a,b)=>Math.abs(a-b)<1e-7
const local=folder=>{
  check(name(folder),'expected local trial name')
  return join(root,'.local/wpk2',folder)
}
const refs=['active','hybrid']
const calibrated='calibrated'
const groups=['Swaps','Reverse','Wave']
// Postmortem attribution on a common partition for all three arms.
// Membership depends on outcomes and is never supplied to a player.
function bucket(){
  return {hands:0,largeHands:0,large:{active:0,hybrid:0},other:{active:0,hybrid:0}}
}
function add(bucket,results,i){
  const net=id=>results[id][0].history[i][0]
  const large=[...refs,calibrated].some(id=>Math.abs(net(id))>=6*50)
  bucket.hands++
  bucket.largeHands+=Number(large)
  for(const id of refs)bucket[large?'large':'other'][id]+=net(calibrated)-net(id)
}
function collect(folder){
  const dir=local(folder),plan=read(join(dir,'plan.json')),result=read(join(dir,'result.json'))
  check(result.planHash===sha(plan),'changed plan')
  const amounts={post:bucket(),next30:bucket()}
  for(const block of blocks(dir,plan)){
    check(result.digests[block.index]===sha(block),'changed ledger')
    if(plan.extension.stage==='test'){
      const cut=plan.config.switch_at
      for(const p of block.panels)if(groups.includes(p.label))
        for(let i=cut;i<plan.config.hands;i++){
          add(amounts.post,p.results,i)
          if(i>=cut+20&&i<cut+50)add(amounts.next30,p.results,i)
        }
    }
  }
  if(amounts.post.hands){
    for(const a of Object.values(amounts))for(const k of ['large','other'])
      for(const id of refs)a[k][id]*=100/(6*a.hands)
    result.amounts=amounts
  }
  if(plan.extension.stage!=='transfer')check(same(score(dir,plan),result.scores),'changed scores')
  return {plan,...result}
}
function decision(test,analysis){
  const {raw}=analysis
  const clean=Object.values(test.scores.timing).every(t=>!t.fallbacks&&!t.timeouts&&!t.overBudget)
  const better=Object.fromEntries(refs.map(k=>[k,raw.post.delta[k].lower>0&&
    raw.all.delta[k].lower>0&&groups.every(g=>raw[g].delta[k].mean>0)]))
  return {clean,better,passed:clean&&refs.every(k=>better[k]),eligibleForPromotion:false}
}
function verifyStudy(study,stage){
  const {plan,verified,digests,planHash}=study,c=plan.config
  check(sha(plan)===planHash&&plan.extension.stage===stage&&verified===c.hands*c.blocks*
    Object.keys(c.arms).length*c.lineups.length&&digests.length===c.blocks&&new Set(digests).size===c.blocks,
    'changed experiment '+stage)
  for(const [k,v] of Object.entries({...plan.inputs.sources,...plan.extension.code}))
    if(!k.startsWith('build/'))check(hashFile(join(root,k))===v,'source mismatch '+k)
  for(const [id,t] of Object.entries(study.scores.timing)){
    check(t.decisions===t.pre+t.post&&t.raises===t.preRaises+t.postRaises&&
      t.decisions>=t.mixed&&t.weight<=.93*t.mixed+1e-6&&t.p99Ms<=t.maxMs,'invalid times '+id)
  }
}
function contrast(d,a,b,n,simultaneous=false){
  check(d.diffs.length===n&&near(a.bb100-b.bb100,d.mean)&&d.wins+d.losses+d.ties===n,
    'invalid contrast')
  const calc=blockMean(d.diffs,critical(n-1,.025))
  for(const k of ['mean','se','lower','upper'])check(near(calc[k],d[k]),'invalid paired interval')
  if(simultaneous){
    const adj=blockMean(d.diffs,critical(n-1,.025/4))
    for(const k of ['lower','upper'])check(near(adj[k],d.simultaneous95[k]),'invalid family interval')
  }
}
function verify({match,analysis,forecast,ablation,transfer}){
  const {dev,test}=match
  verifyStudy(dev,'dev');verifyStudy(test,'test');verifyStudy(transfer,'transfer')
  check(dev.verified===25600&&test.verified===324000&&transfer.verified===40500&&
    new Set([dev,test,transfer].map(r=>r.plan.config.seed)).size===3&&
    same(dev.plan.extension.code,test.plan.extension.code)&&same(dev.plan.inputs,test.plan.inputs),
    'inconsistent trial inputs')
  const selection=select(dev.plan,dev.scores)
  check(same(selection,read(join(import.meta.dirname,'selection.json')))&&
    [test,transfer].every(r=>same(r.plan.extension.selection,selection))&&
    same(decision(test,analysis),match.decision),'frozen choice or decision mismatch')
  for(const [k,v] of Object.entries({analysis,forecast,ablation})){
    check(v.planHash===test.planHash&&v.records===sha(test.digests)&&
      v.script===hashFile(join(import.meta.dirname,k+'.mjs')),'detached '+k)
  }
  verifyForecast(test,forecast,ablation,32)
  verifyForecast(transfer,transfer.forecast,transfer.ablation,11)
  for(const k of ['post','next30']){
    const a=test.amounts[k]
    check(a.hands===analysis.raw[k].arms.calibrated.hands&&a.largeHands<=a.hands&&
      refs.every(id=>near(a.large[id]+a.other[id],analysis.raw[k].delta[id].mean)),'invalid net split')
  }
  for(const metric of ['raw','adjusted']){
    const data=analysis[metric]
    for(const [key,w] of Object.entries(data))for(const id of refs){
      contrast(w.delta[id],w.arms[calibrated],w.arms[id],54)
      if(metric==='raw'&&['all','post','R',...groups].includes(key)){
        const orig=test.scores[key]??test.scores.panels[key][key==='R'?'all':'post']
        check(w.delta[id].diffs.every((x,i)=>near(x,orig.delta[calibrated].diffs[i]-
          (id==='active'?0:orig.delta[id].diffs[i]))),'different paired blocks')
      }
    }
  }
  for(const key of ['all','post']){
    const w=transfer.scores[key]
    for(const id of refs)contrast(w.delta[id],w.arms[calibrated],w.arms[id],27,true)
  }
}
function verifyForecast(study,forecast,ablation,expected){
  for(const [k,v] of Object.entries({forecast,ablation})){
    check(v.planHash===study.planHash&&v.records===sha(study.digests)&&v.source==='active'&&
      v.script===hashFile(join(import.meta.dirname,k+'.mjs')),'forecast ledger mismatch '+k)
  }
  let windows=0
  function checkEvidence(r,v){
    if(!r.brier){
      for(const k of Object.keys(r))checkEvidence(r[k],v[k])
      return
    }
    check(r.n===v.n&&near(r.brier.full,v.brier.joint.calibrated),'inconsistent public stream')
    for(const [key,delta] of Object.entries(r.fullGain))
      check(near(r.brier[key]-r.brier.full,delta.mean),'invalid evidence attribution')
    windows++
  }
  for(const scope of ['pooled','panels','waveByDirection'])checkEvidence(ablation[scope],forecast[scope])
  check(windows===expected&&windows===ablation.verifiedWindows,'missing forecast windows')
  for(const cols of [forecast.pooled,...Object.values(forecast.panels),...Object.values(forecast.waveByDirection)]){
    for(const row of Object.values(cols)){
      check(row.n>0&&row.classes.reduce((x,y)=>x+y)===row.n,'invalid opportunity count')
      for(const v of Object.values(row.brier)){
        check(near(v.active-v.calibrated,v.gainVsActive.mean)&&near(v.hybrid-v.calibrated,v.gainVsHybrid.mean),
          'invalid forecast gain')
      }
    }
  }
}
const [op,first,second,third]=process.argv.slice(2)
if(op==='publish'){
  const dev=collect(first),test=collect(second),transfer=collect(third)
  const analysis=read(join(local(second),'analysis.json'))
  const forecast=read(join(local(second),'forecast.json'))
  transfer.forecast=read(join(local(third),'forecast.json'))
  transfer.ablation=read(join(local(third),'ablation.json'))
  const ablation=JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,'ablation.mjs'),
    second,'--check'],{encoding:'utf8'}))
  const report={match:{dev,test,decision:decision(test,analysis)},analysis,forecast,ablation,transfer}
  verify(report)
  for(const [k,v] of Object.entries(report))freeze(file(k),v)
  console.log('PASS anonymous results',report.match.decision)
}else if(op==='check'){
  const report=Object.fromEntries(['match','analysis','forecast','ablation','transfer'].map(k=>[k,read(file(k))]))
  verify(report)
  console.log('PASS policy selection, lineage, paired contrasts and generalization',report.match.decision)
}else throw Error('publish DEV TEST TRANSFER | check')
