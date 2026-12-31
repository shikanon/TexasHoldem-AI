import {check,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {head} from './heads.mjs'
import {by,design,ids} from './protocol.mjs'
import {width} from '../wpk9_offline/train.mjs'

const heads=Object.fromEntries(await Promise.all(ids.map(async id=>
  [id,await head(...(design.heads[id]??[2,1]))])))
export const train=frames=>by(ids,id=>id==='online'?null:heads[id].fit(frames))
export const mean=xs=>sum(xs)/xs.length
export const paired=(a,b,tests=1)=>{
  check(a.length===b.length&&a.length>1,'need matched groups')
  const diffs=a.map((x,i)=>x-b[i])
  return {...blockMean(diffs,critical(diffs.length-1,.025/tests)),diffs}
}
export function select(losses){
  const best=ids.reduce((a,b)=>mean(losses[b])<mean(losses[a])?b:a)
  const comparisons=by(ids,id=>paired(losses[id],losses[best]))
  const choice=ids.find(k=>comparisons[k].mean<=comparisons[k].se)
  return {best,choice,mean:by(ids,k=>mean(losses[k])),comparisons}
}
export const totals=()=>by(ids,()=>({n:0,log:0,brier:0,raise:0,paid:0}))
export function observe(models,row,groups){
  const y=row[0],x=row.slice()
  x[0]=-1
  for(const id of ids){
    const {paid,raise}=heads[id].predict(models[id],x)
    check(raise>=0&&raise<=paid&&paid<=1,'invalid distribution')
    const p=[1-paid,paid-raise,raise]
    const log=-Math.log(Math.max(1e-12,p[y]))
    const aggressive=(raise-Number(y===2))**2,enter=(paid-Number(y>0))**2
    const brier=aggressive+enter+(paid-raise-Number(y===1))**2
    for(const group of groups){
      const a=group[id]
      a.n++;a.log+=log;a.brier+=brier;a.raise+=aggressive;a.paid+=enter
    }
  }
}
export const metrics=['log','brier','raise','paid']
export const average=t=>by(ids,k=>{
  const s=t[k]
  check(s.n>0,'empty group')
  return {n:s.n,...by(metrics,key=>s[key]/s.n)}
})
export function score(models,frames){
  const group=totals()
  for(const f of frames)for(let j=0;j<f.length;j+=width)
    observe(models,f.subarray(j,j+width),[group])
  return average(group)
}
