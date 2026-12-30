import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {historyWorker} from '../tools/wpk9_drift/agent.mjs'

const w=historyWorker(),seat=4
const samples=Array.from({length:192},(_,t)=>Array.from({length:9},(_,i)=>{
  if(i===seat)return null
  const a=Array(24).fill(0)
  const raise=(t<81||t>148)?i%2===1:i%2===0
  a[0]=a[2]=a[4]=1
  a[1]=a[3]=a[5]=+raise
  return a
}))
try{
  const update=(first,events,extra={})=>w.request({op:'update',first,seat,events,...extra})
  for(const bad of [{show:[]},{board:'2h3s4s'},{net:[0]}])
    await assert.rejects(update(0,samples.slice(0,1),bad))
  await assert.rejects(update(0,samples.slice(0,1).map(row=>row.map(x=>x??row[0]))))
  await assert.rejects(update(3,samples.slice(0,1)))
  const bySeat=samples[0].map((_,s)=>s===seat?null:JSON.parse(execFileSync('build/wpk2_guard',[],
    {input:JSON.stringify(samples.map(x=>x[s])),encoding:'utf8'})))
  let calls=0
  for(const length of [1,19,24]){
    let last
    for(let i=0;i<samples.length;i+=length){
      const chunk=samples.slice(i,i+length)
      const r=await update(i,chunk)
      const t=i+chunk.length-1
      assert.equal(r.completed,t+1)
      for(let s=0;s<9;s++){
        if(s!==seat)assert.deepEqual(r.counts[s],bySeat[s][t].counts)
        else assert(r.counts[s].every(x=>x===0))
      }
      last=r
      calls++
    }
    assert(last.alarms>=16)
  }
  console.log('PASS public change filter',calls,'exact cross-checks, reset and hidden field rejection')
}finally{w.close()}
