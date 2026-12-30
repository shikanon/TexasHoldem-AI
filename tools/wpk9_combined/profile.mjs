// Measure CLI + descendants. Do not include a separately started LLM server.
// Sampling RSS can miss short spikes and double-count shared memory.
import {spawn,execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {root,check,freeze} from '../wpk9/config.mjs'
const [out,command,...args]=process.argv.slice(2)
check(out&&!existsSync(out)&&command==='trial',
  'node tools/wpk9_combined/profile.mjs NEW_STATS.json trial OUTPUT CONTROL')
const ps=promisify(execFile)
const started=performance.now()
const child=spawn(process.execPath,[join(root,'tools/wpk9_combined/trial.mjs'),command,...args],{stdio:'inherit'})
const done=new Promise((res,rej)=>{child.once('exit',(code,signal)=>res({code,signal}));child.once('error',rej)})
const signals=['SIGINT','SIGTERM']
for(const s of signals)process.on(s,()=>child.kill(s))
let peakKiB=0,samples=0,largestTree=0
const delay=()=>new Promise(resolve=>setTimeout(resolve,200))
try{
  do{
    const {stdout}=await ps('ps',['-A','-o','pid=,ppid=,rss='],{maxBuffer:4*1024*1024})
    const tree=new Map()
    for(const row of stdout.trim().split('\n')){
      const [pid,parent,kib]=row.trim().split(/\s+/).map(Number)
      if(!Number.isFinite(kib))continue
      tree.set(pid,{parent,kib})
    }
    let count=0,total=0
    for(const [pid,{kib}] of tree){
      let p=pid
      for(let i=0;p>0&&i<=tree.size;i++){
        if(p===child.pid){count++;total+=kib;break}
        p=tree.get(p)?.parent
      }
    }
    if(count){samples++;peakKiB=Math.max(total,peakKiB);largestTree=Math.max(count,largestTree)}
    if(child.exitCode==null&&child.signalCode==null)await Promise.race([delay(),done])
  }while(child.exitCode==null&&child.signalCode==null)
  const {code,signal}=await done
  freeze(out,{command,code,signal,elapsedMs:performance.now()-started,peakKiB,samples,largestTree})
  process.exitCode=code??1
}finally{
  if(child.exitCode==null&&child.signalCode==null)child.kill('SIGTERM')
}
