// Same public learner, same self-play generation, same action seeds.
// A first discrepancy should be a two-player river solve. The later
// differences include the effects of carrying chips and public history.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {existsSync} from 'node:fs'
import {root,sha,read,check,normalize,hashFile,freeze,sum} from '../wpk9/config.mjs'
import {league} from '../wpk9_field/league.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judges} from '../wpk9_v2/evidence.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {engines as legacy,selected} from '../wpk9_pool/controller.mjs'
import {balancedSeat} from '../wpk9_balance/controller.mjs'
import {reader} from '../wpk9_recall/controller.mjs'
import {engines} from './controller.mjs'
import {verify as validStudy} from './study.mjs'
const rel='versions/wpk9-v2/',dir=join(root,rel,'envelope')
const file=k=>join(dir,k+'.json')
const choices=['river1','river2']
const roles=['calibrated','envelope']
const fields=['B','Challenge','Changing','Transfer','Uneven','DeepPlay']
const hashes=ks=>Object.fromEntries(ks.map(k=>[k,hashFile(join(root,k))]))
const binaries=['public','memory','recall','balance','retry_fusion','envelope'].map(k=>'build/wpk2_'+k)
function config(id,smoke){
  const c=read(join(dir,'../pool/design.json')).exam.find(r=>r.arms[id])
  const arm=c.arms[id]
  const custom={...c.custom,
    Uneven:['odd','station','next','seeker','trap','tag','lag','squeeze'],
    DeepPlay:['next','trap','seeker','apprentice','pressure','lag','squeeze','student']}
  return normalize({...c,phase:'pilot',lineups:fields,seed:smoke?141617102:141617231,custom,
    arms:{calibrated:arm,envelope:arm},baseline:'calibrated',bootstrap:2000,blocks:smoke?1:80,
    rotations:smoke?1:9,jobs:smoke?1:2,
    depths:{Uneven:[100,25,50,150,80,200,35,120,240],DeepPlay:Array(9).fill(200)}})
}
function plan(){
  validStudy(read(file('development')),'development')
  return {format:'wpk9-range-long-1',choices:choices.map(id=>config(id,false)),selection:'selected river',
    comparisons:7,primary:'net BB/100 aligned within each block, equal weight for six lineups',
    secondary:'first changed hand vs later path, unadjusted descriptive decomposition',
    eligibility:false,inputs:{...judges(),...hashes(['tools/wpk9_envelope/trial.mjs',
      'tools/wpk9_field/league.mjs','tools/wpk9_balance/controller.mjs','tools/wpk9_recall/controller.mjs',
      'tools/wpk9_pool/controller.mjs',rel+'envelope/plan.json',rel+'envelope/development.json',
      rel+'pool/design.json',rel+'recall/retest.json','tools/wpk9/metrics.mjs','tools/wepoker9_rating.mjs'])}}
}
function identity(id,smoke,binary=hashes(binaries)){
  check(choices.includes(id)&&sha(Object.keys(binary))===sha(binaries)&&
    Object.values(binary).every(s=>/^[a-f0-9]{64}$/.test(s)),'missing solver binaries')
  if(smoke)return {id,smoke,binary}
  check(selected('river')===id&&sha(plan())===sha(read(file('match-plan'))),'not the agreed river policy')
  return {id,binary,design:hashFile(file('match-plan')),selection:hashFile(join(dir,'../pool/selected.json'))}
}
function lane(id){
  const base=legacy(id),guard=engines(id),a=reader(),b=reader()
  let agent=null
  return {primary:{decide:(q,l)=>agent.decide(q,l)},session(mode,seat){
    check(!agent&&roles.includes(mode),'unavailable observer')
    const use=mode==='envelope',core=use?guard:base
    const p=balancedSeat(seat,core,use?b:a,'balance',core.cfg.response)
    const metrics={roots:0,protected:0,extra:0,before:0,after:0,budget:0}
    agent={async decide(q,l){
      const r=await p.decide(q,l)
      const t=r.balance
      if(t&&!t.priorActions){
        metrics.roots++
        if(use){
          const e=t.envelope
          check(e&&!e.proof&&e.after.bound<=t.budget+1.e-6,'unverified defense')
          metrics.extra+=e.extra
          metrics.protected+=Number(e.extra>0)
          metrics.before+=e.before.bound
          metrics.after+=e.after.bound
          metrics.budget+=t.budget
        }
      }
      return r
    }}
    let n=1
    return {observe(event){p.observe(event);++n},
      stats(){const r=p.stats();return {...r,signals:{...r.signals,stress:{...metrics}}}},
      async decide({q,base,sequence}){
        check(q.seat===seat&&base.actor===seat&&sequence===n,'wrong actor')
        return {action:base.action}
      },close(){agent=null;p.close()}}
  },close(){base.close();guard.close();a.close();b.close()}}
}

