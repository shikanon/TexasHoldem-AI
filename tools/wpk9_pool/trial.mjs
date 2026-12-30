// Subsequent self-play research. A fresh screen nominates one representative
// per family. No result here modifies the original practice selection.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,read,check,sha,sum,hashFile,freeze,normalize} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score,bootstrapTail} from '../wpk9/metrics.mjs'
import {rate,critical,blockMean} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {analyze} from '../wpk9_v2/runouts.mjs'
import {verifyRunouts} from '../wpk9_v2/checks.mjs'
import {league} from '../wpk9_field/league.mjs'
import {evidence} from '../wpk9_balance/trial.mjs'
import {settings as base} from '../wpk9_fusion/pilot.mjs'
import {options,settings,players,selected} from './controller.mjs'

const rel='versions/wpk9-v2/',dir=join(root,rel,'pool')
const file=k=>join(dir,k+'.json')
const families=['fixed','memory','river']
const fast=(weights,binary='wpk2')=>({kind:'blueprint',binary:'build/'+binary,weights:rel+weights})
const arm=k=>({kind:'adaptive_hu',binary:'build/wpk2_retry_fusion',weights:rel+settings(k).model})
const pairs=xs=>xs.flatMap((id,i)=>xs.slice(0,i).map(base=>[id,base]))
const codes=Array.from({length:8},(_,j)=>['origin',...families.map((k,i)=>k+(1+((j>>i)&1)))])
const policy=keys=>Object.fromEntries(keys.map(k=>[k,arm(k)]))
function config(stage,ids,smoke=false){
  const screen=stage==='screen'
  check(screen||stage==='exam','invalid stage')
  const source=screen?base(smoke):read(join(root,rel,'config/room0.json'))
  const groups=screen?{
    Peers:['peer','student','seeker','apprentice','seeker','next','student','apprentice']
  }:{
    Generations:['seeker','student','apprentice','next','seeker','student','counter','apprentice'],
    Changing:['switch','station','switch','lag','switch','squeeze','switch','tag'],
    Transfer:['clone','wardenA','cfr_wide','apprentice','trap','equity_tight','clone','next']
  }
  return normalize({...source,phase:smoke||screen?'pilot':'holdout',hands:100,primary:screen?'R':'B',
    lineups:screen?source.lineups:['B','Fresh','Challenge','Generations','Changing','Transfer'],
    custom:{...source.custom,...groups},baseline:'origin',arms:policy(ids),
    guests:{...source.guests,student:fast('sparring/student.wpk'),seeker:fast('sparring/seeker.wpk'),
      apprentice:fast('pool/student2.wpk'),next:fast('pool/seeker2.wpk'),
      ...screen?{}:{counter:fast('sparring/both.wpk','wpk2e')}},
    seed:(screen?763034421:763034423)+(smoke?50:0),switch_at:50,bootstrap:screen||smoke?2000:25000,
    blocks:smoke?1:screen?20:48,require_blocks:48,rotations:smoke?1:9,jobs:smoke?1:2})
}
function contract(){
  const source=['tools/wpk9_pool/trial.mjs','tools/wpk9_pool/controller.mjs','tools/wpk9_retry/overlay.py',
    'tools/wpk9_v2/checks.mjs','tools/wpk9_v2/runouts.mjs','tools/wpk9/metrics.mjs',
    'tools/wepoker9_rating.mjs','tools/wpk9/ledger.mjs',rel+'pool/training.json',
    rel+'sparring/both.wpk',rel+'sparring/counter.json']
  const e=evidence({})
  return {format:'wpk9-pool-design-1',response:e.policy,source:{...e.source,
    ...Object.fromEntries(source.map(k=>[k,hashFile(join(root,k))]))},
    actors:Object.fromEntries(options.map(k=>[k,settings(k)])),
    screen:config('screen',options),exam:codes.map(ids=>config('exam',ids)),
    intervals:{family:'each unordered pair at the table level and over all tables',twoSided:.05},
    selection:{families,mean:.7,worst:.3,excessES5:-.15}}
}
const bins=['wpk2_retry_fusion','wpk2_memory','wpk2_balance','wpk2_runouts']
function identity(stage,binary=null){
  const spec=contract()
  check(sha(read(file('design')))===sha(spec),'population protocol changed')
  return {protocol:hashFile(file('design')),snapshots:hashFile(file('snapshots')),
    selection:stage==='exam'?hashFile(file('selected')):null,
    binary:binary??Object.fromEntries(bins.map(k=>[k,hashFile(join(root,'build',k))]))}
}

