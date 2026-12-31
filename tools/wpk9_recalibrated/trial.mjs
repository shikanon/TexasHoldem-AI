// Matched offline experiments. The two policy candidates see the same
// public API as the original player. Only the referee knows the schedules.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,normalize,provenance,sha,hashFile,read,check,freeze,name} from '../wpk9/config.mjs'
import {lock,blockPath,loadBlock,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {roster,runtime,play} from '../wpk9/play.mjs'
import {rule} from '../wpk9/opponents.mjs'
import {fusedSeat,engineFusion,memory} from '../wpk9_fusion/controller.mjs'
import {hybridLineup} from '../wpk9_hybrid/controller.mjs'
import {score} from '../wpk9_hybrid/score.mjs'
import {recalibratedLineup} from './controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const arm=binary=>({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/'+binary})
const candidate=arm('wpk2_recalibrated')
const lineup=role=>[role,role,'guide_draw',role,'trap','fit','station',role]
const files=['controller.mjs','filter.mjs','book.mjs','fit.json','fit.mjs','trial.mjs','worker.cpp']
  .map(f=>'tools/wpk9_recalibrated/'+f).concat(['tools/wpk9_hybrid/controller.mjs','tools/wpk9_hybrid/belief.mjs',
  'tools/wpk9_hybrid/worker.cpp','tools/wpk9_hybrid/score.mjs','tools/wpk9_bayes/model.mjs',
  'tools/wpk9_bayes/events.mjs','tools/wpk9_bayes/adaptive.mjs','tools/wpk9_bayes/adaptive_priors.json',
  'tools/wpk9_session/controller.mjs','tools/wpk9_fusion/controller.mjs','tools/wpk9_combined/controller.mjs',
  'tools/wpk9_v2/engine.mjs','tools/wpk9/ledger.mjs','tools/wepoker9_rating.mjs','build/wpk2_memory',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/table/table.wpt','versions/wpk9-v2/table/paired.json'])
function prepare(stage){
  check(['dev','test'].includes(stage),'unknown experiment')
  const dev=stage==='dev'
  const selection=dev?null:read(join(import.meta.dirname,'selection.json'))
  if(!dev)check(['direct','reserve'].includes(selection.mode)&&selection.stage==='locked','freeze the winner first')
  const c=normalize({phase:dev?'pilot':'holdout',engine:'build/wpk9_search',history:'ledger',balance:'carry',
    seed:dev?87934125:1553290786,blocks:dev?8:54,rotations:1,hands:dev?200:500,jobs:8,
    room_ids:[0],primary:'Swaps',lineups:['Swaps','Reverse','Wave','R'],switch_at:dev?80:200,
    custom:{Swaps:lineup('switch'),Reverse:lineup('equity_tight'),Wave:lineup('equity_tight').with(1,'equity_loose').with(7,'equity_loose')},
    baseline:'active',arms:{active:arm('wpk2_fusion'),hybrid:arm('wpk2_hybrid'),
      ...dev?{direct:{...candidate},reserve:{...candidate}}:{calibrated:candidate}}})
  const code=Object.fromEntries(files.map(f=>[f,hashFile(join(root,f))]))
  return {version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),external:null,projection:null,
    extension:{stage,selection,code,
      schedules:{Swaps:'switch: nit then maniac',Reverse:'equity_tight: maniac then nit',
        Wave:'two equity_tight start nit, two equity_loose start maniac; after the cut reverse every 50 hands',R:'static mixed rules'},
      criterion:'dev: 0.6 post + 0.4 all - 0.05 worst 5% post loss scaled to BB/100, tie direct',
      success:'test vs both active and hybrid: positive two-sided 95% paired lower bounds on post and all, positive post mean on each changing panel, no fallback, timeout or over-budget decision. 21-50 post is a diagnostic. No default promotion.'}}
}
function session(rt,c,group,seat,id,mode){
  const x=id==='active'?null:id==='hybrid'?hybridLineup({mode:'initiative'}):
    recalibratedLineup({mode:id==='calibrated'?mode:id})
  const solver=x?null:engineFusion(),reader=x?null:memory()
  const agent=x?x.players[seat]:fusedSeat(seat,solver,reader,'active')
  let next=1
  const trace={mixed:0,changed:0,weight:0,correction:0,raises:0,preRaises:0,pre:0,postRaises:0,post:0}
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong seat')
    const r=await agent.decide(q,legal)
    check(!r.fallback&&r.fusion?.observed===next-1,'policy error: '+r.fallback)
    const f=r.fusion,pre=!q.board
    trace.mixed+=Number(f.weight>0)
    trace.changed+=Number(f.base!==r.action)
    trace.weight+=f.weight
    trace.riskScale=(trace.riskScale??0)+(f.riskScale??1)
    trace.correction+=f.correction??0
    trace[pre?'pre':'post']++
    if(r.action.startsWith('r')){trace.raises++;trace[pre?'preRaises':'postRaises']++}
    return r
  }}
  const observer={
    async decide({q,base,sequence}){
      check(sequence===next&&q.seat===seat&&base.actor===seat,'unsynchronized action')
      return {action:base.action}
    },
    observe(receipt){
      check(receipt.sequence===next,'unsynchronized hand')
      if(x)x.complete(receipt)
      else agent.observe(receipt)
      next++
    },
    stats(){
      const a=agent.stats()
      check(a.hands===next-1&&a.decisions===trace.pre+trace.post&&a.changed===trace.changed,'inconsistent trace')
      return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace}
    },
    close(){if(x)x.close();else{agent.close();reader.close();solver.close()}}
  }
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      // Use the existing plug-in slot to route two anonymous schedules.
      check(['equity_tight','equity_loose'].includes(kind)&&['Reverse','Wave'].includes(group),'unexpected plug-in')
      const aggressive=group==='Reverse'?next<=c.switch_at:
        next>c.switch_at&&Math.floor((next-c.switch_at-1)/50)%2===0
      return rule(aggressive!==(kind==='equity_loose')?'maniac':'nit',q,view,u,evaluate)
    }}
}
async function runLane({dir,lane,plan}){
  const c=plan.config,ids=Object.keys(c.arms),rt=await runtime(c,trainer)
  try{
    for(let b=lane;b<c.blocks;b+=c.jobs){
      const file=blockPath(dir,b)
      if(existsSync(file)){loadBlock(dir,plan,b);continue}
      const rot=b%9,seat=(2+rot)%9
      const block={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        const results=Object.fromEntries(ids.map(id=>[id,[]]))
        for(let j=0;j<ids.length;j++){
          const id=ids[(b+j)%ids.length]
          const local=session(rt,c,label,seat,id,plan.extension.selection?.mode)
          results[id].push(await play(local,c,trainer,b,0,label,rot,id))
        }
        block.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,block)
      freeze(file,{hash:sha(block),data:block})
      console.log(new Date().toISOString(),'completed block',b)
    }
  }finally{rt.close()}
}
async function main(){
  const [action,stage,folder]=process.argv.slice(2)
  const plan=prepare(stage)
  if(action==='plan'){console.log(JSON.stringify(plan,null,2));return}
  check(name(folder)&&['run','verify'].includes(action),'run|verify dev|test NAME')
  const dir=join(root,'.local/wpk2',folder),release=lock(dir)
  try{
    freeze(join(dir,'plan.json'),plan)
    if(action==='run'){
      const tasks=Array.from({length:plan.config.jobs},(_,lane)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{dir,lane,plan}})
        w.once('error',fail)
        w.once('exit',code=>code?fail(new Error('worker exit '+code)):ok())
      }))
      for(const result of await Promise.allSettled(tasks))if(result.status==='rejected')throw result.reason
    }
    check(sha(prepare(stage))===sha(plan),'inputs changed')
    const verified=await verifyLedger(dir,plan)
    const scores=score(dir,plan)
    const digests=Array.from({length:plan.config.blocks},(_,b)=>read(blockPath(dir,b)).hash)
    freeze(join(dir,'result.json'),{planHash:sha(plan),verified,digests,scores})
    console.log({verified,post:scores.post.delta,timing:scores.timing})
  }finally{release()}
}
if(isMainThread)await main()
else await runLane(workerData)