export function difference(a,b){
  check(a.rot===b.rot&&a.cards===b.cards&&a.ledger.length===b.ledger.length,'unpaired cards')
  const seat=(2+a.rot)%9
  const delta=b.chips-a.chips
  for(const [i,u] of a.ledger.entries()){
    const v=b.ledger[i],x=u.request.actions,y=v.request.actions
    const step=x.findIndex(([s,m],j)=>y[j]?.[0]!==s||y[j]?.[1]!==m)
    if(step===-1){
      check(x.length===y.length&&sha(u.net)===sha(v.net),'unmatched settlement')
      continue
    }
    const j=x.slice(0,step).filter(([s])=>s===seat).length
    const match=t=>t?.live===2&&t.street==='river'&&t.method==='wpk2_resolve'&&!t.limited&&!t.fallback
    const expected=x[step][0]===seat&&y[step]?.[0]===seat&&match(u.turns[j])&&match(v.turns[j])
    const first=v.net[seat]-u.net[seat]
    return [a.chips,b.chips,i+1,first,delta-first,Number(!expected)]
  }
  check(delta===0,'different accounting')
  return [a.chips,b.chips,0,0,0,0]
}
export function stats(r){
  const {config:c,panels}=r
  const scores=ps=>{
    const xs=ps.flatMap(p=>p.paths.flat())
    const k=100/(6*c.hands*c.rotations*ps.length)
    const perBlock=Array.from({length:c.blocks},(_,i)=>ps.flatMap(p=>p.paths[i]))
    const gain=perBlock.map(b=>k*sum(b.map(v=>v[1]-v[0])))
    const interval=q=>blockMean(gain,c.blocks>1?critical(c.blocks-1,q):null)
    return {sessions:xs.length,differences:xs.filter(u=>u[2]>0).length,unexpected:sum(xs.map(u=>u[5])),
      first:k*sum(xs.map(v=>v[3]))/c.blocks,later:k*sum(xs.map(v=>v[4]))/c.blocks,
      baseline:k*sum(xs.map(v=>v[0]))/c.blocks,net:k*sum(xs.map(v=>v[1]))/c.blocks,
      interval:interval(.025),simultaneous:interval(.025/7)}
  }
  const usage=Object.fromEntries(roles.map(k=>{
    const arms=panels.map(p=>p.arms[k]),s=arms.map(a=>a.profiles.observation.signals)
    const total=f=>sum(arms.map(f))
    const count=f=>sum(s.map(f))
    const max=f=>Math.max(...arms.map(f))
    return [k,{decisions:total(a=>a.search.decisions),max:max(a=>a.latencyMs.max),p95:max(a=>a.latencyMs.p95),
      p99:max(a=>a.latencyMs.p99),fallback:total(a=>a.search.fallbacks),limited:total(a=>a.search.limited),
      timeout:total(a=>a.search.timeouts),disabled:count(t=>t.disabled),failed:count(t=>t.balance.failed),
      roots:count(t=>t.stress.roots),adjusted:count(t=>t.stress.protected),solved:count(t=>t.balance.solved)}]
  }))
  return {all:scores(panels),byTable:panels.map(p=>scores([p])),usage}
}
export function verify(r,smoke=false){
  const id=r.inputs.id,c=config(id,smoke),n=c.blocks*c.hands*c.rotations
  check(r.format==='wpk9-range-match-1'&&sha(r.inputs)===sha(identity(id,smoke,r.inputs.binary))&&
    sha(c)===sha(r.config)&&r.replayed===r.verified&&r.verified===n*2*fields.length&&
    sha(r.panels.map(p=>p.label))===sha(fields)&&sha(r.outcome)===sha(stats(r)),'invalid actual match')
  for(const [j,p] of r.panels.entries()){
    check(p.paths.length===c.blocks&&p.paths.every(b=>b.length===c.rotations&&b.every(
      ([a,d,i,first,later,z])=>[a,d,i,first,later,z].every(Number.isSafeInteger)&&i>=0&&i<=c.hands&&
        d-a===first+later&&(i||(!z&&!first&&!later))&&(z===0||z===1))),'invalid paired session')
    for(const [i,k] of roles.entries()){
      const a=p.arms[k],s=a.profiles.observation.signals
      check(a.hands===n&&a.complete&&a.chips===sum(p.paths.flat().map(v=>v[i]))&&
        s.balance.first===s.stress.roots&&s.stress.protected<=s.stress.roots&&
        s.stress.extra===9*s.stress.protected&&s.stress.after<=s.stress.budget+1e-3&&
        (i===1||!s.stress.protected),'unmatched observations')
    }
    const u=r.outcome.byTable[j]
    check(Math.abs(u.net-p.arms.envelope.bb100)<1e-7&&Math.abs(u.first+u.later-u.interval.mean)<1e-7,
      'unmatched gain')
  }
  if(smoke)check(!r.outcome.all.unexpected&&Object.values(r.outcome.usage).every(s=>
    !s.fallback&&!s.timeout&&!s.failed&&!s.disabled&&!s.limited&&s.max<3000),'incomplete smoke test')
  return r.outcome
}
async function run(path,smoke){
  const id=smoke?'river2':selected('river'),c=config(id,smoke)
  const s=await league(path,c,()=>identity(id,smoke),()=>lane(id),(m,seat,rt)=>rt.session(m,seat),'range')
  const verified=await verifyLedger(path,s),raw=score(path,s),r=compact(raw)
  for(const [i,p] of r.panels.entries()){
    for(const role of roles)p.arms[role].profiles.observation=raw.panels[i].arms[role].profiles.adapters['hero/combined']
    p.paths=[]
  }
  const hashes=[]
  for(const b of blocks(path,s)){
    hashes.push(sha(b))
    b.panels.forEach(({results},i)=>{
      r.panels[i].paths.push(results.calibrated.map((g,j)=>difference(g,results.envelope[j])))
    })
  }
  check(sha(hashes)===r.records,'changed hand receipts')
  const receipt={...r,format:'wpk9-range-match-1',verified,inputs:s.extension,outcome:stats(r)}
  verify(receipt,smoke)
  freeze(join(path,'result.json'),receipt)
  if(!smoke)freeze(file('match'),receipt)
  console.log('PASS',verified,'hands',receipt.outcome.usage.envelope)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path]=process.argv.slice(2)
  if(op==='plan'){
    check(!existsSync(file('match')),'match already recorded')
    freeze(file('match-plan'),plan())
    console.log('Frozen',hashFile(file('match-plan')))
  }else if(['smoke','run'].includes(op)&&path)await run(resolve(path),op==='smoke')
  else if(op==='verify'){
    const r=read(file('match'));verify(r);console.log('PASS',r.verified,'matched hands')
  }else throw Error('trial.mjs plan | verify | smoke DIR | run DIR')
}
