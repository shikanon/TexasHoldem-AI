// Supplementary matched-start intervention for abrupt changes. Replay
// active's observed prefix (including all opponent actions and stacks),
// then play the locked hybrid from the same public history. No controller
// input indicates that the experimenter chose this branching point.
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {check,read,root,sha,freeze,name,hashFile,provenance,sum,normalize} from '../wpk9/config.mjs'
import {lock,loadBlock,blockPath,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {runtime,play} from '../wpk9/play.mjs'
import {rule} from '../wpk9/opponents.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {hybridLineup} from './controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const labels=['Swaps','Reverse']
function planFor(parent){
  const {config,extension}=parent
  check(extension.stage==='test'&&config.rotations===1&&config.hands===500&&config.switch_at===200,
    'expected locked long match')
  check(sha(provenance(config,trainer))===sha(parent.inputs)&&
    Object.entries(extension.code).every(([k,v])=>hashFile(join(root,k))===v),'source mismatch')
  return {...parent,config:normalize({...config,lineups:labels,jobs:2}),
    extension:{...extension,parent:sha(parent),script:hashFile(import.meta.filename),
      protocol:'Matched start diagnostic only. Replay active to hand 200 then switch to the frozen hybrid. Same schedule, seating, chips and public observations. Do not count reused deals as independent.'}}
}
function replay(rt,c,label,active,mode){
  const game=hybridLineup({mode}),seat=(2+active.rot)%9
  const cut=c.switch_at
  const prefix=active.ledger.slice(0,cut).map(h=>h.turns.map(t=>t.action))
  let i=0,j=0
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong observer')
    if(i<cut){
      const action=prefix[i][j++]
      check(!!action,'incomplete prefix')
      return {actor:seat,action,actions:[action],prob:[1],method:'replay',refinement:{source:'prefix'}}
    }
    const r=await game.players[seat].decide(q,legal)
    check(!r.fallback&&r.fusion.observed===i,'failed hybrid continuation')
    return r
  }}
  const observer={
    async decide({q,base,sequence}){
      check(q.seat===seat&&sequence===i+1,'unexpected decision')
      return {action:base.action}
    },
    observe(receipt){
      check(receipt.sequence===i+1&&(i>=cut||prefix[i].length===j),'inconsistent history')
      game.complete(receipt)
      i++;j=0
    },
    stats(){return game.players[seat].stats()},
    close(){game.close()}
  }
  return {...rt,worker:p=>p===c.arms.hybrid?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'bad player');return observer}},
    equity(kind,q,view,u,evaluate){
      check(label==='Reverse'&&kind==='equity_tight','unexpected opponent')
      return rule(i<cut?'maniac':'nit',q,view,u,evaluate)
    }}
}
function matched(x,y,n){
  check(x.cards===y.cards&&equal(x.history.slice(0,n),y.history.slice(0,n))&&
    equal(x.ledger[n].request.stack,y.ledger[n].request.stack),'unmatched branch state')
  for(let i=0;i<n;i++){
    const a=x.ledger[i],b=y.ledger[i]
    check(equal(a.request,b.request)&&equal(a.net,b.net)&&equal(a.adjustments,b.adjustments)&&a.fee===b.fee,
      'prefix divergence at hand '+(i+1))
  }
}
async function lane({source,dir,plan,parent,index}){
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(let b=index;b<c.blocks;b+=c.jobs){
      while(!existsSync(blockPath(source,b))){
        check(existsSync(join(source,'.running')),'missing parent block')
        await delay(2000)
      }
      const file=blockPath(dir,b)
      if(existsSync(file)){loadBlock(dir,plan,b);continue}
      const orig=loadBlock(source,parent,b)
      const block={index:b,plan:sha(plan),panels:[],source:sha(orig)}
      for(const label of labels){
        const p=orig.panels.find(z=>z.label===label),active=p.results.active[0]
        const r=replay(rt,c,label,active,plan.extension.selection.mode)
        const branch=await play(r,c,trainer,b,0,label,b%9,'hybrid')
        matched(active,branch,c.switch_at)
        block.panels.push({...p,results:{active:[active],hybrid:[branch]}})
      }
      validateBlock(plan,b,block)
      freeze(file,{hash:sha(block),data:block})
      console.log(new Date().toISOString(),'matched',b)
    }
  }finally{rt.close()}
}
function aggregate(source,dir,plan,parent){
  const c=plan.config,cut=c.switch_at
  const windows={first20:[cut,cut+20],first50:[cut,cut+50],first100:[cut,cut+100],
    later:[cut+50,c.hands],post:[cut,c.hands]}
  const inputs=[],digests=[],results=[]
  let limited=0,overBudget=0,decisions=0
  for(let b=0;b<c.blocks;b++){
    const orig=loadBlock(source,parent,b),block=loadBlock(dir,plan,b)
    check(sha(orig)===block.source,'changed source')
    inputs.push(block.source);digests.push(sha(block))
    const totals={}
    for(const p of block.panels){
      const a=p.results.active[0],h=p.results.hybrid[0]
      check(equal(a,orig.panels.find(x=>x.label===p.label).results.active[0]),'changed baseline')
      matched(a,h,cut)
      check(h.search.fallbacks===0,'invalid continuation')
      const skips=sum(h.ledger.slice(0,cut).map(x=>x.turns.length))
      limited+=h.search.limited
      overBudget+=h.times.slice(skips).filter(t=>t>1000*c.budget_ms).length
      decisions+=h.times.length-skips
      totals[p.label]={}
      for(const [key,[lo,hi]] of Object.entries(windows))
        totals[p.label][key]=[a,h].map(r=>sum(r.history.slice(lo,hi).map(x=>x[0])))
    }
    results.push(totals)
  }
  const byPanel={}
  for(const key of [...labels,'pooled']){
    const group=key==='pooled'?labels:[key]
    byPanel[key]={}
    for(const [w,[lo,hi]] of Object.entries(windows)){
      const arms=[0,1].map(i=>results.map(b=>sum(group.map(g=>b[g][w][i]))))
      const scale=100/(6*group.length*(hi-lo))
      const diffs=arms[1].map((x,i)=>scale*(x-arms[0][i]))
      const [active,hybrid]=arms.map(xs=>scale*sum(xs)/c.blocks)
      byPanel[key][w]={active,hybrid,...blockMean(diffs,critical(c.blocks-1,.025)),
        wins:diffs.filter(x=>x>0).length,losses:diffs.filter(x=>x<0).length,diffs}
    }
  }
  return {planHash:sha(parent),branchHash:sha(plan),script:plan.extension.script,
    records:sha(inputs),digests,design:plan.extension.protocol,blocks:c.blocks,
    newContinuations:c.blocks*labels.length*(c.hands-cut),decisions,limited,overBudget,panels:byPanel}
}
async function main(){
  const [op,folder]=process.argv.slice(2)
  check(name(folder)&&['run','verify','publish'].includes(op),'run|verify|publish NAME')
  const source=join(root,'.local/wpk2',folder),dir=join(source,'matched')
  const parent=read(join(source,'plan.json')),plan=planFor(parent),release=lock(dir)
  try{
    freeze(join(dir,'plan.json'),plan)
    if(op==='run'){
      const jobs=Array.from({length:plan.config.jobs},(_,index)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{source,dir,plan,parent,index}})
        w.once('error',fail);w.once('exit',code=>code?fail(Error('worker exit '+code)):ok())
      }))
      for(const r of await Promise.allSettled(jobs))if(r.status==='rejected')throw r.reason
    }
    const verified=await verifyLedger(dir,plan)
    const summary={...aggregate(source,dir,plan,parent),verified}
    freeze(join(dir,'result.json'),summary)
    if(op==='publish'){
      check(sha(read(join(source,'result.json')).digests)===summary.records,'mismatched final report')
      freeze(join(root,'reports/wpk9-hybrid-matched.json'),summary)
    }
    console.log('matched start',summary.newContinuations,'new hands',summary.panels.pooled.post.mean)
  }finally{release()}
}
if(isMainThread)await main()
else await lane(workerData)
