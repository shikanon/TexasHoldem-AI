import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {train,example,predict,compare,maximum,width} from '../tools/wpk9_offline/train.mjs'
import {TrainingService} from '../tools/wpk9_offline/service.mjs'
import {LearningBook} from '../tools/wpk9_offline/controller.mjs'
import {OnlineFilter} from '../tools/wpk9_recalibrated/mixture.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'

const prior={paid:.35,raise:.21,weights:[.25,.25,.25,.25]}
const frame=y=>Float64Array.from(Array.from({length:8},(_,i)=>example(prior,i,y)).flat())
const folds=frame(0),raises=frame(2),blank=new Float64Array()
const observations=(row,n)=>Array.from({length:n},()=>row)
const repeat=(service,n,row)=>{for(let i=0;i<n;i++)service.commit(row)}
const prefix=observations(folds,80),validation=observations(folds,20)
const good=train([...prefix,...validation]),bad=train([...prefix,...observations(raises,20)])
assert.deepEqual(good.beta,bad.beta)
assert.equal(good.eligible,true)
assert.equal(bad.eligible,false)
assert.equal(good.seen,640)
assert.equal(good.hold.n,160)
assert.ok(!train(observations(blank,100)).eligible)
assert.throws(()=>train(observations(folds,maximum+1)))
assert.throws(()=>train([...prefix,new Float64Array(width+1)]))
assert.throws(()=>train([...prefix,folds.with(1,NaN)]))
for(const input of [folds,raises]){
  const pred=predict(good.beta,input)
  assert.ok(pred.raise>0&&pred.raise<pred.paid&&pred.paid<prior.paid)
}
assert.ok(compare(validation,null,good.beta).gain>0)
const real=new TrainingService()
try{
  repeat(real,99,folds)
  assert.ok(!real.status().training)
  real.commit(folds)
  assert.ok(real.status().training)
  const deadline=performance.now()+8000
  while(real.status().training&&performance.now()<deadline)await sleep(5)
  assert.equal(real.status().pendingThrough,100)
  repeat(real,49,folds)
  assert.equal(real.status().activeThrough,0)
  real.commit(folds)
  assert.equal(real.status().activeThrough,100)
  assert.deepEqual(real.current.beta,good.beta)
  repeat(real,50,raises)
  assert.equal(real.status().activeThrough,0)
  assert.equal(real.status().rolledBack,1)
  assert.equal(real.audit().events[0].revertedAt,200)
}finally{real.close()}
class Mock extends EventEmitter{
  postMessage(x){this.x=x}
  terminate(){this.dead=true}
  answer(r){this.emit('message',{through:this.x.through,...r,computeMs:1})}
}
const workers=[]
const service=new TrainingService(()=>{
  const w=new Mock();workers.push(w);return w
})
try{
  repeat(service,100,folds)
  repeat(service,35,raises)
  workers[0].answer(good)
  repeat(service,15,raises)
  assert.equal(service.status().rejected,1)
  assert.equal(service.status().activeThrough,0)
  repeat(service,100,folds)
  assert.ok(workers[0].dead)
  assert.equal(service.status().late,1)
  repeat(service,50,folds)
  workers[0].answer(good)
  assert.equal(service.status().trained,1)
  workers[1].answer({...good,beta:[NaN]})
  assert.equal(service.status().failures,2)
  repeat(service,100,folds)
  workers[2].emit('error',new Error('worker exited'))
  assert.equal(service.status().failures,3)
  repeat(service,100,folds)
  workers[3].answer(good)
  repeat(service,50,folds)
  assert.equal(service.status().activeThrough,500)
  repeat(service,50,folds)
  workers[3].answer(good)
  repeat(service,50,folds)
  assert.equal(service.status().activeThrough,500) // cannot displace identical incumbent
  repeat(service,maximum,folds)
  assert.equal(workers.at(-1).x.frames.length,maximum)
  assert.ok(service.audit().events.length<=64)
}finally{service.close()}
assert.throws(()=>service.commit(folds))

const reader=new Worker({binary:'build/wpk2_public'}),spy=new Mock()
const book=new LearningBook({service:new TrainingService(()=>spy),exclude:1})
try{
  const partial=Array(9).fill(null)
  const first=book.begin({hand:1,roster:partial.with(2,'member')})
  const receipt=await reader.request({op:'complete',button:8,stack:Array(9).fill(600),
    actions:[[2,'r30'],...[3,4,5,6,7,8,0,1].map(i=>[i,'f'])]})
  assert.throws(()=>first.commit({...receipt,sequence:2}))
  assert.equal(book.status().hands,0)
  first.commit(receipt)
  assert.throws(()=>first.commit(receipt))
  const moved=book.begin({hand:2,roster:partial.with(2,'new').with(4,'member')})
  const q={seat:1,button:8,board:''},p=moved.project(q),old=new OnlineFilter()
  old.update(1,7)
  assert.equal(p.forecast[4][1],old.forecast(2).raise)
  assert.equal(p.forecast[2][1],0)
  moved.commit(receipt)
  const dup=book.begin({hand:3,roster:partial.with(2,'new').with(4,'new')})
  assert.ok(dup.project(q).forecast.flat().every(x=>!x))
  dup.commit(receipt)
  const aliases=Array.from({length:9},(_,s)=>'private-member-'+s)
  for(let hand=4;hand<=100;hand++)
    book.begin({hand,roster:aliases}).commit(receipt)
  const {frames}=spy.x
  assert.equal(frames.length,100)
  assert.equal(frames[2].length,0)
  assert.deepEqual([...frames[0]],example(prior,3,2))
  assert.equal(frames[3].length,8*width)
  assert.ok(frames.every(f=>f instanceof Float64Array))
  assert.doesNotMatch(JSON.stringify(book.audit()),/private-member|beta|board|hole/)
}finally{book.close();reader.close()}
console.log('PASS chronological training, fixed prospective gate, rollback, stale and failed workers, identity and bounded history')

