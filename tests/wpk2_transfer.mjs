import assert from 'node:assert/strict'
import {mapping,opponents,shift,project,later} from '../tools/wpk9_transfer/controller.mjs'
import {memory} from '../tools/wpk9_fusion/controller.mjs'
import {sum} from '../tools/wpk9/config.mjs'
const make=hero=>Array.from({length:9},(_,s)=>{
  if(hero===s)return null
  const row=Array(24).fill(0)
  row[0]=row[2]=1
  row[1]=+(s!==0);row[3]=+(s>2)
  return row
})
for(let seat=0;seat<9;seat++){
  const row=make(seat),peers=opponents(seat)
  for(let j=0;j<8;j++)assert.deepEqual(shift(shift(row,seat,j),seat,(8-j)%8),row)
  assert.deepEqual(shift(row,seat,3)[peers[1]],row[peers[4]])
  assert.equal(shift(row,seat,1)[seat],null)
  assert.throws(()=>shift(row,seat,8))
  assert.throws(()=>shift(row,peers[0],3))
}
assert.equal(mapping('aligned',3),3)
assert.equal(mapping('mismatch',3),0)
assert.equal(mapping('stale',3),0)
assert.equal(mapping('frozen',0),0)
assert.throws(()=>mapping('peek',3))
const seat=4,reader=memory(),prior=make(seat)
const history=Array(100).fill(prior)
const recent=shift(prior,seat,5)
const traces={}
try{
  for(const mode of ['blind','live',...later]){
    const n=['blind','live','empty'].includes(mode)?0:100
    const obs=project(reader,seat,n,mode,3)
    const feed=n?[...history,...Array(100).fill(recent)]:Array(100).fill(recent)
    const trace=[]
    for(let j=0;j<feed.length;){
      const k=j<96?24:j===96&&n?9:1
      const u=await obs.request({op:'update',first:j,seat,events:feed.slice(j,j+k)})
      assert.equal(u.completed,Math.min(j+k,feed.length))
      assert.equal(u.strength[seat],0)
      assert(u.counts[seat].every(x=>!x))
      if(mode==='blind')assert(!sum(u.strength)&&u.counts.flat().every(x=>!x))
      if(u.completed>n)trace.push([u.counts,u.strength])
      j+=k
    }
    await assert.rejects(obs.request({op:'update',first:10,seat,events:[recent]}))
    traces[mode]=trace
  }
  for(const k of ['frozen','stale'])for(const x of traces[k])assert.deepEqual(x,traces[k][0])
  assert.notDeepEqual(traces.stale[0],traces.frozen[0])
  assert.notDeepEqual(traces.mismatch.at(-1),traces.stale.at(-1))
  assert.notDeepEqual(traces.aligned.at(-1),traces.frozen.at(-1))
  assert.deepEqual(traces.live,traces.empty)
}finally{reader.close()}
console.log('PASS history transfer, 9 seats, stale vs updating, crossing hand 100, hidden cards excluded')
