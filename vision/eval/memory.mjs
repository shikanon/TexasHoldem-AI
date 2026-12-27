import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const exec=promisify(execFile)
// Numeric process tree only. Sum of RSS can double count shared pages.
async function sample(){
  const {stdout}=await exec('/bin/ps',['-axo','pid=,ppid=,rss='],{maxBuffer:8*1024*1024,timeout:1000})
  const rows=stdout.trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number))
  const family=new Set([process.pid])
  let n=0
  while(n!==family.size){
    n=family.size
    for(const [pid,parent] of rows)if(family.has(parent))family.add(pid)
  }
  const sum=rows.reduce((v,[pid,,rss])=>v+(family.has(pid)?rss:0),0)
  return sum>0?Math.round(sum/1024):null
}
export async function memory(){
  const values=[],read=()=>sample().catch(()=>null)
  const baseline=await read()
  let ui=null,timer,busy=null
  const collect=async()=>{const v=await read();if(v!==null)values.push(v)}
  return {
    async start(){
      ui=await read()
      timer=setInterval(()=>{
        if(!busy)busy=collect().finally(()=>{busy=null})
      },3000)
      timer.unref()
    },
    async stop(){
      clearInterval(timer)
      await busy
      if(ui!==null)await collect()
      const peak=values.length?Math.max(...values):null
      const stable=values.length<5?null:values.slice(2).sort((a,b)=>a-b)[Math.floor((values.length-2)/2)]
      return {unit:'MiB',metric:'tree RSS sum',samples:values.length,baseline,ui,peak,stable,
        peakAdditional:ui&&peak?peak-ui:null,stableAdditional:ui&&stable?stable-ui:null,
        last:values.at(-1)??null,drift:values.length>=5?values.at(-1)-values[2]:null}
    }
  }
}
