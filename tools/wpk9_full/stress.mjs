// Synthetic scale test only. No user directory, real stakes or training
// examples from an exam. The temporary SQLite snapshots are discarded.
// node tools/wpk9_full/stress.mjs [--smoke]
import {mkdtempDisposableSync,readFileSync} from 'node:fs'
import {tmpdir,cpus,totalmem} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {root,sha,check,hashFile} from '../wpk9/config.mjs'
import {example,width} from '../wpk9_offline/train.mjs'
import {archive} from './archive.mjs'
import {validModel} from './model.mjs'
import {TrainingService,trainer} from './service.mjs'
import {fullLineup} from './controller.mjs'

const smoke=process.argv[2]==='--smoke'
check(process.argv.length===(smoke?3:2),'stress.mjs [--smoke]')
const seed=1748991271,hands=smoke?1000:100000,opportunities=8*hands
const repeats=3,historyHands=60
const code=Object.fromEntries(['archive','model','worker','service','controller'].map(k=>
  [k,hashFile(join(import.meta.dirname,k+'.mjs'))]))
const summary=values=>{
  const x=[...values].sort((a,b)=>a-b),n=x.length
  check(n&&x.every(v=>Number.isFinite(v)&&v>=0),'empty or invalid timing')
  return {n,min:x[0],median:(x[(n-1)>>1]+x[n>>1])/2,
    p95:x[Math.ceil(.95*n)-1],p99:x[Math.ceil(.99*n)-1],max:x[n-1]}
}

function generate(directory){
  // A full-period additive counter followed by a 32-bit permutation.
  // With seven draws per action the first uniform, hence paid, never
  // repeats in this benchmark. No row or historical frame is tiled.
  let state=seed
  function uniform(){
    let t=state=(state+0x9e3779b9)>>>0
    t=Math.imul(t^(t>>>16),0x7feb352d)
    t=Math.imul(t^(t>>>15),0x846ca68b)
    return ((t^(t>>>16))>>>0)/4294967296
  }
  const start=performance.now(),db=archive(directory),digest=createHash('sha256')
  const classes=[0,0,0]
  try{
    for(let first=1;first<=hands;first+=1000)db.transaction(()=>{
      for(let i=first;i<=hands&&i<first+1000;i++){
        const frame=new Float64Array(width*8)
        for(let j=0;j<8;j++){
          const pos=(i+j)%9,paid=.07+.68*uniform(),raise=paid*(.08+.83*uniform())
          const raw=Array.from({length:4},()=>-Math.log(1-uniform()))
          const sum=raw.reduce((a,b)=>a+b),weights=raw.map(x=>x/sum)
          // Deliberate, learnable errors in the online prior. Calls in
          // the big blind are more likely. Late opens become more likely
          // than early opens. The pressure correction depends on style.
          const call=(paid-raise)*(pos===2?1.65:pos===1?1.23:.92)
          const bet=raise*(pos===0||pos>=7?1.48:pos===3||pos===4?.65:1)*
            (weights[0]>.4?1.28:paid<.3?.82:1)
          const fold=1-paid,draw=uniform()*(fold+call+bet)
          const label=draw<fold?0:draw<fold+call?1:2
          frame.set(example({paid,raise,weights},pos,label),j*width)
          classes[label]++
        }
        digest.update(frame)
        db.insert(i,frame)
      }
    })
    const totals=db.totals()
    check(totals.hands===hands&&totals.opportunities===opportunities,'incomplete synthetic archive')
    return {file:db.file,classes,digest:digest.digest('hex'),buildMs:performance.now()-start}
  }finally{db.close()}
}

async function coldStart(file){
  const t=performance.now(),w=trainer({file,through:hands})
  try{
    const [r]=await once(w,'message'),wallMs=performance.now()-t
    const {fitMs,readMs,fitHands,fitRows,validation,model}=r
    check(r.through===hands&&fitHands===hands&&fitRows===opportunities&&validModel(model)&&
      validation.trainRows+validation.holdRows===fitRows&&validation.loss<validation.baseline,
      'failed synthetic fit')
    return {fitHands,fitRows,validation,seedHash:sha({through:hands,model}),time:{wallMs,fitMs,readMs}}
  }finally{await w.terminate()}
}
async function isolated(file){
  const samples=[]
  for(let i=0;i<repeats;i++)samples.push(await coldStart(file))
  const {fitHands,fitRows,validation,seedHash}=samples[0]
  check(samples.every(r=>r.seedHash===seedHash&&sha(r.validation)===sha(validation)),
    'nondeterministic repeated fit')
  const times=samples.map(r=>r.time)
  return {fitHands,fitRows,validation,seedHash,repetitions:repeats,samples:times,
    ...Object.fromEntries(['wallMs','fitMs','readMs'].map(k=>[k,summary(times.map(t=>t[k]))]))}
}

