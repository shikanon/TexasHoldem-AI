// Selected exploratory batches. These runs may influence selection. Never
// combine them with the fresh study, even for the same method and lineup.
import {join} from 'node:path'
import {check,freeze,read,sha,sum,hashFile,line} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
const [base,out,...ids]=process.argv.slice(2)
check(base&&out&&ids.length,'usage: development.mjs DIR NEW.json RUN ...')

function batch(id) {
  const dir=join(base,id)
  const r=read(join(dir,'results.json'))
  const plan=read(join(dir,'plan.json'))
  const c=r.config
  check(r.plan===sha(plan)&&c.phase!=='holdout'&&sha(c)===sha(plan.config),'unexpected batch')
  const names=Object.fromEntries(c.lineups.map(k=>[k,line(c,k)]))
  const reduced=({weights,binary,...other})=>({
    ...other,...(weights?{weights:plan.inputs.sources[weights]}:{}),
    ...(binary?{engine:binary.split('/').at(-1),executable:plan.inputs.sources[binary]}:{})
  })
  const roles=obj=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,reduced(v)]))
  const panels=r.panels.map(p=>({
    room:p.room,table:p.label,arms:Object.fromEntries(Object.entries(p.arms).map(([k,r])=>{
      const {hands,bb100,absolute95,delta95,profit100,es5,latencyMs,search}=r
      const {searched=0,changed=0,trigger_terminal=0}=r.profiles.tags||{}
      return [k,{hands,bb100,absolute95,delta95,profit100,es5,latencyMs,search,searched,changed,trigger_terminal}]
    }))
  }))
  return {id,source:'Trainer',phase:c.phase,plan:r.plan,records:r.records,seed:c.seed,
    blocks:c.blocks,rotations:c.rotations,hands:c.hands,jobs:c.jobs,replayed:r.replayed,
    baseline:c.baseline,names,guests:roles(c.guests),arms:roles(c.arms),panels}
}

function arena(id){
  const src=join(base,id+'.result')
  const r=read(src)
  const {settings:c}=r
  const baseline=c.arms[0]
  const t=critical(c.blocks-1,.025)
  let replayed=0
  const panels=r.panels.map(p=>{
    const blocks=key=>{
      const a=p.arms[key]
      check(a.length===c.blocks*c.rotations&&a.every(v=>v[1]===100),'incomplete arena')
      return Array.from({length:c.blocks},(_,i)=>
        sum(a.slice(i*c.rotations,(i+1)*c.rotations).map(v=>v[0]))/(6*c.rotations))
    }
    const ref=blocks(baseline)
    return {room:p.room,table:p.table,arms:Object.fromEntries(c.arms.map(k=>{
      const a=blocks(k),rows=p.arms[k],n=rows.length,hands=n*100
      const absolute95=blockMean(a,t),delta95=blockMean(a.map((v,i)=>v-ref[i]),t)
      const ordered=rows.map(v=>v[0]/6).sort((a,b)=>a-b)
      const es5=-sum(ordered.map((v,i)=>v*Math.min(1,Math.max(0,n/20-i))))/(n/20)
      const profit100=ordered.filter(x=>x>0).length/n
      replayed+=hands
      return [k,{hands,bb100:absolute95.mean,absolute95,delta95,profit100,es5}]
    }))}
  })
  return {id,source:'C++',phase:'development',seed:c.seed,records:hashFile(src),blocks:c.blocks,
    rotations:c.rotations,hands:100,jobs:c.jobs,replayed,baseline,names:c.tables,
    arms:c.arms,digests:r.digests,panels}
}
const experiments=ids.map(id=>id.startsWith('cross')?arena(id):batch(id))
const replayed=sum(experiments.map(r=>r.replayed))
freeze(out,{format:'wpk2-development-1',phase:'exploration',replayed,experiments})
console.log(experiments.length,replayed)
