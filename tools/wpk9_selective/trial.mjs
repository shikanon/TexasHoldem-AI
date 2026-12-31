// A fresh, fixed-size offline comparison. The driver alone knows style paths.
// Run controls first, then run/verify. Each phase locks its own dependencies.
import {join,resolve} from 'node:path'
import {existsSync,readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,normalize,provenance,sha,hashFile,read,check,freeze,name} from '../wpk9/config.mjs'
import {rule,others,styles} from '../wpk9/opponents.mjs'
import {lock,blockPath,loadBlock,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {roster,runtime,play} from '../wpk9/play.mjs'
import {fusedSeat,engineFusion,memory} from '../wpk9_fusion/controller.mjs'
import {flopCount,summarize} from '../wpk9_context/stats.mjs'
import {responseSeat} from '../wpk9_response/controller.mjs'
import {profiles,select,onset} from './opponents.mjs'
export {profiles,select,onset}
import {critical,blockMean} from '../wepoker9_rating.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const controls=['active','v5'],marker='equity_tight'
const switcher=(from,to)=>({from,to})
const sameStart=[switcher('patient','lag'),'short','defender',switcher('steal','guide_draw'),
  'pressure','station','trap',switcher('sticky','tag')]
export const schedules={
  Abrupt:sameStart,Gradual:sameStart,
  Return:['steal',switcher('guide','sticky'),switcher('lag','patient'),'fit','maniac',
    switcher('defender','nit'),'short','odd'],
  Stable:['squeeze','patient','guide_draw','sticky','steal','passive','defender','tag']
}
const labels=Object.keys(schedules)
const arm=binary=>({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/'+binary})
const dependencies=['tools/wpk9_selective/trial.mjs','tools/wpk9_selective/opponents.mjs','tools/wpk9/ledger.mjs','tools/wpk9_fusion/controller.mjs',
  'tools/wpk9_combined/controller.mjs','tools/wpk9_session/controller.mjs','tools/wpk9_v2/engine.mjs',
  'tools/wpk9_context/controller.mjs','tools/wpk9_context/stats.mjs','tools/wpk9_context/predict.mjs',
  'tools/wpk9_context/fit.json','tools/wpk9_hybrid/belief.mjs','tools/wpk9_bayes/model.mjs',
  'tools/wpk9_bayes/events.mjs','tools/wpk9_bayes/adaptive.mjs','tools/wpk9_bayes/adaptive_priors.json',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/table/table.wpt',
  'versions/wpk9-v2/table/paired.json','build/wpk2_memory','build/wepoker9',
  'tools/wpk9_guard/controller.mjs','tools/wpk9_guard/drift.mjs','tools/wpk9_guard/guard.json',
  'tools/wpk9_guard/edge.mjs','tools/wpk9_guard/worker.cpp','build/wpk2_guard4','build/wpk2_context',
  'tools/wpk9_response/controller.mjs','tools/wpk9_response/model.json']

const additions=['tools/wpk9_focus/controller.mjs','tools/wpk9_focus/model.json','tools/wpk9_focus/tail.mjs',
  'tools/wpk9_focus/worker.cpp','build/wpk2_focus','tools/wpk9_selective/layers.mjs',
  'tools/wpk9_selective/controller.mjs','tools/wpk9_selective/model.json']
export function prepare(withCandidate=false,pilot=false){
  const pool={...styles,...profiles}
  for(const panel of Object.values(schedules))for(const x of panel)
    check(typeof x==='string'?pool[x]:pool[x.from]&&pool[x.to]&&x.from!==x.to,'bad style')
  const arms={active:arm('wpk2_fusion'),v5:arm('wpk2_guard4')}
  if(withCandidate)arms.v7=arm('wpk2_focus')
  const config=normalize({phase:pilot?'pilot':'holdout',engine:'build/wpk9_search',history:'ledger',
    seed:pilot?104862659:104862719,blocks:pilot?1:24,hands:pilot?25:500,jobs:pilot?1:6,rotations:1,
    room_ids:[0],lineups:labels,custom:by(labels,l=>schedules[l].map(()=>marker)),
    balance:'carry',primary:'Abrupt',switch_at:200,baseline:'active',arms})
  return {version:'wpk9-1.1',config,inputs:provenance(config,trainer),external:null,projection:null,
    extension:{stage:'selective',profiles,schedules,controls,candidates:['v7'],eligibleForPromotion:false,
      code:by(dependencies.concat(withCandidate?additions:[]),p=>hashFile(join(root,p))),
      protocol:'Fixed 24 paired blocks of 500 hands. Each arm and panel shares a physical deal stream. Carry stacks in room 0. Rotate hero and roster each block. No result-dependent stops or refits.',
      shifts:'Three changing members per nonstatic panel. Start t=201+(11*block+17*member)%47. Abrupt switches at t. Gradual switches with probability (hand-t+1)/90 clipped to [0,1], one draw per member and hand shared by all arms. Both panels have identical rosters. Return switches at t, reverts at t+60, switches again at t+145 and reverts at t+210. Stable never changes.',
      family:'Selection by preflop position (CO/BTN/SB vs others), then commitment (stack <= 1.5 pots or call >= 30% of pot after call). Final action primitives reuse existing synthetic rule families.',
      estimands:'V7 minus active, net BB/100. Post = fixed evaluation window, all hands 201..500 across Abrupt, Gradual, Return. Multi = net for hero-live flops of at least 3 incl runouts, zero elsewhere, divided by ALL hands on all panels. V5 and other scopes and windows descriptive only.',
      inference:'Paired Student t by deal block. Bonferroni simultaneous two-sided 95% intervals on two primary contrasts. Both lower limits positive, nonnegative point differences overall and on Stable, zero limits, fallbacks, timeouts and 3s breaches required. No default change.',
      windows:{post:[201,500],early:[201,250],mid:[251,350],late:[351,500]}}}
}

// The address uses neither an arm ID nor a decision index. If an opponent
// gets multiple decisions they retain one style throughout that hand.
export function route(label,seed,block,member,hand){
  const t=hand-onset(block,member)
  if(label==='Stable'||t<0)return 'before'
  if(label==='Return')return t<60?'new':t<145?'rest':t<210?'repeat':'after'
  if(label!=='Gradual'||t>=89)return 'new'
  const u=parseInt(sha(['selective-style',seed,block,member,hand]).slice(0,13),16)/2**52
  return u<(t+1)/90?'new':'old'
}
function slot(seat,rot,b){
  const index=others.indexOf((seat+9-rot)%9)
  check(index>=0,'invalid opponent identity')
  return (index+b)%8
}
const routes=()=>Array.from({length:8},()=>({before:0,old:0,new:0,rest:0,repeat:0,after:0}))
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const counters=()=>({decisions:0,priced:0,attempted:0,accepted:0,errors:0,moved:0,signal:0,mix:0,edge:0,quality:0})
function countResponse(t,g){
  check(g&&unit(g.signal)&&unit(g.quality)&&unit(g.mix)&&Number.isFinite(g.edge)&&
    ['moved','attempted','accepted'].every(k=>typeof g[k]==='boolean'),'invalid response record')
  check(typeof g.error==='boolean','invalid response error flag')
  t.priced+=Number(!!g.priced)
  t.errors+=Number(!!g.error)
  t.decisions++
  for(const k of ['attempted','accepted','moved','signal','mix','edge','quality'])t[k]+=Number(g[k])
}
function session(rt,c,b,rot,id,label,selectiveSeat){
  const seat=(2+rot)%9
  const solver=id==='active'?engineFusion():null,reader=solver?memory():null
  const agent=solver?fusedSeat(seat,solver,reader,'active'):id==='v5'?responseSeat(seat):selectiveSeat(seat)
  const routed=routes(),flops=[],trace={mixed:0,changed:0,weight:0,raises:0,pre:0,post:0,
    multiSearch:0,...counters()}
  const stages=by(['before','early','mid','late','multi','pre','post'],counters)
  let next=1
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong seat')
    const r=await agent.decide(q,legal),f=r.fusion
    check(!r.fallback&&f?.observed===next-1&&unit(f.weight),'policy error: '+r.fallback)
    if(id!=='active'){
      const g=id==='v7'?f.selective7:f.response5
      if(id==='v7')check(typeof g?.priced==='boolean','missing price trace')
      countResponse(trace,g)
      countResponse(stages[q.board?'post':'pre'],g)
      countResponse(stages[next<=200?'before':next<=250?'early':next<=350?'mid':'late'],g)
      if(q.board&&q.actions.filter(x=>x[1]==='f').length<=6)countResponse(stages.multi,g)
    }else{
      check(!f.response5&&!f.selective7,'control received a response signal')
      trace.decisions++
    }
    trace.mixed+=Number(f.weight>0)
    trace.changed+=Number(f.base!==r.action)
    trace.weight+=f.weight
    trace[q.board?'post':'pre']++
    trace.raises+=Number(r.action.startsWith('r'))
    trace.multiSearch+=Number(!!q.board&&r.route==='multi')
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
      flops.push(flopCount(receipt,seat))
      next++
    },
    stats(){
      const a=agent.stats()
      check(a.hands===next-1&&a.decisions===trace.pre+trace.post&&a.fallbacks===0,'inconsistent policy trace')
      return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace,routed,stages,flopLive:flops}
    },
    close(){agent.close();reader?.close();solver?.close()}
  }
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      const i=slot(q.seat,rot,b),role=schedules[label][i]
      check(kind===marker,'unexpected route')
      if(typeof role==='string')return rule(select(role,q,view),q,view,u,evaluate)
      const side=route(label,c.seed,b,i,next)
      routed[i][side]++
      return rule(select(side==='new'||side==='repeat'?role.to:role.from,q,view),q,view,u,evaluate)
    }}
}

