// Separate research comparison. The three frozen rounds and practice
// graduation rules have no dependency on this program or these scores.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {existsSync} from 'node:fs'
import {root,check,read,sha,sum,hashFile,freeze,normalize} from '../wpk9/config.mjs'
import {league} from '../wpk9_field/league.mjs'
import {score,bootstrapTail} from '../wpk9/metrics.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {rate,critical,blockMean} from '../wepoker9_rating.mjs'
import {compact,judges} from '../wpk9_v2/evidence.mjs'
import {analyze} from '../wpk9_v2/runouts.mjs'
import {verifyRunouts} from '../wpk9_v2/checks.mjs'
import {summarize} from '../wpk9_pool/trial.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {reader} from './reader.mjs'
import {lane,expected} from './controller.mjs'
import {verify as weights,file,dir} from './fit.mjs'

const rel='versions/wpk9-v2/'
const roles=['origin','memory1','full','selector']
const fields=['B','Changing','Challenge','Transfer','HalfPeers','Heavy','Generations']
const binaries=['retry_fusion','combined','memory','public','runouts'].map(k=>'build/wpk2_'+k)
const hashes=ks=>Object.fromEntries(ks.map(k=>[k,hashFile(join(root,k))]))
const config=smoke=>{
  const c=read(join(root,rel,'pool/design.json')).exam.find(r=>r.arms.memory1)
  const {origin,memory1}=c.arms
  return normalize({...c,phase:smoke?'pilot':'holdout',bootstrap:smoke?2000:25000,seed:smoke?182612003:182612113,
    blocks:smoke?1:48,jobs:smoke?1:3,rotations:smoke?1:9,lineups:fields,
    custom:{...c.custom,HalfPeers:['tag','next','trap','seeker','apprentice','lag','student','pressure'],
      Heavy:['apprentice','squeeze','next','student','seeker','student','guide_draw','apprentice']},
    arms:{origin,memory1,full:{...origin,binary:'build/wpk2_combined'},selector:origin}})
}
function plan(){
  weights()
  check(hashFile(file('weights'))===expected,'wrong observer')
  return {format:'wpk9-selector-plan-1',config:config(false),eligible:false,
    endpoint:'equal mean of seven paired net BB/100 gains, also each lineup separately',
    comparisons:48,interval:'two sided, family of six pairs x eight estimates',
    diagnostic:'swap the public receipt stream after 50 hands between Changing and Generations in both directions; no play or chip attribution',
    source:{...judges(),...hashes(['tools/wpk9_selector/trial.mjs','tools/wpk9_selector/controller.mjs',
      'tools/wpk9_selector/reader.mjs','tools/wpk9_fusion/controller.mjs','tools/wpk9_pool/controller.mjs',
      'tools/wpk9_combined/controller.mjs','tools/wpk9_pool/trial.mjs','tools/wpk9_field/league.mjs',
      'tools/wpk9/metrics.mjs','tools/wepoker9_rating.mjs','tools/wpk9_v2/checks.mjs',
      'tools/wpk9_v2/runouts.mjs',rel+'selector/weights.json',rel+'pool/design.json',
      rel+'pool/snapshots.json',rel+'pool/selected.json',rel+'combined/policy.json'])}}
}
function binding(smoke,binary=hashes(binaries)){
  check(sha(Object.keys(binary))===sha(binaries)&&Object.values(binary).every(s=>/^[0-9a-f]{64}$/.test(s)),
    'invalid executables')
  if(!smoke)check(sha(read(file('plan')))===sha(plan()),'style study changed')
  return {binary,plan:smoke?null:hashFile(file('plan'))}
}
export function routeTrace(seat,events,models){
  const state=reader(seat,models)
  return events.map((evt,i)=>{
    const prev=state.state
    state.observe({...evt,sequence:i+1})
    return [Number(prev.expert==='memory1'),Math.round(prev.short*10000),Math.round(prev.long*10000)]
  })
}
function session(trace,stats,first){
  const mask=trace.map(x=>x[0]),installed=mask.indexOf(1)+1
  check(mask.length===100&&stats.hands===100&&!stats.early&&stats.special===sum(mask)&&
    stats.first===installed&&stats.entered===Number(installed>0)&&
    stats.changes===mask.filter((v,i)=>v!==(i?mask[i-1]:0)).length&&
    (!first||mask[first-1]===1),'causality or hand count error')
  return [stats.special,installed,stats.changes,first]
}
async function replay(path,master,r){
  const models=weights().models
  for(const p of r.panels){p.scores=[];p.routes=[]}
  const swaps={towards:[],away:[]},ids=[]
  const w=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:2200,env:{}})
  try{
    for(const b of blocks(path,master)){
      ids.push(sha(b))
      const sources=[]
      for(const [i,p] of b.panels.entries()){
        const panel=r.panels[i],data=[]
        panel.scores.push(Object.fromEntries(roles.map(k=>[k,p.results[k].map(g=>g.chips)])))
        for(const [j,g] of p.results.selector.entries()){
          const seat=(g.rot+2)%9,u=p.results.origin[j]
          check(roles.every(k=>p.results[k][j].rot===g.rot&&p.results[k][j].cards===g.cards),'wrong pairing')
          const events=[]
          for(const {request:{button,actions,stack}} of g.ledger)
            events.push(await w.request({op:'complete',button,actions,stack}))
          const steps=routeTrace(seat,events,models)
          if(!b.index&&!j)panel.example=steps
          const first=g.ledger.findIndex((v,n)=>JSON.stringify(v.request.actions)!==JSON.stringify(u.ledger[n].request.actions))+1
          if(!first)check(g.chips===u.chips,'unexplained settlement difference')
          data.push(session(steps,g.stats.adapters[seat].signals.selector,first))
          if(['Changing','Generations'].includes(p.label)){
            const bank=sources[j]??={seat}
            check(bank.seat===seat,'unmatched seat')
            bank[p.label]=events
          }
        }
        panel.routes.push(data)
      }
      for(const {seat,Changing:a,Generations:b} of sources){
        for(const [k,x,y] of [['towards',a,b],['away',b,a]]){
          const trace=routeTrace(seat,[...x.slice(0,50),...y.slice(50)],models)
          const mask=trace.map(s=>s[0])
          swaps[k].push(mask.join(''))
        }
      }
      console.log(new Date().toISOString(),'selector-replay',b.index+1+'/'+r.config.blocks)
    }
  }finally{w.close()}
  check(sha(ids)===r.records,'unexpected ledger')
  r.swaps=swaps
}
export function totals(r){
  const rows=r.panels.map(p=>{
    const sessions=p.routes.flat(),s=p.arms.selector.profiles.observation.signals.selector
    const total=j=>sum(sessions.map(v=>v[j]))
    return {sessions:sessions.length,activated:sessions.filter(x=>x[1]>0).length,
      first:total(1),special:total(0),changes:total(2),diverged:sessions.filter(x=>x[3]>0).length,
      decisions:s.decisions}
  })
  const swaps=Object.fromEntries(['towards','away'].map((k,i)=>{
    const v=r.swaps[k],count=t=>v.filter(x=>+x[t]===1-i).length
    const start=v.filter(x=>+x[49]===i)
    const latency=start.map(x=>x.slice(50).indexOf(String(1-i))+1).filter(x=>x>0).sort((a,b)=>a-b)
    return [k,{n:v.length,initial:start.length,correct:v[0].split('').map((_,j)=>count(j)),
      reached:latency.length,median:latency.length?latency[(latency.length-1)>>1]:null}]
  }))
  return {...summarize(r),rows,swaps}
}
export function verify(r,smoke=false){
  const c=config(smoke),n=c.blocks*c.hands*c.rotations
  check(r.format==='wpk9-style-match-1'&&r.key==='match'&&sha(c)===sha(r.config)&&
    sha(binding(smoke,r.inputs.binary))===sha(r.inputs)&&r.verified===n*fields.length*roles.length&&
    r.verified===r.replayed&&r.receipt==='OK '+r.verified+' 手已复算结算 '+r.records&&
    sha(r.panels.map(p=>p.label))===sha(fields)&&r.comparisons===6*fields.length*(roles.length-1)&&
    r.outcome.comparisons===48&&sha(r.outcome)===sha(totals(r)),'invalid matched evidence')
  for(const [i,p] of r.panels.entries()){
    const t=r.outcome.rows[i],s=p.arms.selector.profiles.observation.signals.selector
    check(p.room===0&&p.scores.length===c.blocks&&p.routes.length===c.blocks&&t.sessions===n/100&&
      t.activated===s.entered&&t.first===s.first&&t.special===s.special&&t.changes===s.changes&&!s.early&&
      p.example.length===100&&p.example.every(([x,a,b],j)=>(x===0||(x===1&&j>=11))&&
        [a,b].every(y=>Number.isInteger(y)&&y>=0&&y<=10000))&&
      p.routes.every(block=>block.length===c.rotations&&block.every(([used,first,changes,diff])=>
        [used,first,changes,diff].every(x=>Number.isInteger(x)&&x>=0&&x<=100)&&
        ((!used&&!first&&!diff&&!changes)||(first>=12&&used>=1&&used<=101-first&&changes&&(!diff||diff>=first))))),
      'invalid activation history')
    const rows=p.scores.map((scores,block)=>({scores,block}))
    const stats=rate(rows,{...c,comparisons:r.comparisons}).ratings
    for(const k of roles){
      const a=p.arms[k],o=a.profiles.observation
      const chips=rows.flatMap(x=>x.scores[k]),unit=values=>sum(values)*100/(6*c.hands*c.rotations)
      const diff=p.scores.map(z=>unit(z[k])-unit(z.origin))
      const boot=k==='origin'?null:bootstrapTail(rows,k,'origin',c.bootstrap,.05/r.comparisons,c.seed)
      check(a.complete&&a.hands===n&&chips.length===n/100&&chips.every(Number.isSafeInteger)&&
        a.chips===sum(chips)&&Math.abs(a.bb100-100*a.chips/(6*n))<1e-7&&
        a.es5===stats[k].es5&&sha(a.tailChange)===sha(stats[k].paired_es5)&&sha(a.bootstrap)===sha(boot)&&
        sha(a.pairedBlocks)===sha(diff)&&sha(a.delta95)===sha(blockMean(diff,c.blocks>1?critical(c.blocks-1,.025):null))&&
        o.hands===n&&(!smoke||!a.search.fallbacks&&!a.search.limited&&!a.search.timeouts),'unmatched arm '+k)
    }
  }
  for(const k of ['towards','away'])check(r.swaps[k].length===n/100&&
    r.swaps[k].every(x=>/^0{11}[01]{89}$/.test(x)),'missing shift diagnostic')
  return r.outcome
}
async function run(path,smoke){
  const c=config(smoke),inputs=binding(smoke)
  const master=await league(path,c,()=>binding(smoke),lane,(id,seat,h)=>h.session(id,seat),'selector')
  check(sha(inputs)===sha(master.extension),'changed policy')
  const verified=await verifyLedger(path,master),raw=score(path,master),r=compact(raw)
  for(const [i,p] of r.panels.entries())for(const k of roles)
    p.arms[k].profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  await replay(path,master,r)
  Object.assign(r,{format:'wpk9-style-match-1',key:'match',inputs,verified,
    receipt:'OK '+verified+' 手已复算结算 '+r.records})
  r.outcome=totals(r)
  verify(r,smoke)
  freeze(join(path,'result.json'),r)
  if(!smoke){
    const adjusted=join(path,'match.runouts.json')
    if(!existsSync(adjusted))analyze(path,adjusted,r)
    verifyRunouts(path,r)
    freeze(file('match.runouts'),read(adjusted))
    freeze(file('match'),r)
  }
  console.log('PASS',verified,'matched hands')
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path]=process.argv.slice(2)
  if(op==='plan'){
    check(!existsSync(file('match')),'results already exist')
    freeze(file('plan'),plan())
    console.log('Frozen',hashFile(file('plan')))
  }else if(['smoke','run'].includes(op)&&path)await run(resolve(path),op==='smoke')
  else if(op==='verify'){
    const r=read(file('match'))
    verify(r)
    verifyRunouts(dir,r)
    check(read(file('match.runouts')).source===r.inputs.binary['build/wpk2_runouts'],'changed runout worker')
    console.log('PASS',r.verified,'matched hands')
  }else throw Error('trial.mjs plan | verify | smoke DIR | run DIR')
}
