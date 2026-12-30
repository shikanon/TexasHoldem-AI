// Economic value of a reset is measured on fresh paired deals after
// completing both independent action-prediction experiments.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {root,read,sha,sum,hashFile,check,freeze,normalize} from '../wpk9/config.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {league} from '../wpk9_field/league.mjs'
import {team} from './agent.mjs'
import {verify as transfer} from './confirm.mjs'

const folder='versions/wpk9-v2',dir=join(root,folder,'drift')
const model=folder+'/models/t7pd.wpk'
const policy=()=>({kind:'adaptive_hu',binary:'build/wpk2_combined',weights:model})
const fast=k=>({kind:'blueprint',binary:'build/wpk2',weights:folder+'/sparring/'+k+'.wpk'})
function settings(smoke){
  return normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',room_ids:[0],
    seed:smoke?1763129125:1763129231,primary:'R',baseline:'field',switch_at:80,
    hands:180,blocks:smoke?1:36,rotations:smoke?1:9,jobs:smoke?1:2,
    lineups:['R','Network','One','Four','Rush'],
    arms:{field:policy(),guard:policy()},
    guests:{plain:fast('base'),student:fast('student'),seeker:fast('seeker')},
    custom:{
      Network:['student','seeker','plain','student','seeker','plain','student','plain'],
      One:['switch','station','squeeze','guide_draw','trap','fit','lag','pressure'],
      Four:['switch','lag','switch','tag','switch','guide','switch','station'],
      Rush:Array(8).fill('switch')}})
}
const hashes=xs=>Object.fromEntries(xs.map(k=>[k,hashFile(join(root,k))]))
function inputs(machine=true){
  return {source:hashes(['tools/wpk9_drift/agent.mjs','tools/wpk9_drift/trial.mjs','tools/wpk9_drift/update.cpp',
    'tools/wpk9_field/league.mjs','tools/wpk9_combined/controller.mjs','tools/wpk9_session/controller.mjs',
    'include/wpk9_drift/filter.hpp','include/wpk9_drift/guard.hpp',folder+'/drift/transfer.json',
    folder+'/history/history.wph',model]),
    binaries:machine?hashes(['build/wpk2_history_update','build/wpk2_combined']):null}
}
const end=[41,80,100,130,180]
function compare(x,y,seat){
  check(x.rot===y.rot&&x.cards===y.cards&&x.ledger.length===180&&y.ledger.length===180,'bad pairing')
  let d=Array(end.length).fill(0)
  for(let i=0;i<180;i++){
    const left=x.ledger[i],right=y.ledger[i]
    if(i<41)check(sha(left.request)===sha(right.request)&&sha(left.net)===sha(right.net),
      'policy changed before evidence was eligible')
    d[end.findIndex(n=>i<n)]+=right.net[seat]-left.net[seat]
  }
  return d
}
function summarize(panels,c){
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  const sets={steady:[0,1],switches:[2,3,4],all:[0,1,2,3,4],
    ...Object.fromEntries(c.lineups.map((k,i)=>[k,[i]]))}
  return Object.fromEntries(Object.entries(sets).map(([key,group])=>{
    const scores=Array.from({length:c.blocks},(_,b)=>group.flatMap(i=>panels[i].scores[b].windows))
    const contrast=(j,k)=>{
      const first=1+(end[j-1]||0),last=end[k],n=(last-first+1)*group.length*c.rotations
      return {first,last,hands:n*c.blocks,delta:blockMean(scores.map(block=>
        sum(block.map(row=>sum(row.slice(j,k+1))))*100/(6*n)),t)}
    }
    return [key,{all:contrast(0,4),after:contrast(2,4),parts:end.map((_,j)=>contrast(j,j))}]
  }))
}
function verify(r,smoke=false){
  const c=settings(smoke),n=c.hands*c.blocks*c.rotations
  check(r.format==='drift-trial-1'&&sha(c)===sha(r.config)&&sha(inputs(false).source)===sha(r.inputs.source)&&
    r.replayed===r.verified&&r.verified===n*10&&r.panels.length===5&&
    sha(summarize(r.panels,c))===sha(r.time),'changed drift evidence')
  for(const [i,p] of r.panels.entries()){
    check(c.lineups[i]===p.label&&c.blocks===p.scores.length&&p.scores.every(w=>w.windows.length===c.rotations&&
      w.windows.every((z,k)=>z[0]===0&&z.length===end.length&&z.every(Number.isSafeInteger)&&
        sum(z)===w.guard[k]-w.field[k])),'time-window mismatch')
    const t=c.blocks>1?critical(c.blocks-1,.025):null
    for(const [id,x] of Object.entries(p.arms)){
      const total=p.scores.flatMap(w=>w[id])
      const rate=xs=>sum(xs)*100/(6*c.hands*c.rotations)
      const gain=p.scores.map(w=>rate(w[id])-rate(w.field))
      check(x.complete&&x.hands===n&&total.length===n/c.hands&&total.every(Number.isSafeInteger)&&
        sum(total)===x.chips&&Math.abs(x.bb100-x.chips*100/(6*n))<1e-7&&
        sha(gain)===sha(x.pairedBlocks)&&sha(x.delta95)===sha(blockMean(gain,t))&&
        x.profiles.observation.hands===n&&x.profiles.observation.fallbacks===x.search.fallbacks,
        'different paired score')
      if(smoke)check(!x.search.fallbacks&&!x.search.limited,'smoke execution failure')
    }
  }
  check(r.panels.at(-1).arms.guard.profiles.observation.signals.resets>0,'no history reset')
  console.log('PASS paired public resets',r.verified,'steady',r.time.steady.all.delta,'switches',r.time.switches.after.delta)
}
async function play(dir0,smoke){
  const out=resolve(dir0),c=settings(smoke)
  if(!smoke)check(sha(c)===sha(read(join(dir,'plan.json'))),'different pilot settings')
  const plan=await league(out,c,inputs,team,(id,seat,l)=>l.session(id,seat),'change')
  const verified=await verifyLedger(out,plan),raw=score(out,plan),r=compact(raw),digests=[]
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const [k,x] of Object.entries(p.arms))
      x.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  for(const b of blocks(out,plan)){
    digests.push(sha(b))
    for(const [i,p] of b.panels.entries()){
      const {field,guard}=p.results
      r.panels[i].scores.push({field:field.map(x=>x.chips),guard:guard.map(x=>x.chips),
        windows:field.map((r,k)=>compare(r,guard[k],(r.rot+2)%9))})
    }
  }
  check(sha(digests)===r.records,'incorrect ledger')
  const report={...r,format:'drift-trial-1',inputs:plan.extension,verified,time:summarize(r.panels,c)}
  verify(report,smoke)
  freeze(join(out,'result.json'),report)
  if(!smoke&&!existsSync(join(dir,'trial.json')))freeze(join(dir,'trial.json'),report)
}
const [op,path]=process.argv.slice(2)
check(transfer().trial,'not eligible for an economic experiment')
if(op==='plan')freeze(join(dir,'plan.json'),settings(false))
else if(op==='verify')verify(read(join(dir,'trial.json')))
else if(path&&['run','smoke'].includes(op))await play(path,op==='smoke')
else throw Error('trial.mjs plan | smoke NEW_DIR | run DIR | verify')