export function auditRoutes(block,plan){
  for(const p of block.panels)for(const [id,[r]] of Object.entries(p.results)){
    const hero=(2+r.rot)%9,a=r.stats.adapters[hero],seen=routes()
    for(const [t,h] of r.ledger.entries())for(const [s] of h.request.actions)if(s!==hero){
      const i=slot(s,r.rot,block.index),role=schedules[p.label][i]
      if(typeof role==='object')seen[i][route(p.label,plan.config.seed,block.index,i,t+1)]++
    }
    check(a.hands===r.history.length&&a.decisions===r.search.decisions&&sha(seen)===sha(a.routed)&&
      a.flopLive.length===a.hands&&!a.fallbacks,'bad route or missing action '+id)
    if(plan.config.phase==='holdout')for(const [i,role] of schedules[p.label].entries())if(typeof role==='object')
      check(seen[i].before&&seen[i].new&&(p.label!=='Return'||seen[i].rest&&seen[i].repeat&&seen[i].after)&&
        (p.label!=='Gradual'||seen[i].old),'untested shift')
    if(id!=='active')check(a.trace.decisions===a.decisions&&
      a.trace.moved<=a.trace.accepted&&a.trace.accepted<=a.trace.attempted,'inconsistent response counts')
  }
  // The two scenarios differ only from the first switch onward.
  for(const id of Object.keys(plan.config.arms)){
    const [a,b]=block.panels.slice(0,2).map(p=>p.results[id][0])
    check(sha(a.ledger.slice(0,200))===sha(b.ledger.slice(0,200)),'mismatched common prefix '+id)
  }
}

