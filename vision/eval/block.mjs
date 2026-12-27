// A single short-lived experiment process releases Vite, Chromium transport
// buffers and native heaps before the next independent table is created.
import {run} from '../run.mjs'
if(!process.send)throw Error('start via suite.mjs')
const controller=new AbortController()
for(const sig of ['SIGINT','SIGTERM','disconnect'])process.once(sig,()=>controller.abort())
process.once('message',async cfg=>{
  try {
    const {report}=await run({...cfg,signal:controller.signal,
      onProgress:({n,frames,replies})=>{
        if(n%50===0&&process.connected)process.send({n,frames,replies})
      }})
    if(process.connected)process.send({report},()=>process.disconnect())
  }catch{
    if(process.connected)process.disconnect()
    process.exitCode=1
  }
})
