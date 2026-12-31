import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {example} from '../tools/wpk9_offline/train.mjs'
import {TrainingService,acquire} from '../tools/wpk9_full/service.mjs'
import {archive,readSnapshot} from '../tools/wpk9_full/archive.mjs'
import {fit} from '../tools/wpk9_full/model.mjs'

const dir=mkdtempSync(join(tmpdir(),'wpk9-history-'))
const directory=join(dir,'delay'),jobs=[]
const frame=y=>Float64Array.from(example({paid:.35,raise:.21,weights:[.25,.25,.25,.25]},1,y))
const fold=frame(0),raise=frame(2)
function spawn(options){
  assert.deepEqual(Object.keys(options).sort(),['file','through'])
  const job=Object.assign(new EventEmitter(),options,{terminate(){this.dead=true}})
  jobs.push(job)
  return job
}
function answer(job,patch={}){
  const {file,through}=job
  const frames=readSnapshot(file,through)
  job.emit('message',{...fit(frames),through,fitMs:4,readMs:1,...patch})
}
let service
function add(n,f=fold){for(let i=0;i<n;i++)service.commit(f)}
const state=()=>service.status()
const reopen=()=>{
  service?.close()
  service=new TrainingService({directory,spawn})
}
async function wait(){
  const deadline=performance.now()+15000
  while(state().training&&performance.now()<deadline)await sleep(10)
  assert.equal(state().training,false)
  assert.equal(state().failures,0)
}
try{
  reopen()
  assert.throws(()=>new TrainingService({directory,spawn}),/locked/)
  for(const bad of [[],new Float64Array(1),frame(-1),frame(3),fold.with(6,NaN),fold.with(2,.9)])
    assert.throws(()=>service.commit(bad))
  assert.equal(state().hands,0)
  // Lag by more than two entire ticks. Even a long fit must get a new,
  // contiguous validation period. None of the backlog enters the verdict.
  add(100)
  add(217,raise)
  assert.equal(jobs.length,1)
  assert.equal(state().trainingThrough,100)
  assert.equal(state().queuedThrough,317)
  assert.equal(jobs[0].dead,undefined)
  answer(jobs[0])
  assert.equal(state().pendingThrough,100)
  assert.equal(state().validationHands,0)
  add(31)
  reopen()
  assert.equal(state().validationHands,31)
  add(18)
  assert.equal(service.current,null)
  add(1)
  assert.equal(service.current.through,100)
  assert.equal(state().trainingThrough,367)
  assert.equal(state().modelType,'gbdt')
  assert.equal(jobs.length,2)
  assert.equal(state().queuedThrough,0)
  const frames=readSnapshot(jobs[1].file,367)
  assert.deepEqual(frames[0],fold)
  assert.deepEqual(frames[316],raise)
  assert.deepEqual(frames.at(-1),fold)
  // Interrupted job resumes on open. Stale messages and bad results
  // must leave the incumbent intact.
  reopen()
  assert.ok(jobs[1].dead)
  assert.equal(state().trainingThrough,367)
  answer(jobs[1])
  assert.equal(state().trained,1)
  answer(jobs[2],{fitRows:366})
  assert.equal(state().failures,1)
  assert.equal(service.current.through,100)
  add(33,raise)
  jobs[3].emit('error',new Error('worker stopped'))
  assert.equal(state().failures,2)
  add(17,raise)
  assert.equal(state().rolledBack,1)
  assert.equal(service.current,null)
  reopen()
  assert.equal(state().rolledBack,1)
  assert.equal(service.current,null)
  assert.equal(state().training,false)
  add(83)
  answer(jobs[4],{model:{}})
  assert.equal(state().failures,3)
  add(100)
  answer(jobs[5],{through:599})
  assert.equal(state().failures,4)
  assert.equal(state().hands,600)
  service.close()
  assert.throws(()=>service.commit(fold))
  const lease=acquire(directory),other=acquire(directory)
  assert.equal(lease.service,other.service)
  other.release();other.release()
  assert.equal(lease.service.status().hands,600)
  lease.release()

  // End-to-end with real threads. Snapshot size exceeds the old 5,000 cap.
  // One hand deliberately has no opportunities. Count hands and rows separately.
  const large=join(dir,'uncapped'),db=archive(large)
  try{
    db.transaction(()=>{
      db.insert(1,new Float64Array())
      for(let i=2;i<=5100;i++)db.insert(i,fold)
    })
    assert.throws(()=>db.transaction(()=>{db.insert(5101,raise);db.insert(5101,fold)}))
    assert.equal(db.totals().hands,5100)
  }finally{db.close()}
  service=new TrainingService({directory:large})
  await wait()
  assert.equal(state().trainedThrough,5100)
  assert.equal(state().trainedRows,5099)
  const v=service.audit().last.validation
  assert.equal(v.trainHands,4080)
  assert.equal(v.holdRows,1020)
  assert.equal(v.trainRows+v.holdRows,5099)
  assert.equal(state().pendingThrough,5100)
  add(50)
  assert.equal(state().activeThrough,5100)
  service.close()
  service=new TrainingService({directory:large})
  assert.equal(service.current.through,5100)
  add(50)
  await wait()
  assert.equal(state().trained,2)
  assert.equal(state().trainedThrough,5200)
  assert.equal(state().trainedRows,5199)
  assert.equal(state().pendingThrough,5200)
  add(50,raise)
  assert.equal(state().rejected,1)
  assert.equal(state().activeThrough,0)
  assert.equal(state().rolledBack,1)
  assert.equal(state().failures,0)
  console.log('PASS uncapped refit, delayed completion, coalescing, atomic recovery, prospective switch and rollback')
}finally{
  service?.close()
  rmSync(dir,{recursive:true,force:true})
}