export function divergence(active,candidate){
  check(active.rot===candidate.rot&&active.cards===candidate.cards&&active.ledger.length===candidate.ledger.length,'unmatched pair')
  const hero=(active.rot+2)%9
  for(const [i,a] of active.ledger.entries()){
    const x=candidate.ledger[i]
    check(sha(a.request.stack)===sha(x.request.stack),'stacks differ before first change')
    const l=a.request.actions,r=x.request.actions
    let j=0
    for(let k=0;k<Math.max(l.length,r.length);k++){
      check(l[k]&&r[k]&&l[k][0]===r[k][0],'unexpected actors before first change')
      if(l[k][1]!==r[k][1]){
        const left=a.turns[j],right=x.turns[j]
        check(l[k][0]===hero&&left.action===l[k][1]&&right.action===r[k][1]&&
          left.street===right.street&&left.live===right.live&&left.live>=2,
          'first disagreement does not match a hero turn')
        return {hand:i+1,street:left.street,live:left.live,from:left.action[0],to:right.action[0]}
      }
      if(l[k][0]===hero)j++
    }
    check(sha(a.net)===sha(x.net)&&a.fee===x.fee,'different result of same actions')
  }
  return null
}

async function waitFor(base,b){
  const path=blockPath(base,b)
  while(!existsSync(path)){
    try{
      const pid=Number(readFileSync(join(base,'.running'),'utf8'))
      check(Number.isSafeInteger(pid)&&pid>0,'bad control lock')
      process.kill(pid,0)
    }catch(e){
      if(existsSync(path))break
      throw Error('missing control block '+b+' and no active producer',{cause:e})
    }
    await delay(2000)
  }
}
async function runLane({dir,base,lane,plan,reference,mode}){
  const c=plan.config,rt=await runtime(c,trainer)
  const build=c.arms.v7?(await import('./controller.mjs')).selectiveSeat:null
  const ids=mode==='run'?['v7']:Object.keys(c.arms)
  try{
    for(let b=lane;b<c.blocks;b+=c.jobs){
      const file=blockPath(dir,b)
      if(existsSync(file)){auditRoutes(loadBlock(dir,plan,b),plan);continue}
      if(mode==='run')await waitFor(base,b)
      const previous=mode==='run'?loadBlock(base,reference,b):null
      const rot=b%9,block={index:b,plan:sha(plan),panels:[]}
      for(const [k,label] of c.lineups.entries()){
        const results={...previous?.panels[k].results,...by(ids,()=>[])}
        for(let j=0;j<ids.length;j++){
          const id=ids[(b+j+k)%ids.length]
          const local=session(rt,c,b,rot,id,label,build)
          results[id].push(await play(local,c,trainer,b,0,label,rot,id))
        }
        block.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,block)
      auditRoutes(block,plan)
      freeze(file,{hash:sha(block),data:block})
      console.error(new Date().toISOString(),mode,'block',b)
    }
  }finally{rt.close()}
}

