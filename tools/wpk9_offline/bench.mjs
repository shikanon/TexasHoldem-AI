// Use actual settled, public traces; report CPU fit and send-to-reply time
// separately. The timed portion starts after the historical frames exist.
import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {cpus,totalmem} from 'node:os'
import {root,read,sha,hashFile,check,name} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {encode,categorical} from '../wpk9_recalibrated/filter.mjs'
import {example,epochs,width,ridge,maximum,validModel} from './train.mjs'
import {trainer} from './service.mjs'
import {offlineLineup} from './controller.mjs'

const [folder='OnlineCal1',load='isolated']=process.argv.slice(2)
check(name(folder)&&['isolated','concurrent'].includes(load),'bench.mjs OnlineCal1 isolated|concurrent')
const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),saved=read(join(dir,'result.json'))
check(sha(plan)===saved.planHash&&plan.config.blocks>=10&&plan.config.hands===500,'expected 500-hand archive')
const frames=[],demo=[]
const prepStart=performance.now()
for(let b=0;b<10;b++){
  // Only one table per block avoids repeating a deal. Reset the filters
  // between distinct histories. No synthetic copies to reach 5000 hands.
  const block=loadBlock(dir,plan,b)
  check(sha(block)===saved.digests[b],'changed ledger')
  const row=block.panels[b%2].results.active[0],hero=(row.rot+2)%9
  const chunk=row.ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({button,stack,actions,op:'complete',request_id:i+1})).join('\n')+'\n'
  const publicHands=execFileSync(join(root,'build/wpk2_public'),[],{input:chunk,env:{},encoding:'utf8',
    maxBuffer:32*1024**2}).trim().split('\n').map(JSON.parse)
  const observers=Array.from({length:9},()=>new OnlineFilter())
  for(const [i,h] of publicHands.entries()){
    check(!h.error&&h.request_id===i+1&&h.bb===6,'bad public replay')
    if(!b&&i<80)demo.push({...h,sequence:i+1})
    const events=encode(h),frame=[]
    for(const [s,v] of events.entries()){
      if(s===hero||v<0)continue
      frame.push(...example(observers[s].forecast(i+1),(s+9-h.button)%9,categorical(v)))
      observers[s].update(i+1,v)
    }
    frames.push(Float64Array.from(frame))
  }
}
const buildMs=performance.now()-prepStart
check(frames.length===maximum,'incomplete benchmark')
function summary(records){
  const a=records.slice().sort((x,y)=>x-y)
  const q=p=>a[Math.ceil(a.length*p)-1]
  return {n:a.length,median:q(.5),p95:q(.95),p99:q(.99),max:a.at(-1)}
}
const repetitions=20
async function run(w,n){
  const f=frames.slice(0,n),start=performance.now()
  const worker=w??trainer()
  try{
    const received=once(worker,'message')
    const send=performance.now()
    worker.postMessage({through:n,frames:f})
    const enqueue=performance.now()-send
    const [r]=await received,wall=performance.now()-start
    check(validModel(r.beta)&&r.seen+r.hold.n===f.reduce((v,x)=>v+x.length/width,0),'partial fit')
    return {wall,enqueue,compute:r.computeMs,fit:r.fitMs,seen:r.seen,held:r.hold.n,model:sha(r.beta)}
  }finally{if(!w)await worker.terminate()}
}
function summarize(rows){
  const {seen,held,model}=rows[0]
  check(rows.every(r=>r.model===model),'unstable repeated fit')
  const metrics=Object.fromEntries(['wall','compute','fit','enqueue'].map(k=>[k,summary(rows.map(r=>r[k]))]))
  return {seen,held,model,...metrics}
}
const cold=[]
for(let i=0;i<repetitions;i++)cold.push(await run(null,100))
const worker=trainer(),sizes=[100,200,400,500,1000,2000,5000]
const rows=Object.fromEntries(sizes.map(n=>[n,[]]))
async function stress(){
  // Same immutable decision states and no policy switch. Alternate ABBA
  // batches. One trainer deliberately saturated with the largest snapshots.
  const states=readFileSync(join(root,'versions/wpk9-v2/examples/public.jsonl'),'utf8').trim()
    .split('\n').map(JSON.parse).filter(q=>q.mode==='flop_only'&&q.seat===2)
  const x=offlineLineup(),stats={idle:[],busy:[]}
  let jobs=0
  try{
    for(const hand of demo)x.complete(hand)
    const player=x.players[2]
    const reference=[]
    for(const q of states)reference.push(await player.analyze(q))
    for(const k of ['idle','busy','busy','idle']){
      let active=k==='busy'
      const background=(async()=>{while(active){await run(worker,maximum);jobs++}})()
      try{
        for(let i=0;i<100;i++){
          const j=i%states.length,start=performance.now(),r=await player.analyze(states[j])
          stats[k].push(performance.now()-start)
          check(!r.limited&&r.action===reference[j].action&&sha(r.prob)===sha(reference[j].prob),
            'changed decision or limited search')
        }
      }finally{active=false;await background}
    }
    return {jobs,states:states.length,idle:summary(stats.idle),busy:summary(stats.busy)}
  }finally{x.close()}
}
try{
  for(let i=0;i<3;i++)await run(worker,maximum)
  for(let k=0;k<repetitions;k++)
    for(let j=0;j<sizes.length;j++){
      const n=sizes[(j+k)%sizes.length]
      rows[n].push(await run(worker,n))
    }
  const warm=Object.fromEntries(sizes.map(n=>[n,summarize(rows[n])]))
  check(warm[100].model===cold[0].model,'cold start mismatch')
  const decisions=await stress()
  console.log(JSON.stringify({format:'offline-timing-1',script:hashFile(import.meta.filename),load,
    cpu:cpus()[0].model,logical:cpus().length,ram:totalmem(),node:process.version,platform:process.platform,
    archive:saved.planHash,digests:saved.digests.slice(0,10),buildMs,epochs,ridge,maximum,units:'ms',
    cold100:summarize(cold),warm,decisions},null,2))
}finally{await worker.terminate()}

