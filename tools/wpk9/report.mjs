import {join} from 'node:path'
import {existsSync,readFileSync} from 'node:fs'
import {check,read,sha,hashFile,freeze,publish,rooms,normalize} from './config.mjs'
import {meter} from '../wpk9_ark/bridge.mjs'
import {arkStats} from '../wpk9_ark/summary.mjs'
import {score,assess} from './metrics.mjs'
import {latest} from './cycle.mjs'
import {blocks} from './run.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {createBudget} from '../wpk9_agents/budget.mjs'

function verifyUsage(dir,r){
  const budget=createBudget(r.config.llm),pending=new Map(),log=join(dir,'calls.jsonl')
  let calls=0
  if(existsSync(log))for(const line of readFileSync(log,'utf8').trim().split('\n').filter(Boolean)){
    const e=JSON.parse(line)
    if('reserve' in e){
      const finish=budget.reserve(e.reserve)
      check(finish&&e.id===++calls,'bad reservation')
      pending.set(e.id,finish)
    }else{
      check(pending.has(e.id),'unknown settlement')
      pending.get(e.id)(e.actual)
      pending.delete(e.id)
    }
  }
  for(const finish of pending.values())finish(null)
  const reported=r.panels.flatMap(p=>Object.values(p.arms)).flatMap(a=>Object.values(a.profiles.adapters??{}))
    .reduce((n,a)=>n+(a.calls??0),0)
  check(reported<=calls&&sha(budget.stats())===sha(read(join(dir,'usage.json'))),'LLM journal mismatch')
  if(r.config.llm.keyEnv==='WPK9_ARK_SESSION'){
    const meta=read(join(dir,'ark.json')),usage=read(join(dir,'ark-usage.json'))
    const receipts=meter(dir,meta.limits).summary()
    check(meta.model===r.config.llm.model&&receipts.confirmed<=calls&&usage.plan===r.plan&&
      usage.model===meta.model&&usage.manifest===sha(meta)&&usage.simulation===meta.simulation&&
      usage.journal===hashFile(join(dir,'ark-calls.jsonl'))&&
      Object.entries(receipts).every(([k,v])=>v===usage[k]),'Ark usage mismatch')
    arkStats(dir)
  }
}

function changes(dir,report){
  const plan=read(join(dir,'plan.json'))
  const c=plan.config
  if(c.lineups.length<2||c.blocks<2||c.balance==='no_rebuy')return
  const t=critical(c.blocks-1,.025),scale=100/(6*c.hands*c.rotations)
  const pending=report.panels.map(p=>Object.keys(p.arms).map(id=>({id,x:[]})))
  for(const b of blocks(dir,plan)){
    const primary=b.panels.filter(p=>p.label===c.primary)
    for(const [i,p] of b.panels.entries()){
      const main=primary.find(a=>a.room===p.room)
      for(const {id,x} of pending[i]){
        x.push(scale*p.results[id].reduce((v,r,k)=>v+r.chips-main.results[id][k].chips,0))
      }
    }
  }
  for(const [i,p] of report.panels.entries())
    for(const {id,x} of pending[i])p.arms[id].tableShift=blockMean(x,t)
}

