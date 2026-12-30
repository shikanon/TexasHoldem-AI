import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {read,root,check} from '../wpk9/config.mjs'
import {verify} from './study.mjs'
import {verify as match} from './trial.mjs'
const [out,mode]=process.argv.slice(2)
const path=join(root,'versions/wpk9-v2/envelope')
const snapshot=k=>read(join(path,k+'.json'))
const preview=Boolean(mode&&mode!=='--check')
const duel=preview?read(join(resolve(mode),'result.json')):snapshot('match')
const scores=match(duel,preview)
const sample=k=>{
  const data=snapshot(k)
  verify(data,k)
  const rows=data.rows.map(r=>{
    const {label,block,completed,pot,view}=r
    const {seat,button,actions,board}=view
    return {label,block,completed,pot,seat,button,actions,board,stats:r.generations.map(g=>({
      rival:g.ra.rival,trust:g.ra.trust,budget:g.ra.budget,fit:g.fit,
      models:['before','after'].map((p,i)=>{
        const t=g.e[p]
        return {weight:t.weight,risks:[t.original,t.conditioned,Math.max(...g.transfer.map(x=>x[i])),
          t.bound,t.stress4,t.peak]}
      })
    }))}
  })
  return {rows}
}
const data={preview,development:sample('development'),holdout:preview?null:sample('holdout'),
  match:{scores,total:duel.verified,model:duel.inputs.id,blocks:duel.config.blocks,
    rotation:duel.config.rotations,labels:duel.config.lineups,
    counts:duel.panels.map(p=>p.arms.envelope.profiles.observation.signals.stress)}}
const src=readFileSync(new URL('report.html',import.meta.url),'utf8')
check(src.split('__ENVELOPE__').length===2,'invalid template')
const result=src.replace('__ENVELOPE__',()=>JSON.stringify(data).replace(/</g,'\\u003c'))
if(mode==='--check')check(readFileSync(resolve(out),'utf8')===result,'altered risk page')
else writeFileSync(resolve(out),result,{flag:'wx'})
console.log('PASS risk report',data.holdout?.rows.length??'preview',data.match.total)