const demo=name=>readFileSync(join(root,'versions/wpk9-v2/examples',name+'.jsonl'),'utf8')
  .trim().split('\n').map(JSON.parse)
function warmup(lineup){
  // Rotate the built-in public demonstration, not the synthetic training
  // archive. The native reader verifies every action and reconstruction.
  const templates=demo('session').filter(r=>r.op==='complete')
  const input=Array.from({length:historyHands},(_,i)=>{
    const h=templates[i%templates.length],shift=Math.floor(i/templates.length)
    const rotate=s=>(s+shift)%9
    return JSON.stringify({op:'complete',request_id:i+1,button:rotate(h.button),
      stack:h.stack.map((_,s)=>h.stack[(s+9-shift)%9]),actions:h.actions.map(([s,a])=>[rotate(s),a])})
  }).join('\n')+'\n'
  const publicHands=execFileSync(join(root,'build/wpk2_public'),[],{input,env:{},encoding:'utf8',
    maxBuffer:4*1024**2}).trim().split('\n').map(JSON.parse)
  check(publicHands.length===historyHands,'bad warmup count')
  for(const [i,h] of publicHands.entries()){
    check(h.request_id===i+1&&!h.error,'invalid warmup hand')
    lineup.complete({...h,sequence:i+1})
  }
  check(!lineup.status().training&&lineup.status().hands===historyHands,'foreground changed')
}

async function concurrentRun(directory,foreground,cold){
  const states=demo('public').filter(q=>q.mode==='flop_only'&&q.seat===2)
  const x=fullLineup({directory:foreground}),idle=[],busy=[],reference=[]
  let service
  try{
    warmup(x)
    const player=x.players[2]
    const decide=async j=>{
      const start=performance.now(),r=await player.analyze(states[j]),ms=performance.now()-start
      check(!r.limited&&!r.fallback&&r.fusion.observed===historyHands&&r.fusion.modelThrough===0,
        'limited or changed foreground')
      const key=sha([r.action,r.actions,r.prob])
      if(!reference[j])reference[j]=key
      check(key===reference[j],'changed decision or probability')
      return ms
    }
    for(let j=0;j<states.length;j++)await decide(j)
    // The production constructor detects the untrained archive and
    // dispatches one full pass. The foreground is a distinct empty store
    // warmed to 60 hands, held fixed throughout both timing conditions.
    const start=performance.now()
    service=new TrainingService({directory})
    const openMs=performance.now()-start
    check(service.status().trainingThrough===hands,'no automatic background training')
    let crossingMs=null
    while(service.status().training){
      check(performance.now()-start<300000,'training did not return')
      const ms=await decide(busy.length%states.length)
      if(service.status().training)busy.push(ms)
      else crossingMs=ms
    }
    const s=service.audit()
    check(s.trained===1&&s.failures===0&&s.trainedRows===opportunities&&s.trainedThrough===hands&&
      s.pendingThrough===hands&&s.activeThrough===0&&sha(s.last.validation)===sha(cold.validation),
      'automatic training mismatch')
    service.close()
    const db=archive(directory)
    try{check(sha(db.get('pending'))===cold.seedHash,'different background model')}
    finally{db.close()}
    // Match even the final incomplete cycle by its exact state order.
    for(let i=0;i<busy.length;i++)idle.push(await decide(i%states.length))
    check(busy.length>0&&x.status().activeThrough===0&&!x.status().training,'foreground version drift')
    const {wallMs,fitMs,readMs}=s.last
    return {
      concurrent:{through:hands,fitRows:s.trainedRows,openMs,wallMs,fitMs,readMs,
        result:s.last.result,seedHash:cold.seedHash},
      decisions:{states:states.length,historyHands,modelThrough:0,matched:true,reference:sha(reference),
        protocol:'Busy completes before training reply. Idle repeats exactly the same state sequence after the run. Crossing excluded.',
        idle:summary(idle),busy:summary(busy),crossingMs}
    }
  }finally{service?.close();x.close()}
}

const tmp=mkdtempDisposableSync(join(tmpdir(),'wpk9-full-stress-'))
try{
  const directory=join(tmp.path,'synthetic'),foreground=join(tmp.path,'foreground')
  const {file,classes,digest,buildMs}=generate(directory),cold=await isolated(file)
  const measured=await concurrentRun(directory,foreground,cold)
  console.log(JSON.stringify({format:'wpk9-full-stress-v1',script:hashFile(import.meta.filename),code,
    synthetic:true,smoke,seed,hands,opportunities,classes,digest,buildMs,units:'ms',
    cpu:cpus()[0].model,logical:cpus().length,ram:totalmem(),node:process.version,platform:process.platform,
    cold,...measured}))
}finally{tmp.remove()}
