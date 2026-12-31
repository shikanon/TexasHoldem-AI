// Independent offline learning trial. No policy selection or promotion.
// node tools/wpk9_offline/trial.mjs run|verify OfflineExam1
import {join,resolve} from 'node:path'
import {existsSync,readdirSync} from 'node:fs'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,normalize,provenance,sha,hashFile,read,check,freeze,name,sum} from '../wpk9/config.mjs'
import {lock,blockPath,loadBlock,validateBlock,verifyLedger,blocks} from '../wpk9/run.mjs'
import {roster,runtime,play} from '../wpk9/play.mjs'
import {rule,others,styles} from '../wpk9/opponents.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {fusedSeat,engineFusion,memory} from '../wpk9_fusion/controller.mjs'
import {onlineSeat} from '../wpk9_recalibrated/online.mjs'
import {offlineSeat} from './controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const ids=['active','online','guarded','trained','offline'],labels=['Transfer','Novel'],marker='equity_tight'
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const arm=binary=>({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/'+binary})
// Slots before roster(c,label,b) rotates the list by block number.
// first is the first one-based hand played in the second style.
const schedules={
  Transfer:[
    {from:'tag',to:'lag',first:151},'guide',
    {from:'pressure',to:'odd',first:197},'trap',
    {from:'passive',to:'squeeze',first:247},'station',
    {from:'lag',to:'short',first:301},'fit'
  ],
  Novel:[
    {from:'maniac',to:'nit',first:118},'guide_draw',
    {from:'station',to:'pressure',first:176},'odd',
    {from:'squeeze',to:'passive',first:226},'trap',
    {from:'fit',to:'lag',first:279},'tag'
  ]
}
const slots=[0,2,4,6]
const training={epoch:100,prospective:50}
function validVersion(through,hand){
  return Number.isSafeInteger(through)&&through>=0&&through%training.epoch===0&&
    (through===0||hand>through+training.prospective)
}
function sources(){
  // Report and benchmark writers do not participate in the game.
  const local=readdirSync(import.meta.dirname).filter(f=>/\.(mjs|cpp|hpp)$/.test(f)&&
    !/(^|[_.-])(report|analysis|bench|benchmark)([_.-]|$)/.test(f)).sort()
  for(const file of ['trial.mjs','worker.cpp','controller.mjs','train.mjs','service.mjs'])
    check(local.includes(file),'missing source '+file)
  return local.map(f=>'tools/wpk9_offline/'+f).concat(files)
}
const files=['controller.mjs','filter.mjs','book.mjs','fit.json','fit.mjs','trial.mjs','worker.cpp',
  'transfer.mjs','selection.json','online.mjs','mixture.mjs','online_trial.mjs'].map(f=>'tools/wpk9_recalibrated/'+f).concat([
  'tools/wpk9_hybrid/controller.mjs','tools/wpk9_hybrid/belief.mjs','tools/wpk9_hybrid/worker.cpp',
  'tools/wpk9_bayes/model.mjs','tools/wpk9_bayes/events.mjs','tools/wpk9_bayes/adaptive.mjs',
  'tools/wpk9_bayes/adaptive_priors.json','tools/wpk9_session/controller.mjs',
  'tools/wpk9_fusion/controller.mjs','tools/wpk9_combined/controller.mjs','tools/wpk9_v2/engine.mjs',
  'tools/wpk9/ledger.mjs','tools/wepoker9_rating.mjs','build/wpk2_memory',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/table/table.wpt','versions/wpk9-v2/table/paired.json'])
function prepare(){
  for(const label of labels)for(const [i,role] of schedules[label].entries()){
    if(slots.includes(i))check(styles[role.from]&&styles[role.to]&&role.to!==role.from&&
      Number.isSafeInteger(role.first)&&role.first>1&&role.first<=301,'invalid scheduled change')
    else check(styles[role],'invalid fixed role')
  }
  const c=normalize({phase:'holdout',engine:'build/wpk9_search',history:'ledger',balance:'carry',
    seed:628395041,blocks:27,rotations:1,hands:500,jobs:8,room_ids:[0],
    primary:labels[0],lineups:labels,switch_at:300,baseline:'active',
    custom:by(labels,l=>schedules[l].map(x=>typeof x==='string'?x:marker)),
    arms:{active:arm('wpk2_fusion'),online:arm('wpk2_recalibrated'),
      guarded:arm('wpk2_offline'),trained:arm('wpk2_offline'),offline:arm('wpk2_offline')}})
  return {version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),external:null,projection:null,
    extension:{stage:'offline',eligibleForPromotion:false,code:by(sources(),f=>hashFile(join(root,f))),schedules,training,
      design:'Independent synthetic deal seed. One rotation b % 9 in block b. Five arms share each deal, seat order and rule draws. Fresh observers each session. Active fusion, the frozen online mixture, guards only, training only and both.',
      schedule:'Clockwise roles from the left of the hero before shifting the list by b modulo 8. equity_tight routes only the four scheduled roles. first is the first hand using to. Transfer and Novel each change four seats at staggered hands. Both post windows begin at hand 301. Same identities throughout. Each starts at 100 BB. The short rule receives the actual carried stack. No schedule is shown to a player.',
      windows:{all:[1,500],post:[301,500]},
      inference:'Offline minus each baseline in net BB/100, one paired difference per deck block. Ordinary two-sided 95% Student t intervals and Bonferroni simultaneous intervals across the ten pooled comparisons (four contrasts against offline and trained minus online, each at two horizons). Panel splits are descriptive. Pooled tail losses use the sum of the two tables in each block. No promotion or changes to the default policy.'}}
}

// Physical seats are rotated in play(). Undo that rotation before undoing
// the block-specific lineup shift. Opponents have a stable role all session.
function slot(seat,rot,b){
  const index=others.indexOf((seat+9-rot)%9)
  check(index>=0,'unexpected hero in opponent slot')
  return (index+b)%8
}
const counters=()=>by(slots,()=>({from:0,to:0}))
function phase(label,i,hand){
  return hand>=schedules[label][i].first?'to':'from'
}
function session(rt,c,b,rot,id,label){
  const seat=(2+rot)%9
  const solver=id==='active'?engineFusion():null,reader=solver?memory():null
  const agent=solver?fusedSeat(seat,solver,reader,'active'):id==='online'?onlineSeat(seat):
    offlineSeat(seat,{guard:id!=='trained',learning:id!=='guarded'})
  let next=1,current=null
  // One entry per hand. null means there was no decision by this seat,
  // zero means the learner still used the unmodified online forecasts.
  const modelThrough=[]
  const routed=counters(),trace={mixed:0,changed:0,weight:0,riskScale:0,correction:0,
    raises:0,preRaises:0,pre:0,postRaises:0,post:0}
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong seat')
    const r=await agent.decide(q,legal)
    check(!r.fallback&&r.fusion?.observed===next-1,'policy error: '+r.fallback)
    const f=r.fusion,pre=!q.board
    if(['offline','trained','guarded'].includes(id)){
      check(validVersion(f.modelThrough,next),'premature model activation')
      check(current===null||current===f.modelThrough,'model changed inside a hand')
      current=f.modelThrough
    }
    trace.mixed+=Number(f.weight>0)
    trace.changed+=Number(f.base!==r.action)
    trace.weight+=f.weight
    trace.riskScale+=f.riskScale??1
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
      agent.observe(receipt)
      if(['offline','trained','guarded'].includes(id))modelThrough.push(current)
      current=null
      next++
    },
    stats(){
      const a=agent.stats()
      check(a.hands===next-1&&a.decisions===trace.pre+trace.post&&a.changed===trace.changed,'inconsistent trace')
      check(id!=='offline'||(a.learning&&typeof a.learning==='object'),'missing learning audit')
      return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace,routed,
        learning:structuredClone(a.learning??null),...(['offline','trained','guarded'].includes(id)?{modelThrough}:{})}
    },
    close(){agent.close();reader?.close();solver?.close()}
  }
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      const i=slot(q.seat,rot,b)
      check(kind===marker&&slots.includes(i),'unexpected route')
      const side=phase(label,i,next)
      routed[i][side]++
      return rule(schedules[label][i][side],q,view,u,evaluate)
    }}
}
function auditRoutes(block){
  for(const p of block.panels)for(const id of ids){
    const r=p.results[id][0],hero=(2+r.rot)%9,seen=counters()
    const observer=r.stats.adapters[hero]
    if(['offline','trained','guarded'].includes(id)){
      check(observer.learning&&typeof observer.learning==='object','missing learning trace')
      check(observer.modelThrough.length===r.ledger.length&&
        observer.modelThrough.every((v,i)=>r.ledger[i].turns.length?validVersion(v,i+1):v===null),
        'invalid cutoff in saved model trace')
    }
    const seats=by(slots,i=>(others[(i+8-block.index%8)%8]+r.rot)%9)
    check(slots.every(i=>p.roster.byId[(seats[i]+9-r.rot)%9]===marker),'wrong scheduled member')
    for(const [t,h] of r.ledger.entries())for(const [s] of h.request.actions){
      const i=slots.find(i=>seats[i]===s)
      if(i!==undefined)seen[i][phase(p.label,i,t+1)]++
    }
    check(observer.hands===r.history.length&&observer.decisions===r.search.decisions&&
      sha(seen)===sha(observer.routed)&&slots.every(i=>seen[i].from>0&&seen[i].to>0),
      'incomplete hand or opponent trace')
  }
}
async function runLane({dir,lane,plan}){
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(let b=lane;b<c.blocks;b+=c.jobs){
      const file=blockPath(dir,b)
      if(existsSync(file)){auditRoutes(loadBlock(dir,plan,b));continue}
      const rot=b%9,block={index:b,plan:sha(plan),panels:[]}
      for(const label of labels){
        const results=by(ids,()=>[])
        for(let j=0;j<ids.length;j++){
          const id=ids[(b+j)%ids.length]
          const local=session(rt,c,b,rot,id,label)
          results[id].push(await play(local,c,trainer,b,0,label,rot,id))
        }
        block.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,block)
      auditRoutes(block)
      freeze(file,{hash:sha(block),data:block})
      console.error('completed offline block',b)
    }
  }finally{rt.close()}
}

