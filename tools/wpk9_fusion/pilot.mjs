// Selection uses development tables only. Official scores and paid
// opponents are never read by the selector.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readdirSync} from 'node:fs'
import {root,read,hashFile,normalize,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical,rate} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {players,policies} from './controller.mjs'
import {league} from '../wpk9_field/league.mjs'

const rel='versions/wpk9-v2',v=join(root,rel)
export const dir=join(v,'fusion'),weights=rel+'/models/t7pd.wpk'
export const controls=['plain',...policies]
const fast=k=>({kind:'blueprint',binary:'build/wpk2',weights:rel+'/sparring/'+k+'.wpk'})
const hero=k=>({kind:'adaptive_hu',binary:'build/wpk2_'+(k==='plain'?'combined':'fusion'),weights})
export function settings(smoke){
  return normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',hands:100,
    room_ids:[0],seed:smoke?707132031:707132150,primary:'R',switch_at:50,
    blocks:smoke?1:16,rotations:smoke?1:9,jobs:smoke?1:2,
    baseline:'plain',clone:rel+'/phh/model.json',arms:Object.fromEntries(controls.map(k=>[k,hero(k)])),
    guests:{peer:fast('base'),student:fast('student'),seeker:fast('seeker')},
    lineups:['R','Swaps','Peers','Past','Attack'],
    custom:{
      Swaps:['switch','switch','guide_draw','switch','trap','fit','station','switch'],
      Peers:['peer','seeker','student','student','peer','student','peer','seeker'],
      Past:['clone','tag','clone','station','clone','fit','clone','lag'],
      Attack:['squeeze','pressure','lag','maniac','trap','guide_draw','squeeze','pressure']}})
}
const hashes=xs=>Object.fromEntries(xs.map(k=>[k,hashFile(join(root,k))]))
export function components(local=true){
  const src=['tools/wpk9_fusion/controller.mjs','tools/wpk9_fusion/pilot.mjs',
    'tools/wpk9_fusion/update.cpp','tools/wpk9_fusion/worker.cpp','tools/wpk9_field/league.mjs',
    'tools/wpk9_session/controller.mjs','tools/wpk9_combined/controller.mjs',
    'tools/wpk9_v2/engine.mjs','tools/wepoker9_stats.mjs','tools/wepoker9_worker.mjs',
    ...['fusion','drift','history','table','field','v2'].flatMap(name=>{
      const d='include/wpk9_'+name
      return readdirSync(join(root,d)).filter(k=>k.endsWith('.hpp')).sort().map(k=>d+'/'+k)
    }),weights,rel+'/history/history.wph',rel+'/session/policy.json',
    rel+'/table/table.wpt',rel+'/table/paired.json',rel+'/phh/model.json']
  return {source:hashes(src),binary:local?hashes(['build/wpk2_memory','build/wpk2_fusion','build/wpk2_combined']):null}
}
function summary(panels,c){
  const candidates=policies.map(k=>{
    const arms=panels.map(p=>p.arms[k])
    const clean=arms.every(a=>a.complete&&a.search.timeouts===0&&!a.search.fallbacks&&
      !a.search.limited&&a.latencyMs.max<3000&&a.profiles.observation.signals.disabled===0)
    const estimates=Array.from({length:c.blocks},(_,b)=>sum(arms.map(a=>a.pairedBlocks[b]))/arms.length)
    const avg=blockMean(estimates,c.blocks>1?critical(c.blocks-1,.025):null)
    const weakest=Math.min(...arms.map(a=>a.delta95.mean))
    const downside=sum(panels.map((p,i)=>Math.max(0,(arms[i].es5??0)-(p.arms.plain.es5??0))))/arms.length
    const quality=.7*avg.mean+.3*weakest-.15*downside
    return {policy:k,clean,quality,avg,weakest,downside}
  })
  const winner=candidates.filter(a=>a.clean).sort((a,b)=>b.quality-a.quality)[0]
  return {candidates,selected:winner?.policy??null}
}
function verify(r,smoke=false){
  const c=settings(smoke),n=c.hands*c.blocks*c.rotations
  check(r.format==='fusion-pilot-1'&&sha(c)===sha(r.config)&&sha(components(false).source)===sha(r.inputs.source)&&
    r.replayed===r.verified&&r.verified===n*controls.length*c.lineups.length&&
    r.panels.length===c.lineups.length&&sha(r.outcome)===sha(summary(r.panels,c)),'incorrect records')
  for(const [i,p] of r.panels.entries()){
    check(p.label===c.lineups[i]&&p.scores.length===c.blocks&&Object.keys(p.arms).join()===controls.join(),
      'pilot selection mismatch')
    const rows=p.scores.map((scores,block)=>({scores,block}))
    const stats=smoke?null:rate(rows,{...c,comparisons:r.comparisons}).ratings
    for(const [id,x] of Object.entries(p.arms)){
      const all=p.scores.flatMap(w=>w[id])
      const rateB=xs=>sum(xs)*100/(6*c.hands*c.rotations)
      const gain=p.scores.map(w=>rateB(w[id])-rateB(w.plain))
      const o=x.profiles.observation
      check(x.hands===n&&all.length===n/c.hands&&all.every(Number.isSafeInteger)&&
        sum(all)===x.chips&&Math.abs(x.bb100-x.chips*100/(6*n))<1e-7&&
        sha(gain)===sha(x.pairedBlocks)&&sha(x.delta95)===sha(blockMean(gain,smoke?null:critical(c.blocks-1,.025)))&&
        (!stats||x.es5===stats[id].es5)&&o.hands===n&&o.fallbacks===x.search.fallbacks,
        'incorrect pilot score')
      if(id==='plain')check(!o.adjusted,'unexpected static update')
      else check(o.signals.count>0&&o.signals.count<=o.decisions&&o.signals.weight<=o.signals.count&&
        o.signals.tv<=o.signals.weight+.01&&o.signals.changed<=o.signals.count&&
        (!smoke||(!x.search.fallbacks&&!x.search.limited)),'unverified mixture')
    }
  }
  return r.outcome
}
export function selectedResponse(){
  const a=read(join(dir,'pilot.json')),p=read(join(dir,'pilot.plan.json'))
  check(sha(p.config)===sha(settings(false))&&sha(a.inputs)===sha(p.inputs),'changed pilot plan')
  const x=verify(a).selected
  check(policies.includes(x),'no eligible response')
  return x
}

