// Keep the matched negative control and real predictions on the very same
// table, deal, and length of uninterrupted observation. There is no random
// sampling of replacement seats. Report table-day sensitivity separately.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,root,read,freeze,hashFile,sum,sha} from '../wpk9/config.mjs'
import {critical} from '../wepoker9_rating.mjs'
const dir=join(root,'versions/wpk9-v2/phh')
const resultFile=join(dir,'forecast.json')
const archive=join(dir,'predict.plan.json')
const predictors=['real','permuted','prior','fixed','pooled']
function compute(rows,levels,key){
  const perTable=rows.map(r=>{
    const x=levels.map(i=>r.bins[i])
    return {day:r.day,n:sum(x.map(t=>t.n)),trust:sum(x.map(t=>t.trust)),
      losses:predictors.map((_,j)=>sum(x.map(t=>t[key][j])))}
  }).filter(a=>a.n)
  const k=perTable.length,n=sum(perTable.map(z=>z.n))
  if(!n)return null
  const means=Object.fromEntries(predictors.map((name,i)=>
    [name,sum(perTable.map(z=>z.losses[i]))/n]))
  const days=new Set(perTable.map(a=>a.day))
  const compare=i=>{
    const name=predictors[i],mean=means[name]-means.real
    const numerator=a=>a.losses[i]-a.losses[0]
    const theta0=sum(perTable.map(numerator))
    const deleted=perTable.map(z=>(theta0-numerator(z))/(n-z.n))
    const avg=sum(deleted)/k
    const se=k<2?null:Math.sqrt((k-1)/k*sum(deleted.map(z=>(z-avg)**2)))
    const err=k<2?null:critical(k-1,.025)*se
    const leaveDay=Array.from(days,d=>{
      const rest=perTable.filter(a=>a.day!==d)
      return sum(rest.map(numerator))/sum(rest.map(z=>z.n))
    })
    return [name,{mean,se,lower:err===null?null:mean-err,upper:err===null?null:mean+err,
      omitDay:days.size<2?null:[Math.min(...leaveDay),Math.max(...leaveDay)]}]
  }
  return {tables:k,dates:days.size,n,trust:sum(perTable.map(z=>z.trust))/n,means,
    change:Object.fromEntries([1,2,3,4].map(compare))}
}
export function assess(a){
  const plan=read(archive),ref=read(join(dir,'counts.json')).groups
  check(a.plan===hashFile(archive)&&/^[a-f0-9]{64}$/.test(a.engine)&&
    plan.format==='wpk2-public-prediction-1'&&plan.split===25&&plan.history_min===10&&
    plan.reset_seconds===180&&plan.target.length===4&&plan.train.length===2,'bad forecast plan')
  for(const [name,id] of Object.entries(plan.source))
    check(hashFile(join(root,name))===id,'changed source '+name)
  for(const r of a.tables) {
    const fit=plan.train.includes(r.cohort)
    check(fit||plan.target.includes(r.cohort),'bad population')
    const row=[r.valid,r.rejected,r.eligible,r.day]
    check(row.every(v=>Number.isSafeInteger(v)&&v>=0)&&r.valid+r.rejected>0&&
      r.day<=23&&fit===(r.day===0)&&r.bins.length===2&&
      sum(r.bins.map(w=>w.n))<=r.eligible&&r.eligible<=9*r.valid,'bad coverage')
    for(const b of r.bins){
      check(Number.isInteger(b.n)&&b.n>=0&&Number.isFinite(b.trust)&&b.trust>=0&&
        b.trust<=b.n&&(!fit||!b.n),'bad matched count')
      for(const key of ['pre','whole'])check(b[key].length===predictors.length&&
        b[key].every(v=>Number.isFinite(v)&&v>=0&&(!b.n?v===0:true)),'invalid scores')
    }
  }
  for(const [k,p] of Object.entries(ref)){
    const rs=a.tables.filter(r=>r.cohort===k)
    check(sum(rs.map(r=>r.valid))===p.hands&&sum(rs.map(r=>r.rejected))===
      sum(Object.values(p.rejected)),'different population '+k)
  }
  const all=a.tables.filter(r=>plan.target.includes(r.cohort))
  const summarize=(t,levels)=>({pre:compute(t,levels,'pre'),whole:compute(t,levels,'whole')})
  const report={heldout:sum(all.map(r=>r.valid)),eligible:sum(all.map(r=>r.eligible)),
    total:summarize(all,[0,1]),first:summarize(all,[0]),later:summarize(all,[1]),
    sources:Object.fromEntries(plan.target.map(k=>[k,summarize(all.filter(r=>r.cohort===k),[0,1])]))}
  check(report.total.pre.n===report.first.pre.n+report.later.pre.n&&report.heldout===62694&&
    report.total.pre.n===sum(Object.values(report.sources).map(z=>z.pre.n)),'truncated public test')
  return report
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path]=process.argv.slice(2)
  if(op==='capture'&&path){
    const raw=read(resolve(path))
    check(raw.engine===hashFile(join(root,'build/wpk2_predict')),'unexpected executable')
    freeze(resultFile,{...raw,summary:assess(raw)})
  }else check(op==='verify','forecast.mjs capture FILE | verify')
  const saved=read(resultFile)
  const s=assess(saved)
  check(sha(s)===sha(saved.summary),'changed public predictions')
  console.log('PASS human public forecast',s.heldout,s.eligible,s.total.pre.n,s.total.pre.tables)
}
