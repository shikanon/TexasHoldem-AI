// Training and controls never read any new-candidate outcome.
import {join,resolve} from 'node:path'
import {root,normalize,provenance,sha,hashFile,read,check} from '../wpk9/config.mjs'
import {rule,others,styles} from '../wpk9/opponents.mjs'
import {fusedSeat,engineFusion,memory} from '../wpk9_fusion/controller.mjs'
import {trialSeat} from '../wpk9_full/controller.mjs'

export const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
export const controls=['active','full'], candidates=['v1','v2','v3']
export const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const marker='equity_tight'
const change=(from,to,first=201,last=500)=>({from,to,first,last})
export const schedules={
  Abrupt:[change('nit','maniac'),'tag',change('guide','lag'),'station',
    change('passive','pressure'),'trap',change('fit','squeeze'),'odd'],
  Stagger:[change('tag','lag'),'guide_draw',change('pressure','odd',246),'trap',
    change('passive','squeeze',291),'station',change('lag','short',336),'fit'],
  Return:[change('maniac','nit',201,350),'odd',change('station','pressure',201,350),'guide_draw',
    change('squeeze','passive',201,350),'tag',change('lag','fit',201,350),'trap'],
  Stable:['guide','nit','tag','lag','station','passive','squeeze','trap']
}
const labels=Object.keys(schedules)
const arm=binary=>({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/'+binary})
const additional=['tools/wpk9_context/protocol.mjs','tools/wpk9_context/trial.mjs',
  'tools/wpk9_full/controller.mjs','tools/wpk9_full/archive.mjs','tools/wpk9_full/model.mjs',
  'tools/wpk9_full/service.mjs','tools/wpk9_hybrid/belief.mjs','tools/wpk9_bayes/model.mjs',
  'tools/wpk9_bayes/events.mjs','tools/wpk9_bayes/adaptive.mjs','tools/wpk9_bayes/adaptive_priors.json',
  'tools/wpk9_recalibrated/mixture.mjs','tools/wpk9_recalibrated/filter.mjs','tools/wpk9_recalibrated/fit.json',
  'tools/wpk9_offline/train.mjs','tools/wpk9_session/controller.mjs','tools/wpk9_fusion/controller.mjs',
  'tools/wpk9_combined/controller.mjs','tools/wpk9_v2/engine.mjs','tools/wpk9/ledger.mjs',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/table/table.wpt',
  'versions/wpk9-v2/table/paired.json','build/wpk2_memory','build/wepoker9']
export const codeHashes=paths=>by(paths,k=>hashFile(join(root,k)))
export function prepare(snapshot,smoke=false,withCandidates=false){
  check(snapshot.through===11800&&sha(snapshot)===read(join(root,'reports/wpk9-full-timing.json')).timings[11800].seedHash,
    'expected historical 11800 development snapshot')
  for(const panel of Object.values(schedules))for(const x of panel)check(typeof x==='string'?styles[x]:
    styles[x.from]&&styles[x.to]&&x.first>=201&&x.first<=x.last&&x.last<=500,'bad schedule')
  const arms={active:arm('wpk2_fusion'),full:arm('wpk2_offline')}
  if(withCandidates)Object.assign(arms,by(candidates,()=>arm('wpk2_context')))
  const config=normalize({phase:smoke?'pilot':'holdout',engine:'build/wpk9_search',history:'ledger',
    seed:smoke?67005831:67005893,blocks:smoke?1:64,hands:smoke?35:500,jobs:smoke?1:8,rotations:1,
    room_ids:[0],lineups:labels,custom:by(labels,l=>schedules[l].map(x=>typeof x==='string'?x:marker)),
    balance:'carry',primary:'Abrupt',switch_at:200,baseline:'active',arms})
  const files=additional.concat(withCandidates?
    ['controller.mjs','worker.cpp','continuation.hpp','fit.json','fit.mjs','predict.mjs','stats.mjs']
      .map(x=>'tools/wpk9_context/'+x):[])
  return {version:'wpk9-1.1',config,inputs:provenance(config,trainer),external:null,projection:null,
    extension:{stage:'context',schedules,seedHash:sha(snapshot),code:codeHashes(files),candidates,
      controls,eligibleForPromotion:false,
      protocol:'Fixed sample. New deck per block, shared by all tables and arms. Rotate the hero and roster at each block. 100 BB carry, room 0. No exam fitting, substitutions, or early stopping.',
      estimands:'Each of V1 V2 V3 minus active. Post = hands 201..500 across Abrupt Stagger Return. Multi = net in hero-live flops of 3+ incl runouts, zero elsewhere, divided by ALL hands across four panels. BB/100 after rake. Intersection, full, panels, late and early splits descriptive.',
      inference:'Paired t on independent deck blocks, Bonferroni two-sided family 95% across six primary contrasts. Evidence of stability requires both adjusted lower bounds positive, no overall or stable-table regression in point estimates, no limit, fallback, timeout or 3 s breach. Keep current defaults unless independently confirmed.',
      windows:{post:[201,500],early:[201,250],mid:[251,350],late:[351,500]}}}
}
function phase(role,t){return t<role.first?'before':t<=role.last?'during':'after'}
function slot(seat,rot,b){
  const index=others.indexOf((seat+9-rot)%9)
  check(index>=0,'hero in opponent slot')
  return (index+b)%8
}
const routes=()=>Array.from({length:8},()=>({before:0,during:0,after:0}))
function flopLive(receipt,seat){
  if(!receipt.saw_flop)return 0
  const out=new Set(receipt.actions.filter(x=>x.street===0&&x.action==='f').map(x=>x.seat))
  return out.has(seat)?0:9-out.size
}
export function session(rt,c,b,rot,id,label,snapshot,build){
  const seat=(2+rot)%9
  const solver=id==='active'?engineFusion():null,reader=solver?memory():null
  const agent=solver?fusedSeat(seat,solver,reader,'active'):id==='full'?
    trialSeat(seat,structuredClone(snapshot)):build(seat,id)
  const routed=routes(),flops=[],trace={mixed:0,changed:0,weight:0,raises:0,pre:0,post:0,
    multiSearch:0,worlds:0,replies:0,reraises:0,penalty:0,personal:0,context:0,modelDecisions:0}
  let next=1
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong seat')
    const r=await agent.decide(q,legal),f=r.fusion
    check(!r.fallback&&f?.observed===next-1,'policy error: '+r.fallback)
    if(id==='full'&&f.modelThrough){
      check(f.modelThrough===snapshot.through&&next>50,'wrong calibration history')
      trace.modelDecisions++
    }
    trace.mixed+=Number(f.weight>0)
    trace.changed+=Number(f.base!==r.action)
    trace.weight+=f.weight
    trace[q.board?'post':'pre']++
    trace.raises+=Number(r.action.startsWith('r'))
    trace.multiSearch+=Number(!!q.board&&r.route==='multi')
    for(const k of ['worlds','replies','reraises','penalty','personal','context'])trace[k]+=f[k]??0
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
      flops.push(flopLive(receipt,seat))
      next++
    },
    stats(){
      const a=agent.stats()
      check(a.hands===next-1&&a.decisions===trace.pre+trace.post&&a.changed===trace.changed,'inconsistent trace')
      return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace,routed,
        flopLive:flops,forecast:a.forecast??null}
    },
    close(){agent.close();reader?.close();solver?.close()}
  }
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      const i=slot(q.seat,rot,b),role=schedules[label][i]
      check(kind===marker&&typeof role==='object','unexpected route')
      const side=phase(role,next)
      routed[i][side]++
      return rule(side==='during'?role.to:role.from,q,view,u,evaluate)
    }}
}
export function auditRoutes(block,plan){
  for(const p of block.panels)for(const [id,[r]] of Object.entries(p.results)){
    const hero=(2+r.rot)%9,a=r.stats.adapters[hero],seen=routes()
    for(const [t,h] of r.ledger.entries())for(const [s] of h.request.actions)if(s!==hero){
      const i=slot(s,r.rot,block.index),role=schedules[p.label][i]
      if(typeof role==='object')seen[i][phase(role,t+1)]++
    }
    check(a.hands===r.history.length&&a.decisions===r.search.decisions&&sha(seen)===sha(a.routed)&&
      a.flopLive.length===a.hands&&!a.fallbacks,'bad route or missing action '+id)
    if(plan.config.phase==='holdout')for(const [i,role] of schedules[p.label].entries())if(typeof role==='object')
      check(seen[i].before&&seen[i].during&&(role.last===500||seen[i].after),'untested shift')
  }
}

