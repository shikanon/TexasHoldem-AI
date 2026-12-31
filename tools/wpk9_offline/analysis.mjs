// Postmortem refit from public actions only. Same data stream for every
// predictor, even when actual actions in different arms diverge.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root,read,name,check,sha,sum,hashFile} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {encode,categorical} from '../wpk9_recalibrated/filter.mjs'
import {example,predict,compare,train,width} from './train.mjs'
import {interval,prospective} from './service.mjs'

const map=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const arms=['trained','offline'],variants=['online','automatic','delayed','gated']
const windows=['all','post','switching','stable']
const blank=()=>({n:0,used:0,...map(variants,()=>({brier:0,log:0,raise:0}))})
const near=(a,b)=>Math.abs(a-b)<1e-7
function accumulate(g,y,models,x){
  g.n++
  if(models.gated)g.used++
  for(const k of variants){
    const {paid:p,raise:r}=predict(models[k],x)
    const q=[1-p,p-r,r],d=g[k]
    d.log-=Math.log(Math.max(1e-12,q[y]))
    d.brier+=sum(q.map((v,j)=>(v-Number(y===j))**2))
    d.raise+=(r-Number(y===2))**2
  }
}
function publicStream(row){
  const input=row.ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({op:'complete',request_id:i+1,button,stack,actions})).join('\n')+'\n'
  const rows=execFileSync(join(root,'build/wpk2_public'),[],
    {env:{},input,encoding:'utf8',maxBuffer:32*1024**2}).trim().split('\n').map(JSON.parse)
  check(rows.length===row.ledger.length&&rows.every((r,i)=>!r.error&&r.request_id===i+1),'bad replay')
  return rows
}
function replay(panel,id){
  const row=panel.results[id][0],seat=(row.rot+2)%9
  const observations=row.stats.adapters[seat],{events,quality}=observations.learning
  const filters=Array.from({length:9},()=>new OnlineFilter())
  const bins=map(windows,blank),frames=[],models={online:null,automatic:null,delayed:null,gated:null}
  const fits=new Map([[0,null]])
  let active=0,refits=0
  for(const [i,h] of publicStream(row).entries()){
    const t=i+1,symbols=encode(h),features=[]
    check(observations.modelThrough[i]===null||observations.modelThrough[i]===active,'version mismatch')
    for(const [s,symbol] of symbols.entries()){
      if(s===seat||symbol<0)continue
      const y=categorical(symbol),x=example(filters[s].forecast(t),(s+9-h.button)%9,y)
      features.push(...x)
      accumulate(bins.all,y,models,x)
      if(t>300){
        accumulate(bins.post,y,models,x)
        const switching=panel.roster.byId[(s+9-row.rot)%9]==='equity_tight'
        accumulate(switching?bins.switching:bins.stable,y,models,x)
      }
      filters[s].update(t,symbol)
    }
    frames.push(Float64Array.from(features))
    // Apply a version only after scoring this hand. The final launch
    // cannot contribute to the current session and is not counted.
    if(t%interval===0&&t<row.ledger.length){
      const fit=train(frames),job=events.find(j=>j.through===t)
      if(job.result!=='failed'){
        check(job.seen===fit.seen&&job.hold.n===fit.hold.n&&near(job.hold.gain,fit.hold.gain)&&
          fit.eligible===(job.result!=='holdout'),'incorrect chronological fit')
      }
      fits.set(t,fit.beta)
      models.automatic=fit.beta
      refits++
    }
    if(t%prospective===0){
      if(events.some(j=>j.revertedAt===t))active=0
      const job=events.find(j=>j.through+prospective===t)
      if(job){
        models.delayed=fits.get(job.through)
        if(job.anchor){
          const batch=frames.slice(-prospective)
          check(job.against===active&&near(compare(batch,null,models.delayed).gain,job.anchor.gain)&&
            near(compare(batch,fits.get(active),models.delayed).gain,job.incumbent.gain),'future gate mismatch')
        }
        if(job.result==='accepted')active=job.through
      }
      models.gated=fits.get(active)
    }
  }
  check(bins.all.n===quality.samples&&bins.all.used===quality.used&&
    near(bins.all.online.brier,quality.baseline)&&near(bins.all.gated.brier,quality.model)&&
    bins.post.n===bins.stable.n+bins.switching.n&&refits===4,'different prequential data')
  return bins
}
function summarize(groups){
  const sums=groups.map(g=>sum(g.map(x=>x.n))),t=critical(groups.length-1,.025)
  check(sums.every(n=>n>0),'missing block')
  const scores=map(['brier','log','raise'],metric=>{
    const paired=map(variants,v=>groups.map((g,i)=>sum(g.map(x=>x[v][metric]))/sums[i]))
    const gains=map(variants.slice(0,-1),v=>blockMean(paired[v].map((x,i)=>x-paired.gated[i]),t))
    return {...map(variants,v=>sum(paired[v])/groups.length),gains}
  })
  return {n:sum(sums),used:sum(groups.flat().map(g=>g.used)),...scores}
}
const [folder]=process.argv.slice(2)
check(name(folder),'analysis.mjs OfflineExam1')
const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),saved=read(join(dir,'result.json'))
check(sha(plan)===saved.planHash&&saved.verified===135000&&width===13,'wrong experiment')
const rows=[]
for(const b of blocks(dir,plan)){
  check(saved.digests[b.index]===sha(b),'changed block')
  rows.push(b.panels.map(p=>map(arms,id=>replay(p,id))))
}
const results=map(arms,id=>map(['both',...plan.config.lineups],label=>map(windows,key=>{
  const i=plan.config.lineups.indexOf(label)
  return summarize(rows.map(pair=>(i<0?pair:[pair[i]]).map(x=>x[id][key])))
})))
console.log(JSON.stringify({script:hashFile(import.meta.filename),planHash:saved.planHash,
  records:sha(saved.digests),refits:rows.length*2*arms.length*4,results,
  method:'First preflop action only. Each stream compares original online, automatic unvalidated update at H+1, unfiltered at H+51, and deployed versions. Paired gains are alternative loss minus gated loss. Five arms play for profit; automatic and delayed are prediction diagnostics only.'}))

