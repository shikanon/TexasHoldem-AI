// Secondary matched-start diagnostic. Reuse the original Abrupt control
// deal blocks. No extra independent observations, refitting or promotion.
import {existsSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {isDeepStrictEqual as equal} from 'node:util'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,check,freeze,read,sha,hashFile,name,normalize,provenance,sum} from '../wpk9/config.mjs'
import {blockPath,loadBlock,validateBlock,verifyLedger,lock,blocks} from '../wpk9/run.mjs'
import {auditReceipt,runtime,play} from '../wpk9/play.mjs'
import {trainer,session,prepare,by,auditRoutes,candidates} from './protocol.mjs'
import {contextSeat} from './controller.mjs'
import {summarize} from './stats.mjs'

const panel='Abrupt'
const ids=['active',...candidates]
export function derive(parent,controls,snapshot){
  check(sha(parent)===sha(prepare(snapshot,false,true))&&sha(controls)===sha(prepare(snapshot)),
    'expected frozen full and control plans')
  const c=parent.config
  check(c.blocks===64&&c.hands===500&&c.switch_at===200&&c.rotations===1&&
    c.balance==='carry'&&c.phase==='holdout'&&c.baseline==='active'&&
    parent.extension.schedules[panel].filter(x=>typeof x==='object'&&x.first===201&&x.last===500).length===4,
    'wrong phase or switch point')
  const config=normalize({...c,arms:by(ids,k=>c.arms[k]),jobs:3,
    lineups:[panel],custom:{[panel]:c.custom[panel]}})
  return {...parent,config,inputs:provenance(config,trainer),
    extension:{stage:'context-matched',eligibleForPromotion:false,
      parent:sha(parent),controls:sha(controls),seedHash:sha(snapshot),
      code:{...parent.extension.code,'tools/wpk9_context/branch.mjs':hashFile(import.meta.filename)},
      schedules:{[panel]:parent.extension.schedules[panel]},windows:parent.extension.windows,
      protocol:'Copy the original active Abrupt control. Feed each candidate the identical first 200 public receipts under replayed active actions. At hand 201 take over with all nine stacks, forced top-ups, seating and card stream matched. Apply the original four simultaneous style changes. Reuse of main exam blocks does not increase independent sample size.',
      inference:'Descriptive paired two-sided 95% t intervals by 64 deal blocks, no promotion. Score only 201..500. Multi is hero-live flops with 3+ contenders including runouts, zero otherwise, normalized per 100 of all 300 post hands. Timing excludes replay.'}}
}

async function observed(rt,active,cut){
  // Only the referee receives the settlement request. Save exactly the
  // projection play() passes to every observer, including per-action prices.
  const publicRows=[]
  for(const [i,h] of active.ledger.slice(0,cut).entries()){
    const q=h.request,r=await rt.worker().request(q)
    auditReceipt(r,q)
    check(equal(h.net,r.net)&&h.fee===r.fee,'invalid original settlement')
    publicRows.push({button:q.button,bb:q.bb,sequence:i+1,actions:r.actions,live:r.live,saw_flop:r.saw_flop})
  }
  return publicRows
}

// The strategy receives only its own decision view and the released public
// receipt. The replay driver cannot read any hand beyond the cut.
function builder(prefix,receipts){
  return (seat,id)=>{
    const agent=contextSeat(seat,id)
    let i=0,j=0,replayed=0
    return {
      async decide(q,legal){
        if(i>=prefix.length){
          const r=await agent.decide(q,legal)
          check(r.fusion?.contextVersion===Number(id[1]),'wrong continuation policy')
          return r
        }
        const action=prefix[i][j++]
        check(action&&q.seat===seat,'no matching historical decision')
        replayed++
        return {actor:seat,action,actions:[action],prob:[1],method:'replay',refinement:{source:'prefix'},
          fusion:{base:action,observed:i,weight:0}}
      },
      observe(receipt){
        if(i<prefix.length)check(j===prefix[i].length&&equal(receipt,receipts[i]),
          'prefix public receipt mismatch at '+(i+1))
        agent.observe(receipt)
        i++;j=0
      },
      stats(){
        const s=agent.stats()
        return {...s,decisions:s.decisions+replayed}
      },
      close:agent.close
    }
  }
}

export function matched(active,row,n){
  check(active.rot===row.rot&&active.cards===row.cards&&
    equal(active.history.slice(0,n),row.history.slice(0,n)),'prefix history or cards differ')
  for(let i=0;i<n;i++){
    const a=active.ledger[i],r=row.ledger[i]
    check(equal(a.request,r.request)&&equal(a.adjustments,r.adjustments)&&equal(a.net,r.net)&&
      a.fee===r.fee&&a.turns.length===r.turns.length&&r.turns.every((t,j)=>
        t.method==='replay'&&t.action===a.turns[j].action&&!t.limited&&!t.fallback),
      'prefix divergence at hand '+(i+1))
  }
  const a=active.ledger[n],r=row.ledger[n]
  check(a.request.button===r.request.button&&equal(a.request.stack,r.request.stack)&&
    equal(a.adjustments,r.adjustments),'branch balances or top-ups differ')
  check(row.ledger.slice(n).every(h=>h.turns.every(t=>t.method!=='replay'&&!t.fallback)),
    'replay or fallback after cut')
}

