// A two-by-two comparison with common deals. Nothing from a scored study
// can be supplied as training data to the decision layer.
import {join,resolve} from 'node:path'
import {root,read,hashFile,normalize,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {tracker} from '../wpk9_session/controller.mjs'
import {engines,createAgent} from './controller.mjs'
import {league} from './league.mjs'

const version=join(root,'versions/wpk9-v2'),store=join(version,'field')
const {plain,champion}=read(join(version,'session/protocol.json')).settings.arms
const model=x=>({kind:'blueprint',binary:'build/wpk2',weights:'versions/wpk9-v2/sparring/'+x+'.wpk'})
const config=smoke=>normalize({
  engine:'build/wpk9_search',phase:'pilot',history:'ledger',hands:100,room_ids:[0],primary:'R',
  seed:smoke?89101723:89101801,rotations:smoke?1:9,blocks:smoke?1:32,switch_at:45,jobs:smoke?1:2,
  baseline:'plain',arms:{plain,heads:champion,multi:champion,both:champion,...(smoke?{zero:champion}:{})},
  guests:smoke?{}:{peer:model('base'),student:model('student'),seeker:model('seeker'),search:{...plain}},
  lineups:smoke?['R']:['R','Shift','Press','Peers','Mixed'],
  custom:smoke?{}:{
    Shift:['lag','switch','tag','switch','station','switch','trap','switch'],
    Press:['maniac','squeeze','lag','station','pressure','maniac','lag','passive'],
    Peers:['student','peer','seeker','student','seeker','peer','student','seeker'],
    Mixed:['search','seeker','trap','peer','fit','pressure','guide_draw','student']
  }
})
const names=['tools/wpk9_field/trial.mjs','tools/wpk9_field/league.mjs','tools/wpk9_field/controller.mjs',
  'tools/wpk9_field/worker.cpp','include/wpk9_field/search.hpp','include/wpk9_field/public.hpp',
  'tools/wpk9_session/controller.mjs',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/session/policy.json','tools/wpk9_history/worker.cpp',
  'include/wpk9_history/style.hpp','tools/wpk9_v2/engine.mjs']
const hashes=xs=>Object.fromEntries(xs.map(x=>[x,hashFile(join(root,x))]))
const identity=()=>({source:hashes(names),binary:hashes(['build/wpk2_field','build/wpk2_history'])})
function contrasts(rows){
  const t=rows.length>1?critical(rows.length-1,.025):null
  const map={alone:[1,-1,0,0],with_heads:[0,0,1,-1],joint:[0,-1,1,0],interaction:[-1,1,1,-1]}
  return Object.fromEntries(Object.entries(map).map(([name,coef])=>[name,blockMean(rows.map(r=>
    sum(['multi','plain','both','heads'].map((key,i)=>coef[i]*sum(r[key])))/(6*r.plain.length)),t)]))
}
function verify(result,smoke=false){
  const c=config(smoke),keys=Object.keys(c.arms),n=c.hands*c.rotations*c.blocks
  const weights=Object.values({...c.arms,...c.guests}).map(a=>a.weights)
  check(result.format==='wpk2-field-1'&&sha(result.config)===sha(c)&&result.replayed===result.verified&&
    result.verified===n*c.lineups.length*keys.length&&result.panels.length===c.lineups.length&&
    sha(result.weights)===sha(hashes(weights))&&sha(result.source)===sha(hashes(names)),'field trial changed')
  for(const [i,p] of result.panels.entries()){
    check(p.label===c.lineups[i]&&p.scores.length===c.blocks&&sha(p.pairs)===sha(contrasts(p.scores)),
      'field contrasts changed')
    for(const k of keys){
      const a=p.arms[k],scores=p.scores.map(x=>x[k])
      const delta=scores.map((x,j)=>sum(x)/(6*c.rotations)-sum(p.scores[j].plain)/(6*c.rotations))
      const net=scores.flat()
      check(a.complete&&a.hands===n&&net.length===n/100&&net.every(Number.isSafeInteger)&&
        a.chips===sum(net)&&Math.abs(a.bb100-100*a.chips/(6*n))<1e-7&&
        sha(a.pairedBlocks)===sha(delta),'field scores changed')
      if(k!=='plain'){
        const h=a.profiles.observed
        check(h.hands===n&&h.adjusted>0&&h.changed<=h.adjusted&&h.fallbacks<=a.search.fallbacks,
          'invalid observation counts')
      }
    }
    if(smoke){
      check(keys.every(k=>!p.arms[k].search.fallbacks&&!p.arms[k].search.limited),'smoke fallback')
      check(p.arms.both.profiles.observed.signals.heads_up>0,'no heads-up adaptation')
    }
  }
  console.log('PASS multiway',result.replayed,'replayed')
}
async function run(out,smoke){
  const c=config(smoke)
  if(!smoke)check(sha(c)===sha(read(join(store,'plan.json'))),'different field experiment')
  const plan=await league(out,c,identity,engines,(id,seat,hero)=>
    id==='heads'?tracker(seat,hero.extra):createAgent(seat,hero,id),'multiway',b=>{
    if(smoke)for(const {results:z} of b.panels)
      check(z.heads.every((r,j)=>r.actions===z.zero[j].actions),'regression at zero observation strength')
  })
  const verified=await verifyLedger(out,plan)
  const original=score(out,plan),r=compact(original)
  const keys=Object.keys(c.arms),scores=[]
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const id of keys)if(id!=='plain')p.arms[id].profiles.observed=
      original.panels[i].arms[id].profiles.adapters[id==='heads'?'hero/session':'hero/field']
  }
  for(const b of blocks(out,plan)){
    scores.push(sha(b))
    for(const [i,p] of b.panels.entries())r.panels[i].scores.push(
      Object.fromEntries(keys.map(id=>[id,p.results[id].map(s=>s.chips)])))
  }
  check(sha(scores)===r.records,'changed records')
  for(const p of r.panels)p.pairs=contrasts(p.scores)
  const weights=Object.fromEntries(Object.entries(plan.inputs.sources).filter(([x])=>x.endsWith('.wpk')))
  const report={...r,format:'wpk2-field-1',verified,...plan.extension,weights}
  verify(report,smoke)
  freeze(join(out,'result.json'),report)
  for(const p of r.panels)console.log(p.label,p.pairs.with_heads.mean,p.pairs.joint.mean)
}
const [op,dir]=process.argv.slice(2)
if(op==='plan')freeze(join(store,'plan.json'),config(false))
else if(op==='verify')verify(read(join(store,'trial.json')))
else if(dir&&(op==='run'||op==='smoke'))await run(resolve(dir),op==='smoke')
else throw Error('trial.mjs plan | smoke DIR | run DIR | verify')

