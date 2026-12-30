// Ridge logistic regression. A row is one prefix, never an independent
// outcome. All appearances of one deal block stay in the same partition.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,check,sha,hashFile,read,freeze,sum} from '../wpk9/config.mjs'
import {rates,estimate} from './reader.mjs'
import {contract,groups,days} from './features.mjs'

export const dir=join(root,'versions/wpk9-v2/selector'),file=k=>join(dir,k+'.json')
const mean=a=>sum(a)/a.length
const v=n=>Array(n).fill(0)
const ridge=.015
const recipe=()=>({header:contract(),trainer:hashFile(import.meta.filename),ridge,
  target:'Peers',iterations:14,split:'blocks 0-15 for fitting, 16-19 for diagnostic only'})
function solve(A,y){
  const n=y.length
  for(let i=0;i<n;i++){
    check(A[i][i]>1e-9,'invalid logistic Hessian')
    for(let j=i+1;j<n;j++){
      const k=A[j][i]/A[i][i]
      for(let z=i;z<n;z++)A[j][z]-=k*A[i][z]
      y[j]-=k*y[i]
    }
  }
  const step=v(n)
  for(let i=n-1;i>=0;i--){
    let r=y[i]
    for(let j=i+1;j<n;j++)r-=A[i][j]*step[j]
    step[i]=r/A[i][i]
  }
  return step
}
function train(samples,expert){
  const X=samples.map(r=>r[5][expert]),n=X.length
  const center=X[0].map((_,k)=>mean(X.map(r=>r[k])))
  const scale=center.map((x,k)=>Math.max(.01,Math.sqrt(mean(X.map(r=>(r[k]-x)**2)))))
  const features=X.map(x=>[1,...x.map((z,k)=>(z-center[k])/scale[k])])
  const y=samples.map(r=>+(r[1]==='Peers'))
  const d=center.length+1,coef=v(d)
  let norm=Infinity
  for(let epoch=0;epoch<14;epoch++){
    const h=Array.from({length:d},()=>v(d)),g=v(d)
    for(let k=1;k<d;k++){h[k][k]=n*ridge;g[k]=n*ridge*coef[k]}
    for(let i=0;i<n;i++){
      const x=features[i]
      let z=0
      for(let j=0;j<d;j++)z+=coef[j]*x[j]
      const p=1/(1+Math.exp(-z)),w=p*(1-p)
      for(let k=0;k<d;k++){
        g[k]+=(p-y[i])*x[k]
        for(let j=0;j<d;j++)h[k][j]+=w*x[k]*x[j]
      }
    }
    norm=Math.max(...g.map(Math.abs))/n
    if(norm<1e-10)break
    const step=solve(h,g)
    for(let k=0;k<d;k++)coef[k]-=step[k]
  }
  check(norm<1e-8,'did not converge')
  return {mean:center,scale,coef}
}
function diagnostic(data,models){
  const values=data.map(([,name,,,day,vectors])=>{
    const p=mean(models.map((m,i)=>estimate(m,vectors[i])))
    const y=+(name==='Peers')
    return {day,name,p,y,loss:-Math.log(Math.max(y?p:1-p,1e-14))}
  })
  const report=v=>({n:v.length,positive:sum(v.map(r=>r.y)),
    mean:mean(v.map(r=>r.p)),brier:mean(v.map(r=>(r.y-r.p)**2)),
    loss:mean(v.map(r=>r.loss)),detected:v.filter(x=>x.p>=.7&&x.y).length,
    false:v.filter(x=>x.p>=.7&&!x.y).length})
  return {overall:report(values),byGroup:Object.fromEntries(groups.map(k=>[k,report(values.filter(r=>r.name===k))])),
    byLength:Object.fromEntries(days.map(k=>[k,report(values.filter(r=>r.day===k))]))}
}
function fit(path){
  const {header,data}=read(path)
  check(sha(header)===sha(contract())&&data.length===header.rows,'wrong data')
  const seen=new Set()
  for(const row of data){
    const [b,label,id,rot,day,vectors]=row
    const k=row.slice(0,5).join()
    check(!seen.has(k)&&Number.isInteger(b)&&b>=0&&b<20&&groups.includes(label)&&header.ids.includes(id)&&
      Number.isInteger(rot)&&rot>=0&&rot<9&&days.includes(day)&&vectors.length===2&&
      vectors.every(v=>v.length===24&&v.every(z=>Number.isFinite(z)&&z>=0&&z<=1)),'bad feature row')
    seen.add(k)
  }
  const inputs=data.filter(r=>r[0]<16),remaining=data.filter(r=>r[0]>=16)
  const models=rates.map((_,k)=>train(inputs,k))
  const h={format:'wpk9-style-model-1',recipe:recipe(),features:hashFile(path),models,
    train:diagnostic(inputs,models),check:diagnostic(remaining,models)}
  return h
}
export function verify(){
  const record=read(file('weights'))
  check(record.format==='wpk9-style-model-1'&&sha(record.recipe)===sha(recipe())&&
    /^[0-9a-f]{64}$/.test(record.features)&&record.models.length===2&&
    record.models.every(m=>m.mean.length===24&&m.scale.length===24&&m.coef.length===25&&
      [...m.mean,...m.scale,...m.coef].every(Number.isFinite)&&m.scale.every(x=>x>0))&&
    record.train.overall.n===8640&&record.check.overall.n===2160&&
    record.check.overall.positive===432&&record.check.overall.brier<.16&&
    record.check.overall.loss<-.2*Math.log(.2)-.8*Math.log(.8),'invalid table observer')
  return record
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path]=process.argv.slice(2)
  check(['fit','verify','retrain'].includes(op),'fit DATA, retrain DATA or verify')
  if(op==='fit')freeze(file('weights'),fit(path))
  if(op==='retrain')check(sha(fit(path))===sha(read(file('weights'))),'fit changed')
  console.log('PASS development sample only',verify().check.overall,hashFile(file('weights')))
}