export function review(dir,multiple,save=true){
  const plan=read(join(dir,'plan.json'))
  normalize(plan.config)
  const file=join(dir,'results.json')
  const previous=existsSync(file)?read(file):null
  check(previous||save,'missing frozen score')
  const report=score(dir,plan,multiple??previous?.multiple??1)
  if(plan.config.llm)verifyUsage(dir,report)
  if(previous)check(sha(previous)===sha(report),'score or inputs changed')
  else freeze(file,report)
  return report
}
export function summary(r){
  return r.panels.flatMap(p=>Object.entries(p.arms).map(([id,s])=>({
    room:p.room,table:p.label,arm:id,hands:s.hands,
    bb100:+s.bb100.toFixed(2),delta:s.delta95?+s.delta95.mean.toFixed(2):null,
    win100:s.profit100===null?null:+(100*s.profit100).toFixed(1),fallback:s.search.fallbacks,
    maxMs:s.latencyMs.max
  })))
}
export function csv(r){
  const header=['房规编号','前注','收费方式','阵容','策略','完整场次','手数','独立块','净BB每百手','训练差BB每百手','差值下界95','差值上界95','盈利手比例','百手盈利率','百手中位数BB','最差5%百手损失BB','最大回撤BB','决策','回退','超时','延迟P95毫秒','最大毫秒']
  const lines=r.panels.flatMap(p=>Object.entries(p.arms).map(([id,a])=>[
    p.room,rooms[p.room].ante,rooms[p.room].mode,p.label,id,a.complete,a.hands,r.config.blocks,a.bb100,
    a.delta95?.mean,a.delta95?.lower,a.delta95?.upper,a.handWin,a.profit100,a.median100,a.es5,
    a.maxDrawdownBB,a.search.decisions,a.search.fallbacks,a.search.timeouts,a.latencyMs.p95,a.latencyMs.max]))
  return '\uFEFF'+[header,...lines].map(row=>row.join(',')).join('\r\n')+'\r\n'
}
const esc=d=>JSON.stringify(d).replaceAll('<','\\u003c')
export function dashboard(dirs,out,league=null) {
  const history=league?latest(league).history:[]
  if(!dirs){
    dirs=[...history].reverse().flatMap(g=>Object.values(g.rooms).map(x=>({
      title:'第 '+g.iteration+' 代　房规 '+x.room+'　'+(x.development.policy.weights?'细化翻前':x.development.policy.kind),
      dir:join(league,'generation-'+String(g.iteration).padStart(4,'0'),'room-'+x.room,'holdout')
    })))
    check(dirs.length,'no completed generation')
  }
  const data=dirs.map(({title,dir})=>{
    const r=review(dir,undefined,false)
    changes(dir,r)
    const checks=r.config.room_ids.flatMap(room=>Object.keys(r.config.arms)
      .filter(id=>id!==r.config.baseline).map(id=>assess(r,id,room)))
    const usage=r.config.llm?.keyEnv==='WPK9_ARK_SESSION'?{ark:true,...read(join(dir,'ark-usage.json'))}:
      existsSync(join(dir,'usage.json'))?read(join(dir,'usage.json')):null
    const {arms,guests,engine,llm,clone,...cfg}=r.config
    const config={...cfg,arms:Object.fromEntries(Object.entries(arms).map(([id,p])=>[id,p.kind]))}
    // Full public histories and fine-grained counters stay in the archive.
    for(const p of r.panels)for(const a of Object.values(p.arms)){
      const profile=a.profiles
      for(const rival of [profile.hero,...Object.values(profile.rivals)])
        for(const key of Object.keys(rival))if(!/^(vpip|pfr|three_bet|rfi)(_|$)/.test(key))delete rival[key]
      for(const [label,x] of Object.entries(profile.adapters??{})){
        profile.adapters[label]=Object.fromEntries(Object.entries(x).filter(([key])=>[
          'decisions','changed','adjusted','population','personal','calls','raw_invalid','timeouts',
          'fallbacks','repairs','decision_ms','drifts','prompt_tokens','completion_tokens'].includes(key)))
      }
    }
    return {title,...r,config,checks,usage,ark:usage?.ark?arkStats(dir):undefined}
  })
  check(data.length,'no results')
  const generations=history.flatMap(g=>Object.values(g.rooms).map(x=>({
    generation:g.iteration,room:x.room,deals:g.training.cfg.deals,
    delta:x.primary?.mean,decision:x.decision.result,hash:sha(x.champion).slice(0,10),
    policy:x.development.policy.weights?'细化翻前':x.development.policy.kind,
    missing:[...new Set(Object.entries(x.decision.checks).filter(([,v])=>v!==true)
      .map(([key,v])=>key.split('/')[0]+(v===false?'!':'')))]
  })))
  const template=readFileSync(join(import.meta.dirname,'arena.html'),'utf8')
  publish(out,template.replace('/*DATA*/null',()=>esc({data,generations})))
}
export function saveReport(dir,title,plan) {
  const r=review(dir)
  if(plan)check(sha(plan)===r.plan,'wrong plan')
  const path=join(dir,'results.csv')
  if(!existsSync(path))publish(path,csv(r))
  else check(readFileSync(path,'utf8')===csv(r),'changed CSV')
  const file=join(dir,'index.html')
  if(!existsSync(file))dashboard([{title,dir}],file)
  return r
}