export function contrasts(scores){
  const conditions={}
  for(const key of ['multi','post']){
    const {v7}=scores[key].delta
    v7.simultaneous95=blockMean(v7.diffs,critical(v7.diffs.length-1,.025/2))
    conditions[key]=v7.simultaneous95.lower>0
  }
  for(const key of ['all','stable'])conditions[key]=scores[key].delta.v7.mean>=0
  const t=scores.timing.v7
  conditions.runtime=[t.limited,t.fallbacks,t.timeouts,t.atLeast3000Ms,t.trace.errors].every(x=>x===0)
  return {conditions,passed:Object.values(conditions).every(Boolean),changedDefault:false}
}
function analyze(dir,plan,verified,base,reference){
  const sources=[]
  const make=()=>by(labels,()=>({distinct:0,same:0,sharedHands:0,first:{},
    stages:by(['before','early','mid','late','multi','pre','post'],counters)}))
  const selective=make(),response=make()
  const result=summarize(dir,plan,verified,(block,p)=>{
    auditRoutes(block,p)
    const ref=loadBlock(base,reference,block.index)
    sources.push(sha(ref))
    for(const [k,panel] of block.panels.entries()){
      for(const id of controls)
        check(sha(panel.results[id])===sha(ref.panels[k].results[id]),'different paired controls')
      for(const [id,panels] of [['v5',response],['v7',selective]]){
        const a=panel.results.active[0],v=panel.results[id][0]
        const hero=(2+v.rot)%9,stats=v.stats.adapters[hero]
        const d=divergence(a,v),out=panels[panel.label]
        out.sharedHands+=d?d.hand-1:plan.config.hands
        if(d){
          out.distinct++
          for(const key of [d.street,'live'+d.live,d.from+'_'+d.to])
            out.first[key]=(out.first[key]??0)+1
        }else out.same++
        for(const [window,row] of Object.entries(stats.stages))
          for(const [key,x] of Object.entries(row))out.stages[window][key]+=x
      }
    }
  })
  const assessment=contrasts(result.scores)
  const total=key=>Object.values(selective).reduce((n,p)=>n+p.stages[key].decisions,0)
  check(total('multi')===result.scores.multiTiming.v7.decisions&&
    total('pre')+total('post')===result.scores.timing.v7.decisions&&
    ['before','early','mid','late'].reduce((n,k)=>n+total(k),0)===result.scores.timing.v7.decisions,
    'inconsistent decision counts')
  return {...result,controlsHash:sha(sources),controlsPlan:sha(reference),response,selective,assessment}
}

async function main(){
  const [mode,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&name(folder)&&['controls','pilot','smoke','run','verify'].includes(mode),
    'controls|pilot|smoke|run|verify NAME')
  const path=join(root,'.local/wpk2',folder),base=join(path,'controls')
  const dir=mode==='controls'?base:path
  const release=lock(dir)
  try{
    const pilot=['pilot','smoke'].includes(mode)
    const reference=prepare(),candidate=!['controls','pilot'].includes(mode)
    const plan=prepare(candidate,pilot)
    const planFile=join(dir,'plan.json')
    if(!pilot&&candidate)check(sha(reference)===sha(read(join(base,'plan.json'))),'control settings changed')
    if(mode!=='verify')freeze(planFile,plan)
    check(sha(plan)===sha(read(planFile)),'experiment changed')
    if(mode!=='verify'){
      const jobs=Array.from({length:plan.config.jobs},(_,lane)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{dir,base,lane,plan,reference,mode}})
        w.once('error',fail)
        w.once('exit',s=>s?fail(Error('worker exit '+s)):ok())
      }))
      const failed=(await Promise.allSettled(jobs)).find(x=>x.status==='rejected')
      if(failed)throw failed.reason
    }
    check(sha(plan)===sha(prepare(candidate,pilot)),'inputs changed')
    if(mode==='controls'){console.log('PASS selective controls',sha(plan));return}
    const verified=await verifyLedger(dir,plan)
    if(pilot){console.log('PASS selective pilot',verified);return}
    const result=analyze(dir,plan,verified,base,reference)
    const file=join(dir,'result.json')
    if(mode==='run')freeze(file,result)
    check(sha(result)===sha(read(file)),'replay differs')
    console.log('PASS selective',verified,sha(result))
  }finally{release()}
}
if(!isMainThread&&workerData?.plan?.extension?.stage==='selective')await runLane(workerData)
else if(isMainThread&&process.argv[1]&&resolve(process.argv[1])===import.meta.filename)await main()
