// Subsequent research only. Eight public populations and new simulated
// decks. First-stage and second-stage default selection never read this.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {normalize,read,hashFile,root,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {blockMean,critical,rate} from '../wepoker9_rating.mjs'
import {league} from '../wpk9_field/league.mjs'
import {components,settings as base,selectedResponse,weights} from '../wpk9_fusion/pilot.mjs'
import {players,modes} from './controller.mjs'

export const dir=join(root,'versions/wpk9-v2/balance')
const planFile=join(dir,'plan.json'),resultFile=join(dir,'trial.json')
const strategy=kind=>({kind:'adaptive_hu',binary:'build/wpk2_'+(kind==='fusion'?'fusion':'balance'),weights})
const keys=['B','J','Field','R','Swaps','Peers','Past','Attack']
function settings(smoke){
  const c=base(smoke)
  return normalize({...c,blocks:smoke?1:48,seed:smoke?1894020077:1894023533,
    lineups:keys,primary:'B',baseline:'fusion',
    custom:{...c.custom,Field:read(join(dir,'../config/river.json')).custom.Field},
    arms:Object.fromEntries(modes.map(k=>[k,strategy(k)]))})
}
const hashes=xs=>Object.fromEntries(xs.map(k=>[k,hashFile(join(root,k))]))
export function evidence(binary=null){
  const files=['include/wpk9_balance/plan.hpp','include/wpk9_river/solver.hpp',
    'include/wpk9_river/public.hpp','tools/wpk9_balance/worker.cpp','tools/wpk9_balance/controller.mjs',
    'tools/wpk9_balance/trial.mjs','tools/wpk9_balance/measure.mjs','versions/wpk9-v2/fusion/defense.json',
    'versions/wpk9-v2/fusion/protocol.json']
  return {policy:selectedResponse(),source:{...components(false).source,...hashes(files)},
    binary:binary??{...components().binary,...hashes(['build/wpk2_balance'])}}
}
function summary(r,c){
  const t=c.blocks===1?null:critical(c.blocks-1,.025)
  const difference=(id,reference)=>{
    const changes=r.panels.map(p=>p.scores.map(w=>(sum(w[id])-sum(w[reference]))*100/(6*c.rotations*c.hands)))
    const paired=Array.from({length:c.blocks},(_,b)=>sum(changes.map(row=>row[b]))/changes.length)
    return {overall:blockMean(paired,t),byTable:Object.fromEntries(keys.map((k,i)=>[k,blockMean(changes[i],t)]))}
  }
  const stats={}
  for(const id of modes){
    const cells=r.panels.map(p=>p.arms[id])
    const by=fn=>sum(cells.map(fn))
    const component=k=>by(x=>x.profiles.observation.signals.balance?.[k]??0)
    const first=component('first')
    stats[id]={hands:by(a=>a.hands),decisions:by(a=>a.search.decisions),max:Math.max(...cells.map(a=>a.latencyMs.max)),
      limited:by(a=>a.search.limited),fallback:by(a=>a.search.fallbacks),timeouts:by(a=>a.search.timeouts),
      disabled:by(a=>a.profiles.observation.signals.disabled),failed:component('failed'),
      solved:component('solved'),updated:component('updated'),first,continued:component('continued'),
      altered:component('altered'),constrained:component('constrained'),offTree:component('off_tree'),
      averages:first?Object.fromEntries(['guardGap','finalGap','securityChange','allowance','movement']
        .map(k=>[k,component(k)/first])):null}
  }
  return {stats,change:difference('balance','fusion'),protect:difference('defend','fusion'),
    learn:difference('balance','defend')}
}
function validate(r,smoke=false){
  const c=settings(smoke),samples=c.blocks*c.rotations*c.hands
  check(r.format==='wpk9-balance-development-1'&&r.replayed===samples*keys.length*3&&r.verified===r.replayed&&
    sha(c)===sha(r.config)&&sha(r.inputs)===sha(evidence(r.inputs.binary))&&
    (smoke||sha(read(planFile))===sha({config:c,inputs:r.inputs}))&&r.panels.length===keys.length&&
    sha(r.outcome)===sha(summary(r,c)),'changed river comparison')
  for(const [i,p] of r.panels.entries()){
    check(p.label===keys[i]&&Object.keys(p.arms).join()===modes.join()&&p.scores.length===c.blocks,'scope mismatch')
    const stats=smoke?null:rate(p.scores.map((scores,block)=>({block,scores})),{...c,comparisons:r.comparisons}).ratings
    for(const [id,a] of Object.entries(p.arms)){
      const all=p.scores.flatMap(w=>w[id])
      const per=xs=>sum(xs)*100/(6*c.rotations*c.hands)
      const dif=p.scores.map(w=>per(w[id])-per(w.fusion))
      const o=a.profiles.observation
      check(a.complete&&a.hands===samples&&all.every(Number.isSafeInteger)&&all.length===samples/c.hands&&
        sum(all)===a.chips&&Math.abs(a.bb100-100*a.chips/(6*samples))<1e-7&&sha(a.pairedBlocks)===sha(dif)&&
        sha(a.delta95)===sha(blockMean(dif,smoke?null:critical(c.blocks-1,.025)))&&o.hands===samples&&
        (!stats||stats[id].es5===a.es5)&&(!smoke||(!a.search.fallbacks&&!a.search.limited)),'score mismatch')
      if(id==='fusion')continue
      const z=o.signals.balance
      check(z.solved===z.first+z.continued&&z.altered<=z.solved&&z.constrained<=z.first&&
        z.updated<=z.first&&z.first<=z.solved&&z.solved<=a.search.decisions&&
        Math.abs(z.guardGap-z.finalGap-z.securityChange)<1e-5&&z.securityChange+z.allowance>=-1e-5&&
        z.finalGap>=-1e-5&&z.movement<=.93*z.first+1e-6&&
        (id!=='defend'||(!z.movement&&!z.allowance&&!z.updated)),'incorrect protection totals')
    }
  }
  console.log('PASS',r.replayed,'river study',r.inputs.policy)
}
async function run(path,smoke){
  const c=settings(smoke),inputs=evidence()
  if(!smoke)check(sha(read(planFile))===sha({config:c,inputs}),'configuration changed')
  const plan=await league(path,c,()=>evidence(),()=>players(inputs.policy),(id,seat,h)=>h.session(id,seat),'balance')
  const verified=await verifyLedger(path,plan)
  const raw=score(path,plan),r=compact(raw)
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const [k,a] of Object.entries(p.arms))
      a.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  const hashes=[]
  for(const b of blocks(path,plan)){
    hashes.push(sha(b))
    for(const [i,p] of b.panels.entries()){
      for(let j=0;j<c.rotations;++j){
        const games=modes.map(k=>p.results[k][j])
        const first=g=>sha(g.ledger.slice(0,10).map(t=>[t.request,t.net]))
        check(games.every(g=>g.cards===games[0].cards&&g.rot===games[0].rot)&&
          first(games[1])===first(games[2]),'unpaired cards or premature response')
      }
      r.panels[i].scores.push(Object.fromEntries(modes.map(k=>[k,p.results[k].map(g=>g.chips)])))
    }
  }
  check(sha(hashes)===r.records,'ledger changed')
  const report={...r,format:'wpk9-balance-development-1',inputs,verified,outcome:summary(r,c)}
  validate(report,smoke)
  freeze(join(path,'result.json'),report)
  if(!smoke)freeze(resultFile,report)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,out]=process.argv.slice(2)
  if(op==='plan')freeze(planFile,{config:settings(false),inputs:evidence()})
  else if(op==='verify')validate(read(resultFile))
  else if(['run','smoke'].includes(op)&&out)await run(resolve(out),op==='smoke')
  else throw Error('trial.mjs plan | run DIRECTORY | smoke DIRECTORY | verify')
}