export function summarize(r){
  const c=r.config,screen=r.key==='screen',ids=Object.keys(c.arms)
  const results=r.panels,n=c.blocks
  const variants=pairs(ids)
  const per=100/(6*c.hands*c.rotations)
  const t=n>1?critical(n-1,.025):null
  const comparisons=variants.length*(results.length+1)
  const joint=n>1?critical(n-1,.025/comparisons):null
  const mean=xs=>sum(xs)/xs.length
  const average=series=>Array.from({length:n},(_,b)=>mean(series.map(row=>row[b])))
  const v=(p,k)=>p.scores.map(x=>sum(x[k])*per)
  const group=Object.fromEntries(ids.map(k=>{
    const obs=results.map(p=>p.arms[k])
    const clean=obs.every(a=>a.complete&&!a.search.limited&&!a.search.timeouts&&!a.search.fallbacks&&
      a.latencyMs.max<3000&&!(a.profiles.observation.signals.disabled??0)&&
      !(a.profiles.observation.signals.balance?.failed??0))
    const net=average(results.map(p=>v(p,k)))
    const gains=obs.map(a=>a.pairedBlocks)
    const gain=blockMean(average(gains),t)
    const weak=Math.min(...gains.map(mean))
    if(n>1)check(obs.every(a=>Number.isFinite(a.es5)),'missing tail losses')
    const downside=n===1?0:mean(results.map(p=>Math.max(0,p.arms[k].es5-p.arms.origin.es5)))
    const quality=.7*gain.mean+.3*weak-.15*downside
    return [k,{net:blockMean(net,t),gain,weak,downside,quality,clean,es5:n===1?null:mean(obs.map(a=>a.es5)),
      decisions:sum(obs.map(a=>a.search.decisions)),p95:Math.max(...obs.map(a=>a.latencyMs.p95)),
      peak:Math.max(...obs.map(a=>a.latencyMs.max))}]
  }))
  const deltas=variants.map(([id,base])=>{
    const values=results.map(p=>p.scores.map(z=>(sum(z[id])-sum(z[base]))*per))
    const entry=row=>({ordinary:blockMean(row,t),simultaneous:blockMean(row,joint)})
    return {id,base,all:entry(average(values)),tables:values.map(entry)}
  })
  const nominees=screen?Object.fromEntries(families.map(f=>{
    const order=ids.filter(k=>k.startsWith(f)).sort((a,b)=>Number(group[b].clean)-Number(group[a].clean)
      ||group[b].quality-group[a].quality)
    return [f,order[0]]
  })):null
  return {group,comparisons,deltas,nominees}
}
function nomination(r){
  return {format:'wpk9-pool-selected-1',ids:r.outcome.nominees,screen:hashFile(file('screen')),
    weights:hashFile(file('snapshots')),response:settings('origin').response,plan:hashFile(file('design')),
    source:hashFile(join(root,'tools/wpk9_pool/controller.mjs'))}
}
function participants(stage){
  if(stage==='screen')return [...options]
  const r=read(file('screen'))
  validate(r)
  check(sha(read(file('selected')))===sha(nomination(r)),'different screen result')
  return ['origin',...families.map(selected)]
}
function validate(r,smoke=false){
  const stage=r.key,ids=smoke?[...options]:participants(stage)
  const c=config(stage,ids,smoke),n=c.hands*c.rotations*c.blocks
  check(r.format==='wpk9-pool-result-1'&&sha(r.config)===sha(c)&&
    sha(identity(stage,r.inputs.binary))===sha(r.inputs)&&
    sha(Object.keys(r.inputs.binary))===sha(bins)&&Object.values(r.inputs.binary).every(k=>/^[a-f0-9]{64}$/.test(k))&&
    r.replayed===r.verified&&r.verified===n*ids.length*c.lineups.length&&
    r.receipt==='OK '+r.verified+' 手已复算结算 '+r.records&&r.panels.length===c.lineups.length&&
    r.comparisons===6*c.lineups.length*(ids.length-1)&&sha(summarize(r))===sha(r.outcome),'bad pool results')
  for(const [i,p] of r.panels.entries()){
    const rows=p.scores.map((scores,block)=>({scores,block}))
    check(p.room===0&&p.label===c.lineups[i]&&sha(Object.keys(p.arms))===sha(ids)&&
      rows.length===c.blocks,'missing roster')
    const stats=rate(rows,{...c,comparisons:r.comparisons}).ratings
    for(const k of ids){
      const a=p.arms[k],o=a.profiles.observation
      const chips=rows.flatMap(x=>x.scores[k]),unit=values=>sum(values)*100/(6*c.hands*c.rotations)
      const diff=p.scores.map(z=>unit(z[k])-unit(z.origin))
      const boot=k==='origin'?null:bootstrapTail(rows,k,'origin',c.bootstrap,.05/r.comparisons,c.seed)
      check(a.complete&&a.hands===n&&chips.length===c.blocks*c.rotations&&
        chips.every(Number.isSafeInteger)&&a.chips===sum(chips)&&Math.abs(a.bb100-a.chips*100/(6*n))<1e-7&&
        a.es5===stats[k].es5&&sha(a.tailChange)===sha(stats[k].paired_es5)&&sha(a.bootstrap)===sha(boot)&&
        sha(a.pairedBlocks)===sha(diff)&&sha(a.delta95)===sha(blockMean(diff,c.blocks>1?critical(c.blocks-1,.025):null))&&
        o.hands===n&&(!smoke||!a.search.fallbacks&&!a.search.limited),'invalid score '+p.label+'/'+k)
      if(settings(k).fixed)check(!o.adjusted,'conditioned control seat')
      else check((smoke||o.signals.count>0)&&o.signals.count<=o.decisions&&
        o.signals.tv<=o.signals.weight+1e-5,'wrong blend')
      if(settings(k).river){
        const z=o.signals.balance
        check(z.first+z.continued===z.solved&&z.solved<=a.search.decisions&&z.altered<=z.solved&&
          z.allowance+z.securityChange>=-1e-5,'unprotected local river')
      }
    }
  }
  return r.outcome
}
async function run(out,stage,smoke){
  const ids=smoke?[...options]:participants(stage)
  const c=config(stage,ids,smoke),info=identity(stage)
  const plan=await league(out,c,()=>identity(stage),()=>players(ids),(id,seat,h)=>h.session(id,seat),'pool-'+stage)
  check(sha(info)===sha(plan.extension),'unexpected training assets')
  const verified=await verifyLedger(out,plan),raw=score(out,plan),r=compact(raw)
  const ledger=[]
  for(const [i,p] of r.panels.entries()){
    p.scores=[]
    for(const [k,a] of Object.entries(p.arms))
      a.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  }
  for(const b of blocks(out,plan)){
    ledger.push(sha(b))
    for(const [i,p] of b.panels.entries()){
      for(let j=0;j<c.rotations;j++){
        const rows=ids.map(k=>p.results[k][j])
        check(rows.every(x=>x.rot===rows[0].rot&&x.cards===rows[0].cards),'different deals')
        if(stage==='screen'){
          for(const index of [1,2]){
            const prefix=k=>sha(p.results[k+index][j].ledger.slice(0,10).map(x=>[x.request,x.net]))
            check(prefix('fixed')===prefix('memory'),'early opponent response')
          }
        }
      }
      r.panels[i].scores.push(Object.fromEntries(ids.map(k=>[k,p.results[k].map(x=>x.chips)])))
    }
  }
  check(sha(ledger)===r.records&&verified===r.replayed,'different ledger')
  const receipt='OK '+verified+' 手已复算结算 '+r.records
  const data={...r,format:'wpk9-pool-result-1',key:stage,inputs:info,verified,receipt}
  data.outcome=summarize(data)
  validate(data,smoke)
  freeze(join(out,'result.json'),data)
  if(!smoke){
    if(stage==='exam'){
      const adjusted=analyze(out,join(out,'exam.runouts.json'),data)
      verifyRunouts(out,data)
      freeze(file('exam.runouts'),adjusted)
    }
    freeze(file(stage),data)
    if(stage==='screen')freeze(file('selected'),nomination(data))
  }
  console.log('PASS',stage,data.verified,data.outcome.nominees??ids)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,stage,out]=process.argv.slice(2)
  if(op==='plan')freeze(file('design'),contract())
  else if(op==='verify'){
    const data=read(file(stage))
    check(data.key===stage,'invalid report key')
    validate(data)
    if(stage==='exam')verifyRunouts(dir,data)
    else check(sha(read(file('selected')))===sha(nomination(data)),'different nominees')
    console.log('PASS population',stage,data.verified)
  }else if(out&&['run','smoke'].includes(op)){
    check(stage==='screen'||stage==='exam','invalid population trial')
    await run(resolve(out),stage,op==='smoke')
  }else throw Error('trial.mjs plan | smoke screen DIR | run screen|exam DIR | verify screen|exam')
}
