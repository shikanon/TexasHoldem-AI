// Diagnostic only. Drive the first 200 hands with the frozen active prefix,
// observing all public receipts. No new independent deals or model tuning.
import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {read,freeze,hashFile,root,check,sha,name,normalize,provenance} from '../wpk9/config.mjs'
import {loadBlock,lock,blockPath,verifyLedger,validateBlock} from '../wpk9/run.mjs'
import {play,runtime} from '../wpk9/play.mjs'
import {styles,others,rule} from '../wpk9/opponents.mjs'
import {matched} from '../wpk9_context/branch.mjs'
import {flopCount,summarize} from '../wpk9_context/stats.mjs'
import {profiles,route,schedules,prepare,auditRoutes} from './trial.mjs'
import {responseSeat} from './controller.mjs'
import {validate} from './report.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
function design(parent,record){
  check(sha(parent)===sha(prepare(true))&&sha(parent)===sha(record.plan),'wrong source')
  const c=parent.config,lineups=c.lineups.filter(x=>x!=='Stable')
  const config=normalize({...c,lineups,custom:Object.fromEntries(lineups.map(k=>[k,c.custom[k]]))})
  return {...parent,config,inputs:provenance(config,trainer),extension:{
    stage:'response-matched',parent:record.evidenceHash,eligibleForPromotion:false,
    code:{...parent.extension.code,'tools/wpk9_response/branch.mjs':hashFile(import.meta.filename),
      'tools/wpk9_context/branch.mjs':hashFile(join(root,'tools/wpk9_context/branch.mjs'))},
    protocol:'Replay active through 200. V5 takes over at 201 in the three changing panels. Same deal streams, rotations, scheduled styles, stacks and public histories. Post-hoc diagnostics only.'}}
}

function replay(rt,c,b,label,rot,prefix){
  const seat=(2+rot)%9,agent=responseSeat(seat),flopLive=[]
  const routed=Array.from({length:8},()=>({before:0,old:0,new:0,after:0}))
  let i=0,j=0,count=0
  const primary={async decide(q,legal){
    count++
    check(q.seat===seat,'wrong seat')
    if(i<prefix.length){
      const action=prefix[i][j++]
      check(action,'missing prefix')
      return {actor:seat,action,actions:[action],prob:[1],method:'replay',refinement:{source:'prefix'}}
    }
    const r=await agent.decide(q,legal)
    check(!r.fallback&&!r.limited&&r.fusion.observed===i&&r.fusion.response5.error===false,'invalid continuation')
    return r
  }}
  const observer={
    async decide({base,sequence}){
      check(sequence===i+1,'wrong turn')
      return {action:base.action}
    },
    observe(receipt){
      check(i>=prefix.length||j===prefix[i].length,'missing action')
      agent.observe(receipt)
      flopLive.push(flopCount(receipt,seat))
      j=0;i++
    },
    stats(){
      const t=agent.stats()
      check(t.hands===i&&!t.fallbacks&&!t.errors,'bad observer')
      return {hands:i,decisions:count,fallbacks:0,routed,flopLive,
        trace:{decisions:count,attempted:t.attempted,accepted:t.accepted,moved:t.moved,errors:t.errors}}
    },close:agent.close}
  return {...rt,worker:p=>p===c.arms.v5?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected seat');return observer}},
    equity(kind,q,view,u,evaluate){
      check(kind==='equity_tight'&&q.seat!==seat,'wrong opponent')
      const idx=(others.indexOf((q.seat+9-rot)%9)+b)%8,role=schedules[label][idx]
      if(typeof role==='string')return rule(role,q,view,u,evaluate)
      const side=route(label,c.seed,b,idx,i+1)
      routed[idx][side]++
      return rule(side==='new'?role.to:role.from,q,view,u,evaluate)
    }}
}
function compare(block,plan,original){
  validateBlock(plan,block.index,block)
  auditRoutes(block,plan)
  for(const [i,p] of block.panels.entries()){
    const {active,v5}=p.results
    check(sha(active)===sha(original.panels[i].results.active),'changed control')
    matched(active[0],v5[0],200)
  }
}
async function lane({path,dir,parent,plan,digests,index}){
  Object.assign(styles,profiles)
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(let b=index;b<c.blocks;b+=c.jobs){
      const original=loadBlock(path,parent,b)
      check(sha(original)===digests[b],'source changed')
      const file=blockPath(dir,b)
      if(existsSync(file)){compare(loadBlock(dir,plan,b),plan,original);continue}
      const block={index:b,plan:sha(plan),panels:[]}
      for(const src of original.panels.slice(0,3)){
        const {active}=src.results,row=active[0]
        const prefix=row.ledger.slice(0,200).map(h=>h.turns.map(t=>t.action))
        const local=replay(rt,c,b,src.label,row.rot,prefix)
        const v=await play(local,c,trainer,b,0,src.label,row.rot,'v5')
        block.panels.push({...src,results:{active,v5:[v]}})
      }
      compare(block,plan,original)
      freeze(file,{hash:sha(block),data:block})
      console.log('matched',b)
    }
  }finally{rt.close()}
}
async function main(){
  const [op,folder,...args]=process.argv.slice(2)
  check(!args.length&&['run','verify'].includes(op)&&name(folder),'run|verify NAME')
  const path=join(root,'.local/wpk2',folder),dir=join(path,'matched')
  const record=read(join(root,'reports/wpk9-response-match.json'))
  validate(record)
  const parent=read(join(path,'plan.json')),plan=design(parent,record),release=lock(dir)
  try{
    const f=join(dir,'plan.json')
    if(op==='run')freeze(f,plan)
    check(sha(plan)===sha(read(f)),'changed plan')
    if(op==='run'){
      const jobs=Array.from({length:plan.config.jobs},(_,index)=>new Promise((ok,fail)=>{
        const workerData={path,dir,plan,parent,digests:record.result.digests,index}
        const w=new Worker(import.meta.filename,{workerData})
        w.once('error',fail)
        w.once('exit',s=>s?fail(Error('worker failed')):ok())
      }))
      const failure=(await Promise.allSettled(jobs)).find(x=>x.status==='rejected')
      if(failure)throw failure.reason
    }
    const verified=await verifyLedger(dir,plan)
    const {digests,scores}=summarize(dir,plan,verified,b=>{
      const original=loadBlock(path,parent,b.index)
      check(sha(original)===record.result.digests[b.index],'unverified source')
      compare(b,plan,original)
    })
    check(sha(design(parent,record))===sha(plan),'sources changed')
    const result={parent:record.evidenceHash,plan,verified,digests,scores}
    const output=join(root,'reports/wpk9-response-branch.json')
    if(op==='run')freeze(output,result)
    check(sha(result)===sha(read(output)),'changed result')
    console.log('PASS matched V5',verified,sha(result))
  }finally{release()}
}
if(!isMainThread&&workerData?.plan?.extension?.stage==='response-matched')await lane(workerData)
else if(isMainThread&&resolve(process.argv[1]??'')===import.meta.filename)await main()
