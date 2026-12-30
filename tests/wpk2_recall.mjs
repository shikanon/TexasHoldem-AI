import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {reader,seatPlayer} from '../tools/wpk9_recall/controller.mjs'
import {memory} from '../tools/wpk9_fusion/controller.mjs'
import {Session} from '../tools/wpk9_session/cli.mjs'
import {seatPlayer as original} from '../tools/wpk9_pool/controller.mjs'
import {verify as initial} from '../tools/wpk9_recall/study.mjs'
import {verify as revised} from '../tools/wpk9_recall/retest.mjs'

const json=k=>JSON.parse(readFileSync('versions/wpk9-v2/recall/'+k+'.json'))
const hypotheses=variants=>{
  for(const v of variants){
    assert(v.weights.every(x=>x>=.019999&&x<=.960001))
    assert(v.postWeights.every(x=>x>=.019999&&x<=.960001))
    for(const y of [v.weights,v.postWeights])assert(Math.abs(y.reduce((a,b)=>a+b)-1)<1e-8)
  }
}
const observer=reader(),base=memory()
const packet=i=>Array.from({length:9},(_,k)=>{
  if(k===0)return null
  const x=Array(24).fill(0)
  x[0]=x[2]=1
  if(k===4?i>=90&&i<182:i%(k+1)===0)x[1]=x[3]=1
  if(x[1]&&i%2===0)x[12]=x[13]=1
  return x
})
const update=(first,n=1)=>({op:'update',seat:0,first,events:Array.from({length:n},(_,j)=>packet(j+first))})
let prev=null,count=0
try{
  for(let i=0;i<256;++i){
    const a=await observer.request(update(i)),b=await base.request(update(i))
    assert.equal(a.completed,i+1)
    assert.deepEqual(a.strength,b.strength)
    assert.equal(a.alarms,b.alarms)
    assert.equal(a.strength[0],0)
    assert(a.counts[0].every(k=>k===0))
    assert.deepEqual(a.details.map(x=>x.age),b.details.map(x=>x.age))
    for(let k=0;k<9;++k)if(a.details[k].age<10)assert.equal(a.strength[k],0)
    hypotheses(a.details)
    if(i===23)prev=a
    if(JSON.stringify(a.counts)!==JSON.stringify(b.counts))count++
    if(i===255)assert(a.details[4].resets>=2)
  }
  assert(count>220)
  assert.deepEqual(await observer.request(update(0,24)),prev)
  await assert.rejects(observer.request({...update(24),hole:'7s6s'}))
  await assert.rejects(observer.request(update(25)))
  const bad=update(0)
  bad.events[0][0]=Array(24).fill(0)
  await assert.rejects(observer.request(bad))
  const wrong=update(0)
  wrong.events[0][4][1]=9
  await assert.rejects(observer.request(wrong))
  await assert.rejects(observer.request(update(0,25)))
  assert.deepEqual(await observer.request(update(0,24)),prev)
}finally{observer.close();base.close()}

// The fixed reference uses the original decay and cap. A change alarm
// affects the common trust calculation, but never clears these counts.
const reference=reader(true),control=memory()
try{
  let samples=0,paid=0,alerts=0
  for(let i=0;i<256;i+=8){
    for(let j=i;j<i+8;++j){
      samples=.976*samples+1
      paid=.976*paid+Number(j>=90&&j<182)
    }
    const a=await reference.request(update(i,8)),b=await control.request(update(i,8))
    assert.deepEqual(a.strength,b.strength)
    assert.equal(a.alarms,b.alarms)
    alerts=a.alarms
    assert(a.details.every(d=>[d.weights,d.postWeights].every(w=>w.join()==='0,1,0')))
    const scale=Math.min(1,41/samples)
    assert(Math.abs(a.counts[4][0]-scale*samples)<1e-8)
    assert(Math.abs(a.counts[4][1]-scale*paid)<1e-8)
    assert(a.counts[0].every(k=>k===0))
  }
  assert(alerts>0&&samples>41)
  const fresh=await reference.request(update(0))
  assert.deepEqual(fresh.counts[4],packet(0)[4])
}finally{reference.close();control.close()}

const example=k=>readFileSync('versions/wpk9-v2/examples/'+k+'.jsonl','utf8').trim().split('\n').map(JSON.parse)
for(const id of ['memory1','memory2','river1','river2']){
  const items=example(id.startsWith('river')?'balance':'session')
  const agent=new Session(items[0].seat,seat=>seatPlayer(seat,id))
  const other=new Session(items[0].seat,seat=>original(seat,id))
  try{
    const ask=items.at(-1)
    for(let j=1;j<=10;++j){
      const a=await agent.accept(items[j]),b=await other.accept(items[j])
      assert.deepEqual(a,b)
    }
    // Start again with a separate validation path for a real cold decision.
    const shot={...ask,hand:11}
    const warm=await agent.accept(shot)
    assert.equal(warm.historyHands,10)
    assert(warm.actions.includes(warm.action)&&!warm.fallback&&!warm.limited)
  }finally{agent.close();other.close()}
  const cold=new Session(items[0].seat,seat=>seatPlayer(seat,id))
  const compare=new Session(items[0].seat,seat=>original(seat,id))
  try{
    const input={...items.at(-1),hand:1}
    const a=await cold.accept(input),b=await compare.accept(input)
    assert.deepEqual(a.prob,b.prob)
    assert.equal(a.action,b.action)
    assert(!a.fallback&&!a.limited)
  }finally{cold.close();compare.close()}
}
assert.equal(initial(json('result')),false)
const skip=process.argv[2]==='--before'
if(!skip){
  const r=json('retest')
  assert.equal(revised(r),r.advance)
  for(const mutate of [
    x=>x.external.counts.overlap++,
    x=>x.advance=!x.advance,
    x=>x.external.rows[0].ok++,
    x=>x.raw[1].groups.combined.learned++,
    x=>x.shards.settings.seed++,
    x=>x.evaluation.summary.lateStable.corrected.lower++
  ]){
    const bad=structuredClone(r)
    mutate(bad)
    assert.throws(()=>revised(bad))
  }
}
console.log('PASS dual clocks, 256 updates, reset and cold controls, public-only schema')