async function run(out,smoke){
  const c=settings(smoke)
  if(!smoke)check(sha({config:c,inputs:components()})===sha(read(join(dir,'pilot.plan.json'))),'changed pilot')
  const plan=await league(out,c,components,()=>players(controls),(id,seat,l)=>l.session(id,seat),'fusion')
  const verified=await verifyLedger(out,plan),raw=score(out,plan),r=compact(raw),digests=[]
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const [k,x] of Object.entries(p.arms))
      x.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  for(const b of blocks(out,plan)){
    digests.push(sha(b))
    for(const [i,p] of b.panels.entries()){
      for(let j=0;j<c.rotations;j++){
        const first=k=>p.results[k][j].ledger.slice(0,10).map(x=>[x.request,x.net])
        const base=sha(first('plain'))
        for(const k of policies)check(sha(first(k))===base,'pre-observation mismatch')
      }
      r.panels[i].scores.push(Object.fromEntries(controls.map(k=>[k,p.results[k].map(x=>x.chips)])))
    }
  }
  check(sha(digests)===r.records,'changed blocks')
  const report={...r,format:'fusion-pilot-1',inputs:plan.extension,verified,outcome:summary(r.panels,c)}
  console.log('PASS development screening',verified,verify(report,smoke))
  freeze(join(out,'result.json'),report)
  if(!smoke)freeze(join(dir,'pilot.json'),report)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,out]=process.argv.slice(2)
  if(op==='plan')freeze(join(dir,'pilot.plan.json'),{config:settings(false),inputs:components()})
  else if(op==='verify')console.log('PASS fusion pilot',selectedResponse())
  else if(['smoke','run'].includes(op)&&out)await run(resolve(out),op==='smoke')
  else throw Error('pilot.mjs plan | smoke NEW_DIR | run DIR | verify')
}
