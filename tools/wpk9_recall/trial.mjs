// All strategies get the same frozen self-play response, maximum search
// budget, change detector, confidence and river guard. Only counts change.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {normalize,root,read,hashFile,sha,freeze,check,sum} from '../wpk9/config.mjs'
import {league} from '../wpk9_field/league.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judges} from '../wpk9_v2/evidence.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {settings,selected} from '../wpk9_pool/controller.mjs'
import {verify as retest} from './retest.mjs'
import {lane} from './controller.mjs'

const rel='versions/wpk9-v2/',dir=join(root,rel,'recall'),file=k=>join(dir,k+'.json')
const arms=['original','medium','learned'],choices=['river1','river2']
const times=[10,25,50,100,150,170,200,250,300],tables=['R','Moves','Network','PoolMix']
const hashes=keys=>Object.fromEntries(keys.map(k=>[k,hashFile(join(root,k))]))
const executables=['wpk2_memory','wpk2_recall','wpk2_balance','wpk2_retry_fusion'].map(x=>'build/'+x)
const guest=name=>({kind:'blueprint',weights:rel+name+'.wpk',binary:'build/wpk2'})
function config(id,smoke){
  const arm={kind:'adaptive_hu',binary:'build/wpk2_retry_fusion',weights:rel+settings(id).model}
  return normalize({phase:'pilot',seed:smoke?1587404159:1587419203,room_ids:[0],
    jobs:smoke?1:3,history:'ledger',engine:'build/wpk9_search',hands:300,switch_at:150,
    blocks:smoke?1:48,rotations:smoke?1:9,primary:'R',baseline:arms[0],lineups:tables,
    arms:Object.fromEntries(arms.map(k=>[k,{...arm}])),
    guests:{pupil:guest('sparring/student'),base:guest('sparring/base'),
      second:guest('pool/student2'),rival:guest('pool/seeker2')},
    clone:rel+'phh/model.json',custom:{
      Moves:['switch','trap','switch','tag','switch','lag','switch','squeeze'],
      Network:['pupil','base','second','rival','pupil','second','rival','base'],
      PoolMix:['clone','tag','clone','lag','clone','pressure','station','clone']}})
}
function design(){
  check(retest(read(file('retest'))),'prediction gate failed')
  return {format:'wpk2-recall-long-1',versions:choices.map(k=>config(k,false)),arms,
    controls:['original','medium'],family:2*(tables.length+1),times,selection:'selected river representative',
    source:{...judges(),...hashes(['tools/wpk9_recall/update.cpp','tools/wpk9_recall/controller.mjs',
      'tools/wpk9_recall/trial.mjs','tools/wpk9_field/league.mjs','tools/wpk9_balance/controller.mjs',
      'tools/wpk9_pool/controller.mjs','tools/wpk9_fusion/controller.mjs',
      rel+'pool/design.json',rel+'pool/snapshots.json',rel+'recall/retest.json',rel+'recall/calibrated.wpm'])}}
}
function identity(id,smoke,binary=hashes(executables)){
  check(choices.includes(id)&&sha(Object.keys(binary))===sha(executables)&&
    Object.values(binary).every(x=>/^[0-9a-f]{64}$/.test(x)),'bad strategy IDs')
  if(smoke)return {id,smoke,binary}
  check(sha(design())===sha(read(file('duel-plan')))&&selected('river')===id,'changed opponent or design')
  return {id,binary,plan:hashFile(file('duel-plan')),selected:hashFile(join(dir,'../pool/selected.json'))}
}
function paired(games,c){
  const rows=times.map(()=>arms.map(()=>0))
  for(const [j,control] of games.original.entries()){
    const hero=(2+control.rot)%9
    for(const [k,name] of arms.entries()){
      const g=games[name][j]
      check(g.rot===control.rot&&g.cards===control.cards&&g.ledger.length===c.hands,
        'different cards or seat')
      for(const [i,r] of g.ledger.entries()){
        if(i<10)check(sha(r.request)===sha(control.ledger[i].request)&&
          sha(r.net)===sha(control.ledger[i].net),'not cold')
        rows[times.findIndex(t=>t>i)][k]+=r.net[hero]
      }
    }
  }
  return rows
}
export function evaluate(c,windows,panels){
  const indexes=tables.map((_,j)=>j),overall=windows.map(z=>indexes.map(j=>z[j]))
  function segment(ids,lo,hi,adjusted){
    const count=times[hi]-(times[lo-1]??0)
    const k=100/(6*count*c.rotations*ids.length)
    const rows=overall.map(entry=>arms.map((id,a)=>k*sum(ids.map(i=>sum(entry[i].slice(lo,hi+1).map(row=>row[a]))))))
    const net=Object.fromEntries(arms.map((id,j)=>[id,sum(rows.map(v=>v[j]))/rows.length]))
    function interval(a,alpha){
      const points=rows.map(r=>r[2]-r[a])
      return blockMean(points,rows.length>1?critical(rows.length-1,alpha):null)
    }
    const differences=arms.slice(0,2).map((id,j)=>({id,ordinary:interval(j,.025),
      simultaneous:adjusted?interval(j,.025/(2*(tables.length+1))):null}))
    return {start:(times[lo-1]??0)+1,end:times[hi],n:count*ids.length*c.rotations*c.blocks,net,differences}
  }
  const byTable=tables.map((label,i)=>({label,all:segment([i],0,8,true),
    windows:times.map((_,j)=>segment([i],j,j,false))}))
  const all=segment(indexes,0,8,true)
  const stats=Object.fromEntries(arms.map(k=>{
    const seats=panels.map(p=>p.arms[k])
    const total=f=>sum(seats.map(f))
    const limited=total(x=>x.search.limited),fallback=total(x=>x.search.fallbacks),
      disabled=total(x=>x.profiles.observation.signals.disabled),timeouts=total(x=>x.search.timeouts),
      failed=total(x=>x.profiles.observation.signals.balance.failed),
      max=Math.max(...seats.map(x=>x.latencyMs.max))
    return [k,{decisions:total(x=>x.search.decisions),max,
      p95:Math.max(...seats.map(x=>x.latencyMs.p95)),limited,fallback,disabled,timeouts,failed,
      solved:total(x=>x.profiles.observation.signals.balance.solved),
      clean:!limited&&!fallback&&!disabled&&!failed&&!timeouts&&max<3000}]
  }))
  const clear=all.differences.every(x=>Number.isFinite(x.simultaneous.lower)&&x.simultaneous.lower>0)&&
    Object.values(stats).every(x=>x.clean)
  return {all,byTable,stats,clear}
}
export function verify(r,smoke=false){
  const c=config(r.inputs.id,smoke),n=c.hands*c.blocks*c.rotations
  check(r.format==='wpk2-recall-comparison-1'&&r.verified===r.replayed&&r.verified===n*arms.length*tables.length&&
    sha(identity(r.inputs.id,smoke,r.inputs.binary))===sha(r.inputs)&&sha(r.config)===sha(c)&&
    r.panels.length===tables.length&&r.windows.length===c.blocks&&r.windows.every(block=>
      block.length===tables.length&&block.every(sequence=>sequence.length===times.length&&
        sequence.every(w=>w.length===3&&w.every(Number.isSafeInteger))&&new Set(sequence[0]).size===1))&&
    sha(r.outcome)===sha(evaluate(c,r.windows,r.panels)),'invalid temporal study')
  for(const [i,p] of r.panels.entries())for(const [j,k] of arms.entries()){
    const a=p.arms[k],o=a.profiles.observation
    check(p.label===tables[i]&&a.complete&&a.hands===n&&o.hands===n&&
      o.decisions+o.fallbacks===a.search.decisions&&o.signals.balance.solved>0&&
      Math.abs(a.bb100-r.outcome.byTable[i].all.net[k])<1e-7&&
      p.scores.length===c.blocks&&p.scores.every((b,h)=>b[k].length===c.rotations&&
        b[k].every(Number.isSafeInteger)&&sum(b[k])===sum(r.windows[h][i].map(z=>z[j])))&&
      a.chips===sum(p.scores.flatMap(b=>b[k]))&&(!smoke||r.outcome.stats[k].clean),'different temporal scores')
  }
  return r.outcome
}
async function simulate(path,smoke){
  const id=smoke?'river2':selected('river'),c=config(id,smoke)
  const spec=await league(path,c,()=>identity(id,smoke),()=>lane(id),
    (mode,seat,l)=>l.session(mode,seat),'recall')
  const verified=await verifyLedger(path,spec),raw=score(path,spec),r=compact(raw)
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const k of arms)p.arms[k].profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  const hashes=[],windows=[]
  for(const b of blocks(path,spec)){
    hashes.push(sha(b))
    windows.push(b.panels.map(({results},i)=>{
      r.panels[i].scores.push(Object.fromEntries(arms.map(k=>[k,results[k].map(g=>g.chips)])))
      return paired(results,c)
    }))
  }
  check(sha(hashes)===r.records,'unexpected replay digest')
  const report={...r,format:'wpk2-recall-comparison-1',inputs:spec.extension,
    verified,windows,outcome:evaluate(c,windows,r.panels)}
  verify(report,smoke)
  freeze(join(path,'result.json'),report)
  if(!smoke)freeze(file('duel'),report)
  console.log('PASS',verified,'hands',id)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [mode,out]=process.argv.slice(2)
  if(mode==='plan'){
    check(!existsSync(file('duel')),'existing result')
    freeze(file('duel-plan'),design())
    console.log('Frozen',hashFile(file('duel-plan')))
  }else if(mode==='verify'){
    const r=read(file('duel'));verify(r);console.log('PASS',r.replayed,'public memory ablation')
  }else if(['smoke','run'].includes(mode)&&out)await simulate(resolve(out),mode==='smoke')
  else throw Error('trial.mjs plan | run DIR | smoke DIR | verify')
}
