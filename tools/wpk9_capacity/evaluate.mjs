// Replay one trajectory per lineup; none of the candidate heads acts or
// updates parameters. Every label has the same hand prefix for all heads.
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {root,read,check,sha,hashFile,freeze,name,sum} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {others} from '../wpk9/opponents.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {encode,categorical} from '../wpk9_recalibrated/filter.mjs'
import {example} from '../wpk9_offline/train.mjs'
import {design,ids,by} from './protocol.mjs'
import {totals,average,observe,paired,metrics,mean} from './scoring.mjs'

const segments=['all','early','later','stablePost']
const sizes=design.steps.map(x=>x.hands)
const labels=design.labels
const binary=join(root,'build/wpk2_public')
function table({rot,ledger},b,models){
  const input=ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({button,stack,actions,op:'complete',request_id:i+1})).join('\n')+'\n'
  const hands=execFileSync(binary,[],{input,env:{},encoding:'utf8',maxBuffer:32*1024**2})
    .trim().split('\n').map(JSON.parse)
  check(hands.length===design.hands&&rot===b%9,'wrong table')
  const observers=Array.from({length:9},()=>new OnlineFilter())
  const groups=by(sizes,()=>by(segments,totals)),counts=[0,0,0]
  for(const [j,h] of hands.entries()){
    const hand=j+1
    check(!h.error&&h.request_id===hand&&h.bb===6,'public replay failed')
    const prior=observers.map(f=>f.forecast(hand))
    const events=encode(h)
    for(const [seat,v] of events.entries()){
      if(seat===(2+rot)%9||v<0)continue
      const y=categorical(v),row=example(prior[seat],(seat+9-h.button)%9,y)
      const i=others.indexOf((seat+9-rot)%9)
      check(i>=0,'not an opponent')
      // Schedule is for reporting only. There is no indicator for it in row.
      const changed=design.change.slots.includes((i+b)%8)
      const keys=['all']
      if(hand>=design.change.first)
        keys.push(!changed?'stablePost':hand<=design.change.earlyUntil?'early':'later')
      for(const n of sizes)observe(models[n],row,keys.map(k=>groups[n][k]))
      counts[y]++
    }
    for(const [seat,v] of events.entries())if(seat!==(2+rot)%9)observers[seat].update(hand,v)
  }
  return {counts,results:by(sizes,n=>by(segments,k=>average(groups[n][k])))}
}
function summarize(tables,n,segment){
  const values=tables.map(t=>t.results[n][segment]),nobs=sum(values.map(v=>v.online.n))
  const scores=by(ids,id=>by(metrics,k=>mean(values.map(v=>v[id][k]))))
  const blockLoss=by(ids,id=>values.map(v=>v[id].log))
  const primary=segment==='all'&&n===11800
  const vsCurrent=by(ids.filter(k=>k!=='current'),id=>paired(blockLoss[id],blockLoss.current,
    primary&&['deep','wide'].includes(id)?4:1))
  return {nobs,scores,blockLoss,vsCurrent}
}
const [fitFolder,examFolder,mode='verify']=process.argv.slice(2)
check(name(fitFolder)&&/^CapacityFit/.test(fitFolder)&&name(examFolder)&&/^CapacityExam/.test(examFolder)&&
  ['write','verify','local'].includes(mode),'evaluate.mjs CapacityFit1 CapacityExam1 write|verify|local')
const local=join(root,'.local/wpk2'),dev=join(local,fitFolder),exam=join(local,examFolder)
const training=read(join(dev,'training.json')),models=by(sizes,n=>read(join(dev,'heads-'+n+'.json')))
check(training.protocolHash===sha(design)&&sha(training.design)===sha(design),'different selection rules')
for(const [f,h] of Object.entries(training.sources))check(hashFile(join(import.meta.dirname,f+'.mjs'))===h,'changed '+f)
for(const {hands,hash} of training.runs)check(sha(models[hands])===hash,'changed candidate')
const plan=read(join(exam,'plan.json')),result=read(join(exam,'result.json')),audit=read(join(exam,'split.json'))
const c=plan.config
check(c.phase==='holdout'&&c.seed===design.examSeed&&c.blocks===design.blocks&&c.hands===design.hands&&
  c.lineups.join()===labels.join()&&sha(plan)===result.planHash&&audit.planHash===result.planHash&&
  audit.distinctDeals===3600&&result.verified===7200,'wrong examination')
const panels=by(labels,()=>[])
for(let b=0;b<c.blocks;b++){
  const block=loadBlock(exam,plan,b)
  check(sha(block)===result.digests[b],'changed block')
  for(const p of block.panels)panels[p.label].push(table(p.results.active[0],b,models))
}
const counts=by(labels,l=>[0,1,2].map(y=>sum(panels[l].map(t=>t.counts[y]))))
const study=by(sizes,n=>by(labels,label=>by(segments,k=>summarize(panels[label],n,k))))
const passes=by(['wide','deep'],id=>labels.every(l=>{
  const d=study[11800][l].all.vsCurrent[id]
  return d.upper!==null&&d.upper<0
}))
const files=['tools/wpk9_capacity/evaluate.mjs','tools/wpk9_capacity/deals.mjs','tests/wpk2_capacity_split.py',
  'tools/wpk9_recalibrated/filter.mjs','tools/wpk9_recalibrated/mixture.mjs','tools/wpk9_recalibrated/fit.json',
  'tools/wpk9_offline/train.mjs','tools/wpk9_full/model.mjs','tools/wpk9/opponents.mjs','tools/wepoker9_rating.mjs']
const artifact={training,planHash:result.planHash,verified:result.verified,blocks:result.digests,audit,
  code:by(files,f=>hashFile(join(root,f))),referee:hashFile(binary),counts,study,passes,promoted:false}
const path=join(root,'reports/wpk9-capacity.json')
if(mode==='write')freeze(path,artifact)
else if(mode==='verify')check(sha(read(path))===sha(artifact),'changed capacity scores')
else freeze(join(exam,'capacity.json'),artifact)
console.log({counts,passes,hash:sha(artifact)})