// This export allows a short pilot to exercise the identical replay path.
export async function buildBlock(rt,plan,original){
  const c=plan.config,b=original.index,source=original.panels.find(p=>p.label===panel)
  const {active}=source.results,base=active[0]
  const prefix=base.ledger.slice(0,c.switch_at).map(h=>h.turns.map(t=>t.action))
  const receipts=await observed(rt,base,c.switch_at)
  const results={active,...by(candidates,()=>[])}
  for(let j=0;j<candidates.length;j++){
    const id=candidates[(j+b)%candidates.length]
    const local=session(rt,c,b,base.rot,id,panel,null,builder(prefix,receipts))
    const row=await play(local,c,trainer,b,0,panel,base.rot,id)
    matched(base,row,c.switch_at)
    results[id].push(row)
  }
  const block={index:b,plan:sha(plan),source:sha(original),receipts:sha(receipts),
    panels:[{...source,results}]}
  validateBlock(plan,b,block)
  auditRoutes(block,plan)
  return block
}

export function compare(block,plan,original){
  const p=block.panels[0],a=p.results.active
  const source=original.panels.find(q=>q.label===panel)
  check(block.source===sha(original)&&equal(source.results.active,a)&&equal(source.roster,p.roster),
    'changed original branch')
  for(const id of candidates)matched(a[0],p.results[id][0],plan.config.switch_at)
  auditRoutes(block,plan)
}

export async function waitFor(source,b,ms=2000){
  const f=blockPath(source,b)
  while(!existsSync(f)){
    try{
      const pid=Number(readFileSync(join(source,'.running'),'utf8'))
      check(Number.isSafeInteger(pid)&&pid>0,'bad control lock')
      process.kill(pid,0)
    }catch(error){
      if(existsSync(f))break
      throw Error('missing control block '+b+' and no active producer',{cause:error})
    }
    await delay(ms)
  }
}

async function lane({source,dir,plan,controls,index}){
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(let b=index;b<c.blocks;b+=c.jobs){
      await waitFor(source,b)
      const original=loadBlock(source,controls,b)
      auditRoutes(original,controls)
      const file=blockPath(dir,b)
      if(existsSync(file)){
        compare(loadBlock(dir,plan,b),plan,original)
        continue
      }
      const block=await buildBlock(rt,plan,original)
      freeze(file,{hash:sha(block),data:block})
      console.error(new Date().toISOString(),'matched block',b)
    }
  }finally{rt.close()}
}

export async function report(source,dir,plan,controls){
  const verified=await verifyLedger(dir,plan)
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(const b of blocks(dir,plan)){
      const active=b.panels[0].results.active[0]
      check(b.receipts===sha(await observed(rt,active,c.switch_at)),'wrong prefix receipt digest')
    }
  }finally{rt.close()}
  const sourceHashes=[]
  const {planHash,digests,scores}=summarize(dir,plan,verified,block=>{
    compare(block,plan,loadBlock(source,controls,block.index))
    sourceHashes.push(block.source)
  })
  // Use per-panel results, which carry ordinary descriptive intervals only.
  const {post,postMulti,windows}=scores.panels[panel]
  const failures=by(ids,id=>{
    const {limited,timeouts,fallbacks}=scores.timing[id]
    return {limited,timeouts,fallbacks}
  })
  const hands=c.blocks*(c.hands-c.switch_at)
  check(post.arms.active.hands===hands&&verified===c.blocks*c.hands*ids.length&&
    sum(candidates.map(id=>scores.postTiming[id].decisions))>0,'incomplete matched run')
  return {planHash,sourceHash:sha(sourceHashes),digests,verified,blocks:c.blocks,
    design:plan.extension,handsPerArm:hands,newContinuationHands:hands*candidates.length,
    scores:{post,postMulti,windows,postTiming:scores.postTiming,failures}}
}

async function main(){
  const [op,folder,seed='FullExam1',...extra]=process.argv.slice(2)
  check(!extra.length&&['run','verify'].includes(op)&&name(folder)&&name(seed),'run|verify NAME [FullExam1]')
  const lab=join(root,'.local/wpk2'),path=join(lab,folder),source=join(path,'controls'),dir=join(path,'matched')
  const controls=read(join(source,'plan.json'))
  const fresh=()=>derive(read(join(path,'plan.json')),read(join(source,'plan.json')),read(join(lab,seed,'seed.json')))
  const plan=fresh(),release=lock(dir)
  try{
    const file=join(dir,'plan.json')
    if(op==='run')freeze(file,plan)
    check(sha(plan)===sha(read(file))&&sha(controls)===plan.extension.controls,'changed matched plan')
    if(op==='run'){
      const jobs=Array.from({length:plan.config.jobs},(_,index)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{source,dir,plan,controls,index}})
        w.once('error',fail)
        w.once('exit',n=>n?fail(Error('worker exited '+n)):ok())
      }))
      const incomplete=(await Promise.allSettled(jobs)).find(x=>x.status==='rejected')
      if(incomplete)throw incomplete.reason
    }
    const summary=await report(source,dir,plan,controls)
    check(sha(plan)===sha(fresh())&&sha(plan)===sha(read(file)),'inputs changed during matched replay')
    const result=join(dir,'result.json')
    if(op==='run')freeze(result,summary)
    check(sha(summary)===sha(read(result)),'different matched result')
    console.log('PASS matched-start',summary.verified,sha(summary))
  }finally{release()}
}
if(!isMainThread&&workerData?.plan?.extension?.stage==='context-matched')await lane(workerData)
else if(isMainThread&&resolve(process.argv[1]??'')===import.meta.filename)await main()