function contrast(chips,length){
  const n=chips.length,rate=x=>x*100/(6*length),diffs=chips.map(rate)
  const signs=(v,k)=>v.filter(x=>Math.sign(x)===k).length
  const net=sum(chips),deleted=chips.map(x=>net-x)
  return {...blockMean(diffs,critical(n-1,.025)),diffs,
    simultaneous95:blockMean(diffs,critical(n-1,.025/10)),
    wins:signs(chips,1),losses:signs(chips,-1),ties:signs(chips,0),
    leaveOneOut:{min:rate(Math.min(...deleted))/(n-1),max:rate(Math.max(...deleted))/(n-1),
      positive:signs(deleted,1),negative:signs(deleted,-1),zero:signs(deleted,0),
      sameDirection:net!==0&&signs(deleted,Math.sign(net))===n}}
}
function score(rows,length){
  const sessions=rows.length,hands=sessions*length
  const arms=by(ids,id=>{
    const chips=rows.map(r=>r[id]).sort((a,b)=>a-b)
    const n=Math.floor(sessions/20),rem=sessions%20
    const tail=20*sum(chips.slice(0,n))+(rem?rem*chips[n]:0)
    return {sessions,hands,bb100:sum(chips)*100/(6*hands),worstSessionBB:chips[0]/6,
      es5LossBB:-tail/(6*sessions)}
  })
  const delta=by(ids.slice(0,-1),id=>{
    const d=contrast(rows.map(r=>r.offline-r[id]),length)
    check(Math.abs(d.mean-(arms.offline.bb100-arms[id].bb100))<1e-8,'paired score mismatch')
    return d
  })
  return {arms,delta,trainingOnly:contrast(rows.map(r=>r.trained-r.online),length)}
}
function summarize(dir,plan,verified){
  const c=plan.config,all=[],post=[],digests=[],panels=by(labels,()=>({all:[],post:[]}))
  const stats=by(ids,()=>({times:[],decisions:0,limited:0,fallbacks:0,timeouts:0,
    mixed:0,changed:0,weight:0,riskScale:0,correction:0,raises:0,preRaises:0,pre:0,postRaises:0,post:0}))
  const routed=by(ids,counters)
  for(const b of blocks(dir,plan)){
    auditRoutes(b)
    digests.push(sha(b))
    for(const p of b.panels){
      const row=id=>p.results[id][0]
      panels[p.label].all.push(by(ids,id=>row(id).chips))
      panels[p.label].post.push(by(ids,id=>sum(row(id).history.slice(c.switch_at).map(h=>h[0]))))
      for(const id of ids){
        const r=row(id),s=stats[id],a=r.stats.adapters[(2+r.rot)%9]
        s.times.push(...r.times)
        for(const k of ['decisions','limited','fallbacks','timeouts'])s[k]+=r.search[k]
        for(const [k,v] of Object.entries(a.trace))s[k]+=v
        for(const i of slots)for(const side of ['from','to'])routed[id][i][side]+=a.routed[i][side]
      }
    }
    const totals=key=>by(ids,id=>sum(labels.map(l=>panels[l][key].at(-1)[id])))
    all.push(totals('all'))
    post.push(totals('post'))
  }
  check(all.length===c.blocks&&verified===c.blocks*c.hands*ids.length*2,'incomplete offline study')
  const timing=by(ids,id=>{
    const {times,...s}=stats[id]
    times.sort((a,b)=>a-b)
    check(times.length===s.decisions&&s.decisions>0&&s.decisions===s.pre+s.post,'bad decision count')
    const q=p=>times[Math.ceil(p*times.length)-1]/1000
    return {...s,p50Ms:q(.50),p95Ms:q(.95),p99Ms:q(.99),maxMs:q(1),
      overBudget:times.filter(x=>x>c.budget_ms*1000).length,atLeast3000Ms:times.filter(x=>x>=3000000).length,
      meanWeight:s.weight/s.decisions,meanCorrection:s.correction/s.decisions,meanRiskScale:s.riskScale/s.decisions}
  })
  const split=by(labels,l=>({all:score(panels[l].all,c.hands),post:score(panels[l].post,c.hands-c.switch_at)}))
  return {planHash:sha(plan),verified,digests,routed,scores:{all:score(all,2*c.hands),
    post:score(post,2*(c.hands-c.switch_at)),panels:split,timing}}
}
async function main(){
  const [action,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&name(folder)&&['run','verify'].includes(action),'run|verify NAME')
  const plan=prepare(),dir=join(root,'.local/wpk2',folder),result=join(dir,'result.json')
  if(action==='verify')check(existsSync(result),'missing completed offline trial')
  const release=lock(dir)
  try{
    const path=join(dir,'plan.json')
    if(action==='run')freeze(path,plan)
    check(sha(read(path))===sha(plan),'different frozen plan')
    if(action==='run'){
      const tasks=Array.from({length:plan.config.jobs},(_,lane)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{dir,lane,plan}})
        w.once('error',fail)
        w.once('exit',status=>status?fail(Error('worker exit '+status)):ok())
      }))
      for(const r of await Promise.allSettled(tasks))if(r.status==='rejected')throw r.reason
    }
    const verified=await verifyLedger(dir,plan),summary=summarize(dir,plan,verified)
    check(sha(prepare())===sha(plan),'inputs changed during offline trial')
    if(action==='run')freeze(result,summary)
    check(sha(read(result))===sha(summary),'offline summary mismatch')
    console.log(JSON.stringify(summary))
  }finally{release()}
}
if(isMainThread)await main()
else await runLane(workerData)
