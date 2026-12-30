// Descriptive time slices, never a promotion gate. A session has one
// carried stack trajectory per arm. Do not align later hands by stack or
// filter on the fact that a policy happened to change an action.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,read,hashFile,check,sha,sum,freeze} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
const version=join(root,'versions/wpk9-v2')
const inputs={
  sessions:['history','static','personal',630000],
  session:['session','plain','champion',1728000],
  plain:['combined','plain','champion',1728000],
  heads:['combined','heads','champion',1728000]
}
const jpath=k=>join(version,'windows',k+'.json')
function source(k){
  const [dir,base,target,total]=inputs[k]
  const study=read(join(version,dir,k+'.json')),c=study.config
  check(c.baseline===base&&Object.hasOwn(c.arms,target)&&study.replayed===total&&
    c.rotations===9&&c.hands===(k==='sessions'?250:100)&&c.switch_at===(k==='sessions'?100:50)&&
    c.history==='ledger'&&c.balance==='carry'&&c.blocks===(k==='sessions'?28:320),
    'not a continuous nine-player study')
  const ends=k==='sessions'?[10,25,50,100,110,125,150,200,250]:[10,25,50,60,75,100]
  return {study,base,target,c,ends}
}
function analyze(data,info){
  const {c,ends}=info
  const t=critical(c.blocks-1,.025)
  return c.lineups.map((label,j)=>{
    const panel=data.map(row=>row[j])
    const slice=(start,end)=>{
      const z=panel.map(x=>x.slice(start,end+1).reduce((out,cell)=>cell.map((v,n)=>v+out[n]),[0,0,0]))
      const first=1+(ends[start-1]||0),last=ends[end],size=last-first+1
      const factor=100/(c.rotations*6*size)
      const mean=i=>sum(z.map(a=>a[i]))*factor/c.blocks
      return {first,last,count:size*c.rotations*c.blocks,base:mean(0),target:mean(1),
        changedPaths:sum(z.map(a=>a[2])),diff:blockMean(z.map(a=>(a[1]-a[0])*factor),t)}
    }
    return {label,parts:ends.map((_,i)=>slice(i,i)),all:slice(0,ends.length-1),
      afterTen:slice(1,ends.length-1),untilSwitch:slice(1,ends.indexOf(c.switch_at)),
      afterSwitch:slice(ends.indexOf(c.switch_at)+1,ends.length-1)}
  })
}
function verify(r,k,info=source(k)){
  const {study,c,ends,base,target}=info
  check(r.format==='wpk2-temporal-1'&&r.group===k&&r.records===study.records&&
    r.source===hashFile(import.meta.filename)&&r.data.length===c.blocks&&
    r.data.every(row=>row.length===c.lineups.length&&row.every(p=>p.length===ends.length&&
      p.every((x,i)=>x.length===3&&x.every(Number.isSafeInteger)&&x[2]>=0&&
        x[2]<=c.rotations*(ends[i]-(ends[i-1]||0)))))&&
    sha(analyze(r.data,info))===sha(r.summary),'inconsistent time slices')
  for(const [j,p] of study.panels.entries()){
    const s=r.summary[j],x=p.arms[base],y=p.arms[target]
    const values=r.data.map(row=>sum(row[j].map(z=>z[1]-z[0]))*100/(c.rotations*c.hands*6))
    check(s.label===p.label&&s.all.count===y.hands&&x.hands===y.hands&&
      Math.abs(s.all.base-x.bb100)<1e-7&&Math.abs(s.all.target-y.bb100)<1e-7&&
      Math.abs(s.all.diff.mean-y.delta95.mean)<1e-7&&
      values.every((d,i)=>Math.abs(y.pairedBlocks[i]-d)<1e-6)&&
      Math.abs(sum(s.parts.map(x=>x.count*x.diff.mean))/s.all.count-y.delta95.mean)<1e-7,
      'time slices do not recover paired scores')
  }
  console.log('PASS',k,r.summary.map(p=>[p.label,p.parts[0].changedPaths,p.afterTen.diff.mean.toFixed(2)]))
  return r.summary
}
function capture(k,path){
  const info=source(k),{study,c,ends,base,target}=info
  const plan=read(join(path,'plan.json'))
  check(sha(c)===sha(plan.config)&&study.plan===sha(plan),'wrong raw trial')
  const digests=[],data=[]
  for(const b of blocks(path,plan)){
    digests.push(sha(b))
    data.push(b.panels.map((p,j)=>{
      const a=p.results[base],d=p.results[target]
      check(p.label===c.lineups[j]&&a.length===9&&d.length===9,'unscheduled seating')
      const totals=ends.map(()=>[0,0,0])
      for(const w of a){
        const z=d.find(t=>t.rot===w.rot)
        check(z?.cards===w.cards&&w.ledger.length===c.hands&&z.ledger.length===c.hands,
          'mismatched session records')
        const seat=(w.rot+2)%9
        for(let i=0;i<c.hands;i++){
          const pair=[w.ledger[i],z.ledger[i]],g=totals[ends.findIndex(n=>n>i)]
          for(let m=0;m<2;m++)g[m]+=pair[m].net[seat]
          // Compare complete public sequences for this hand, not solely
          // hero actions. Different prior stacks can alter either route.
          g[2]+=Number(JSON.stringify(pair[0].request.actions)!==JSON.stringify(pair[1].request.actions))
        }
      }
      return totals
    }))
  }
  check(study.records===sha(digests),'wrong block digest')
  const evidence={format:'wpk2-temporal-1',source:hashFile(import.meta.filename),group:k,
    records:study.records,data,summary:analyze(data,info)}
  verify(evidence,k,info)
  return evidence
}
export const windows=k=>verify(read(jpath(k)),k)
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,key,dir]=process.argv.slice(2)
  if(op==='verify')for(const k of (key?[key]:Object.keys(inputs)))windows(k)
  else if(op==='capture'&&Object.hasOwn(inputs,key)&&dir)freeze(jpath(key),capture(key,resolve(dir)))
  else throw Error('windows.mjs capture KEY FINISHED_DIR or verify [KEY]')
}
