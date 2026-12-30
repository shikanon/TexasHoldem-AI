// Four arms isolate changes to the likelihood net from changes due to
// carrying public counts between hands. No change of value model or budgets.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {root,read,hashFile,normalize,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {players} from './agent.mjs'
import {league} from '../wpk9_field/league.mjs'

const rel='versions/wpk9-v2',v=join(root,rel),dir=join(v,'joint')
const {trial}=read(join(v,'config/joint.json'))
const old=rel+'/models/t7pd.wpk',joint=rel+'/joint/joint.wpk'
const lane=weights=>({kind:'adaptive_hu',binary:'build/wpk2_combined',weights})
const fast=k=>({kind:'blueprint',binary:'build/wpk2',weights:rel+'/sparring/'+k+'.wpk'})
function settings(smoke){
  return normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',hands:100,
    room_ids:[0],seed:smoke?trial.seed-79:trial.seed,primary:'R',switch_at:50,
    blocks:smoke?1:trial.blocks,rotations:smoke?1:9,jobs:smoke?1:2,
    baseline:'history',clone:rel+'/phh/model.json',arms:{
      plain:lane(old),history:lane(old),jointStatic:lane(joint),joint:lane(joint)},
    guests:{peer:fast('base'),student:fast('student'),seeker:fast('seeker'),
      search:{kind:'blueprint',binary:'build/wpk2e',weights:old}},
    lineups:['R','Switches','Network','Pool','Mixed'],
    custom:{
      Switches:['switch','fit','switch','lag','switch','guide_draw','switch','squeeze'],
      Network:['peer','seeker','student','student','peer','seeker','peer','student'],
      Pool:['clone','tag','clone','lag','clone','squeeze','clone','equity_loose'],
      Mixed:['search','trap','student','peer','pressure','guide_draw','seeker','tag']}})
}
const files=names=>Object.fromEntries(names.map(k=>[k,hashFile(join(root,k))]))
function inputs(local=true){
  const source=files(['tools/wpk9_joint/agent.mjs','tools/wpk9_joint/trial.mjs',
    'tools/wpk9_combined/controller.mjs','tools/wpk9_combined/worker.cpp','tools/wpk9_field/league.mjs',
    'tools/wpk9_session/controller.mjs','include/wpk9_field/search.hpp','include/wpk9_history/style.hpp',
    'tools/wpk9_v2/engine.mjs',rel+'/joint/history.wph',rel+'/joint/fit.json',rel+'/history/history.wph',
    rel+'/phh/model.json',rel+'/config/joint.json'])
  return {source,solver:local?hashFile(join(root,'build/wpk2_combined')):null}
}
function contrasts(rows){
  const t=rows.length>1?critical(rows.length-1,.025):null
  const pairs={jointVsOld:[0,-1,0,1],plainChange:[-1,0,1,0],
    historyBefore:[-1,1,0,0],historyAfter:[0,0,-1,1],interaction:[1,-1,-1,1]}
  return Object.fromEntries(Object.entries(pairs).map(([key,d])=>{
    const xs=rows.map(row=>sum(['plain','history','jointStatic','joint'].map(
      (k,i)=>d[i]*sum(row[k])))/(6*row.plain.length))
    return [key,blockMean(xs,t)]
  }))
}
function pooled(panels){
  const n=panels[0].scores.length
  return contrasts(Array.from({length:n},(_,i)=>Object.fromEntries(Object.keys(panels[0].arms).map(
    id=>[id,panels.flatMap(p=>p.scores[i][id])]))))
}
function verify(r,smoke=false){
  const c=settings(smoke),n=c.blocks*c.hands*c.rotations,keys=Object.keys(c.arms)
  const required=[...Object.values(c.arms),...Object.values(c.guests)].map(x=>x.weights)
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  check(r.format==='wpk2-joint-trial-1'&&sha(c)===sha(r.config)&&r.verified===r.replayed&&
    r.replayed===n*keys.length*c.lineups.length&&r.panels.length===c.lineups.length&&
    sha(r.inputs.source)===sha(inputs(false).source)&&/^[a-f0-9]{64}$/.test(r.inputs.solver)&&
    sha(files(required))===sha(r.weights)&&sha(pooled(r.panels))===sha(r.mean),
    'different joint experiment')
  for(const [i,p] of r.panels.entries()){
    check(p.label===c.lineups[i]&&p.scores.length===c.blocks&&sha(p.pairs)===sha(contrasts(p.scores))&&
      sha(Object.keys(p.arms))===sha(keys),'unmatched joint arms')
    const mean=row=>sum(row)*100/(6*c.hands*c.rotations)
    for(const [id,a] of Object.entries(p.arms)){
      const x=p.scores.flatMap(s=>s[id]),d=p.scores.map(s=>mean(s[id])-mean(s[c.baseline]))
      const observed=a.profiles.observation
      check(a.complete&&a.hands===n&&x.length===n/100&&x.every(Number.isSafeInteger)&&
        sum(x)===a.chips&&Math.abs(a.bb100-sum(x)*100/(6*n))<1e-7&&sha(a.pairedBlocks)===sha(d)&&
        sha(a.delta95)===sha(blockMean(d,t))&&observed.hands===n&&
        observed.decisions+observed.fallbacks===a.search.decisions&&observed.fallbacks===a.search.fallbacks,
        'summary mismatch')
      if(id==='history'||id==='joint')
        check(observed.adjusted>0&&!observed.signals.table,'no historical decisions')
      else check(observed.adjusted===0,'control used history')
      if(smoke)check(a.search.fallbacks===0&&!a.search.limited,'unexpected fallback')
    }
  }
  console.log('PASS joint trial',r.replayed,r.mean.jointVsOld)
}
async function run(out,smoke){
  const c=settings(smoke)
  check(smoke||sha(c)===sha(read(join(dir,'plan.json'))),'arm settings changed')
  const plan=await league(out,c,inputs,players,(id,seat,hero)=>hero.session(id,seat),'joint')
  const verified=await verifyLedger(out,plan),raw=score(out,plan),r=compact(raw)
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const [k,a] of Object.entries(p.arms))
      a.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  const records=[]
  for(const b of blocks(out,plan)){
    records.push(sha(b))
    for(const [i,p] of b.panels.entries())
      r.panels[i].scores.push(Object.fromEntries(Object.entries(p.results).map(
        ([k,v])=>[k,v.map(row=>row.chips)])))
  }
  check(sha(records)===r.records,'mismatched outcomes')
  for(const p of r.panels)p.pairs=contrasts(p.scores)
  const required=[...Object.values(c.arms),...Object.values(c.guests)].map(x=>x.weights)
  const record={...r,format:'wpk2-joint-trial-1',verified,inputs:plan.extension,
    mean:pooled(r.panels),weights:files(required)}
  verify(record,smoke)
  freeze(join(out,'result.json'),record)
  if(!smoke&&!existsSync(join(dir,'trial.json')))freeze(join(dir,'trial.json'),record)
}
const [op,out]=process.argv.slice(2)
if(op==='plan')freeze(join(dir,'plan.json'),settings(false))
else if(op==='verify')verify(read(join(dir,'trial.json')))
else if(out&&(op==='run'||op==='smoke'))await run(resolve(out),op==='smoke')
else throw Error('trial.mjs plan | smoke DIR | run DIR | verify')
