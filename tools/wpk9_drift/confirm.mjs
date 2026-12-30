import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {check,sha,sum,hashFile,root,freeze,read} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {verify as original} from './measure.mjs'
const cfg='versions/wpk9-v2/config/guard.json',base='versions/wpk9-v2/config/drift.json'
const c=read(join(root,cfg)),exe=join(root,'build/wpk2_guard')
const address=join(root,'versions/wpk9-v2/drift/transfer.json')
const groups=['steady','swap','reverse','gradual']
const keys=['counts','armed','alarms','before','within20','after']
const names=['all','cold','steady','steadyLate','swap20','swapLate','reverse20','reverseLate',
  'gradual20','gradualLate','change20']
const binding=()=>Object.fromEntries([cfg,base,c.prior,'tools/wpk9_drift/transfer.cpp','tools/wpk9_drift/confirm.mjs',
 'include/wpk9_drift/filter.hpp','include/wpk9_drift/guard.hpp','include/wpk9_history/style.hpp',
 'include/wpk9_v2/simulation.hpp','include/wpk9_v2/belief.hpp'].map(k=>[k,hashFile(join(root,k))]))
const estimate=v=>blockMean(v,critical(v.length-1,.025))
function summarize(rows){
  const frequency=Object.fromEntries(groups.map((name,j)=>[name,Object.fromEntries(
    keys.map(k=>[k,sum(rows.map(r=>r[k][j]))]))]))
  const results=Object.fromEntries(names.map(k=>{
    const metrics=rows.map(x=>x.metrics[k])
    const gain=m=>estimate(metrics.map(z=>z.stable-z[m]))
    return [k,{actions:sum(metrics.map(x=>x.n)),stable:estimate(metrics.map(z=>z.stable)),
      softGain:gain('soft'),improvement:gain('guard')}]
  }))
  const {all,steady,swap20,change20}=results,t=c.advance
  const gates={allLower:all.improvement.lower>t.allLower,minimum:all.improvement.mean>=t.allMin,
    steady:steady.improvement.lower>t.steadyLower,
    afterChange:change20.improvement.lower>t.change20Lower,swap:swap20.improvement.mean>t.swap20Mean}
  return {frequency,results,gates,trial:Object.values(gates).every(Boolean),
    hands:c.groups*c.episodes*c.hands,affected:sum(rows.map(x=>x.affected))}
}
export function verify(r=read(address)){
  const first=original()
  check(!first.advance.adaptive&&!first.advance.fast&&r.format==='wpk2-change-evaluation-1'&&
    sha(r.source)===sha(binding())&&r.rows.length===c.groups&&r.rows.every((x,i)=>{
      const m=x.metrics
      return x.id===i&&x.affected<=m.all.n&&m.cold.stable===m.cold.soft&&m.cold.stable===m.cold.guard&&
        m.change20.n===m.reverse20.n+m.swap20.n&&groups.every((k,a)=>
        keys.every(id=>Number.isInteger(x[id][a])&&x[id][a]>=0)&&x.counts[a]===(a?32:96)&&
        x.alarms[a]>=x.armed[a]&&x.armed[a]<=x.counts[a]&&x.before[a]<=x.armed[a]&&
        x.after[a]<=x.armed[a]&&x.within20[a]<=x.after[a])&&names.every(k=>m[k].n>0&&
        m[k].stable>0&&m[k].soft>0&&m[k].guard>0)
    })&&sha(summarize(r.rows))===sha(r.summary),'guard transfer evidence changed')
  console.log('PASS',r.summary.hands,'fresh hands',r.summary.results.all.actions,
    'decisions',r.summary.gates)
  return r.summary
}
async function run(dir){
  const source=binding(),binary=hashFile(exe),rows=[]
  freeze(join(dir,'protocol.json'),{source,binary})
  const p=spawn(exe,[cfg,base],{cwd:root,stdio:['ignore','pipe','inherit']})
  const done=new Promise((ok,no)=>{p.once('exit',ok);p.once('error',no)})
  for await(const line of createInterface({input:p.stdout})){
    const block=JSON.parse(line)
    check(block.id===rows.length,'out of order block')
    rows.push(block)
    console.log(new Date().toISOString(),'transfer',rows.length+'/'+c.groups)
  }
  check(await done===0&&binary===hashFile(exe),'changed or failed evaluator')
  const r={format:'wpk2-change-evaluation-1',source,binary,rows,summary:summarize(rows)}
  verify(r)
  freeze(join(dir,'evidence.json'),r)
  if(!existsSync(address))freeze(address,r)
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [op,path]=process.argv.slice(2)
  if(op==='verify')verify()
  else if(op==='run'&&path)await run(resolve(path))
  else throw Error('expected run NEW_DIRECTORY | verify')
}
