// Development only. Repeat the first eight *old* V6 deal streams without
// changing their address. No outcome is used by the model selection rule.
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {existsSync} from 'node:fs'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,sha,hashFile,read,check,freeze,name,sum} from '../wpk9/config.mjs'
import {rule,others} from '../wpk9/opponents.mjs'
import {lock,blockPath,loadBlock,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {runtime,play} from '../wpk9/play.mjs'
import {flopCount,summarize} from '../wpk9_context/stats.mjs'
import {route,schedules,select,prepare,auditRoutes} from '../wpk9_focus/trial.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const base=join(root,'.local/wpk2/FocusExam1')
const target=join(root,'reports/wpk9-selective-ablation.json')
const prior='reports/wpk9-focus-match.json',source=read(join(root,prior))
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const modes=['screen','roles'],controls=['active','v5','v6'],arms=controls.concat(modes)
const labels=Object.keys(schedules),N=8,jobs=6
const windows=['before','early','mid','late','multi','pre','post']
const countKeys=['decisions','attempted','priced','accepted','moved','errors']
const keys=[...countKeys,'signal','quality','mix','edge']
const counters=()=>by(keys,()=>0)
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
function observe(t,g){
  check(g&&unit(g.signal)&&unit(g.quality)&&unit(g.mix)&&Number.isFinite(g.edge)&&
    ['moved','attempted','priced','accepted','error'].every(k=>typeof g[k]==='boolean'),'bad trace')
  for(const k of keys)t[k]+=k==='decisions'?1:Number(g[k==='errors'?'error':k])
}
function session(rt,c,b,id,label,developmentSeat){
  const rot=b%9,seat=(2+rot)%9,agent=developmentSeat(seat,id),flopLive=[]
  const routed=Array.from({length:8},()=>({before:0,old:0,new:0,rest:0,repeat:0,after:0}))
  const stages=by(windows,counters),trace={pre:0,post:0,...counters()}
  let next=1
  const primary={async decide(q,legal){
    const r=await agent.decide(q,legal),f=r.fusion
    check(q.seat===seat&&!r.fallback&&f?.observed===next-1,'policy error: '+r.fallback)
    const street=q.board?'post':'pre',phase=next<=200?'before':next<=250?'early':next<=350?'mid':'late'
    trace[street]++
    for(const row of [trace,stages[street],stages[phase]])observe(row,f.selective7)
    if(q.board&&q.actions.filter(x=>x[1]==='f').length<=6)observe(stages.multi,f.selective7)
    return r
  }}
  const observer={
    async decide({q,base,sequence}){
      check(sequence===next&&q.seat===seat&&base.actor===seat,'unsynchronized action')
      return {action:base.action}
    },
    observe(receipt){
      check(receipt.sequence===next,'unsynchronized hand')
      agent.observe(receipt)
      flopLive.push(flopCount(receipt,seat))
      next++
    },
    stats(){return {seat,hands:next-1,decisions:trace.decisions,fallbacks:0,trace,routed,stages,flopLive}},
    close(){agent.close()}
  }
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      const index=others.indexOf((q.seat+9-rot)%9),i=(index+b)%8,role=schedules[label][i]
      check(index>=0&&kind==='equity_tight','unexpected opponent')
      if(typeof role==='string')return rule(select(role,q,view),q,view,u,evaluate)
      const side=route(label,c.seed,b,i,next)
      routed[i][side]++
      return rule(select(side==='new'||side==='repeat'?role.to:role.from,q,view),q,view,u,evaluate)
    }}
}
function planForDev(){
  const plan=structuredClone(source.plan),c=plan.config
  c.blocks=N
  c.jobs=jobs
  for(const id of modes)c.arms[id]={...c.arms.active}
  plan.extension={stage:'development-ablation',parent:source.evidenceHash,
    cached:source.result.digests.slice(0,N),code:by([prior,'tools/wpk9_selective/layers.mjs',
      'tools/wpk9_selective/ablation.mjs'],k=>hashFile(join(root,k))),
    purpose:'Reuse V6 blocks 0..7 for development. The phase field preserves the old deck address. No promotion or independent evidence.',
    order:['v5','screen','roles','v6'],
    rule:'Of screen and roles require Stable moved <= V5 / 2 and post moved > V6. Maximize post moved; ties prefer screen. Post = changing panels 201..500.'}
  return plan
}
function cached(b){
  const block=loadBlock(base,source.plan,b)
  check(sha(block)===source.result.digests[b],'different V6 evidence')
  auditRoutes(block,source.plan)
  return block
}
const slot=(dir,b,label,id)=>join(dir,'session-'+b+'-'+label+'-'+id+'.json')
async function lane({dir,plan,index}){
  const {developmentSeat}=await import('./layers.mjs')
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    const todo=Array.from({length:N},(_,b)=>labels.flatMap((label,k)=>
      modes.map((_,j)=>({b,label,id:modes[(b+k+j)%2]})))).flat()
    for(let t=index;t<todo.length;t+=jobs){
      const {b,label,id}=todo[t],file=slot(dir,b,label,id)
      if(existsSync(file))continue
      const local=session(rt,c,b,id,label,developmentSeat)
      const row=await play(local,c,trainer,b,0,label,b%9,id)
      freeze(file,{plan:sha(plan),hash:sha(row),row})
      console.error(new Date().toISOString(),b,label,id)
    }
  }finally{rt.close()}
}
function assemble(dir,plan,b){
  const block=cached(b)
  block.plan=sha(plan)
  for(const p of block.panels)for(const id of modes){
    const {plan:stamp,hash,row}=read(slot(dir,b,p.label,id))
    check(stamp===block.plan&&sha(row)===hash,'inconsistent saved session')
    p.results[id]=[row]
  }
  validateBlock(plan,b,block)
  auditRoutes(block,plan)
  freeze(blockPath(dir,b),{hash:sha(block),data:block})
}

const order=['v5','screen','roles','v6']
const scopes=['all','multi','post','postMulti','stable']
function comparison(s){
  return by(scopes,k=>by(order.slice(1),id=>{
    const from=order[order.indexOf(id)-1],d=s[k].delta
    const diffs=d[id].diffs.map((v,i)=>v-d[from].diffs[i])
    return {from,diffs,...blockMean(diffs,critical(N-1,.025))}
  }))
}
function board(stages){
  return by(order,id=>({stable:stages[id].Stable.pre.moved+stages[id].Stable.post.moved,
    post:sum(labels.slice(0,3).flatMap(l=>['early','mid','late'].map(k=>stages[id][l][k].moved)))}))
}
function pick(x){
  return modes.filter(id=>x[id].stable*2<=x.v5.stable&&x[id].post>x.v6.post)
    .sort((a,b)=>x[b].post-x[a].post)[0]??null
}
function aggregate(dir,plan,verified){
  const stages=by(order,()=>by(labels,()=>by(windows,counters)))
  const result=summarize(dir,plan,verified,(block,p)=>{
    auditRoutes(block,p)
    const old=cached(block.index)
    for(const [j,panel] of block.panels.entries()){
      for(const id of controls)check(sha(old.panels[j].results[id])===sha(panel.results[id]),'altered controls')
      for(const id of order){
        const r=panel.results[id][0],stats=r.stats.adapters[(r.rot+2)%9]
        for(const w of windows)for(const k of keys)stages[id][panel.label][w][k]+=stats.stages[w][k]
      }
    }
  })
  const scoreBoard=board(stages)
  const data={format:'wpk9-selective-development-1',plan,...result,stages,
    increments:comparison(result.scores),scoreBoard,selected:pick(scoreBoard)}
  return {...data,evidenceHash:sha(data)}
}
const near=(a,b)=>Math.abs(a-b)<1e-7
export function validate(record){
  const {evidenceHash,...data}=record
  const {plan,scores:s,stages,scoreBoard:x}=data
  check(data.format==='wpk9-selective-development-1'&&data.verified===80000&&sha(planForDev())===data.planHash&&
    sha(plan)===data.planHash&&data.digests.length===N&&new Set(data.digests).size===N&&
    data.digests.every(v=>/^[a-f0-9]{64}$/.test(v)),'bad plan or sample')
  check(equal(s.stable,s.panels.Stable.all)&&equal(data.increments,comparison(s)),'incorrect incremental effect')
  for(const k of scopes){
    const m=s[k],n=N*({all:2000,multi:2000,post:900,postMulti:900,stable:500})[k]
    const panels=k==='stable'?[s.stable]:labels.slice(0,k.startsWith('post')?3:4).map(l=>s.panels[l][k])
    check(m.blocks===N&&equal(Object.keys(m.arms),arms),'wrong arms')
    for(const id of arms){
      const a=m.arms[id]
      check(a.hands===n&&a.chips===sum(panels.map(p=>p.arms[id].chips))&&near(a.bb100,a.chips*100/(6*n))&&
        a.included===sum(panels.map(p=>p.arms[id].included))&&a.included<=n,'pooled chips')
      if(id==='active')continue
      const d=m.delta[id],ref=blockMean(d.diffs,critical(N-1,.025))
      check(d.diffs.length===N&&d.diffs.every((v,i)=>near(v*panels.length,sum(panels.map(p=>p.delta[id].diffs[i]))))&&
        Object.keys(ref).every(f=>ref[f]===d[f])&&near(d.mean,a.bb100-m.arms.active.bb100),'paired effect')
    }
  }
  for(const id of order){
    const t=s.timing[id],rows=labels.map(l=>stages[id][l])
    check(equal(rows[0].before,rows[1].before),'different pre-change periods')
    for(const z of rows){
      for(const r of Object.values(z))check(countKeys.every(k=>Number.isSafeInteger(r[k])&&r[k]>=0)&&
        r.decisions>=r.attempted&&r.attempted>=r.priced&&r.attempted>=r.accepted&&r.accepted>=r.moved,'stage count')
      for(const k of keys)check(near(z.pre[k]+z.post[k],z.before[k]+z.early[k]+z.mid[k]+z.late[k]),'stage totals')
    }
    for(const k of keys)check(near(sum(rows.map(z=>z.pre[k]+z.post[k])),t.trace[k]),'trace totals')
    check(t.decisions===t.trace.decisions&&t.account.netChips[0]===s.all.arms[id].chips&&
      sum(rows.map(z=>z.multi.decisions))===s.multiTiming[id].decisions,'settlement trace')
  }
  check(equal(x,board(stages))&&data.selected===pick(x)&&evidenceHash===sha(data),'selection or evidence drift')
}
async function main(){
  const [op,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&(op==='check'?!folder:['run','verify'].includes(op)&&name(folder)),'run NAME | check | verify NAME')
  if(op!=='check'){
    const dir=join(root,'.local/wpk2',folder),release=lock(dir)
    try{
      const plan=planForDev(),file=join(dir,'plan.json')
      check(sha(read(join(base,'plan.json')))===sha(source.plan)&&sha(prepare(true))===sha(source.plan),'different inputs')
      if(op==='run')freeze(file,plan)
      check(sha(read(file))===sha(plan),'different development plan')
      if(op==='run'){
        for(let i=0;i<N;i++)cached(i)
        const runs=Array.from({length:jobs},(_,index)=>new Promise((ok,fail)=>{
          const w=new Worker(import.meta.filename,{workerData:{dir,plan,index}})
          w.once('error',fail)
          w.once('exit',s=>s?fail(Error('worker exit '+s)):ok())
        }))
        const bad=(await Promise.allSettled(runs)).find(x=>x.status==='rejected')
        if(bad)throw bad.reason
        for(let b=0;b<N;b++)assemble(dir,plan,b)
      }
      check(sha(prepare(true))===sha(source.plan),'inputs changed')
      const r=aggregate(dir,plan,await verifyLedger(dir,plan))
      validate(r)
      console.log(r.scoreBoard,r.selected)
      if(op==='run')freeze(target,r)
      check(sha(r)===sha(read(target)),'different aggregate')
    }finally{release()}
  }
  const r=read(target)
  validate(r)
  console.log('PASS development, 8 old deal blocks, 5 paired policies, 4 panels',r.evidenceHash)
}
if(!isMainThread&&workerData?.plan?.extension?.stage==='development-ablation')await lane(workerData)
else if(isMainThread&&process.argv[1]&&resolve(process.argv[1])===import.meta.filename)await main()
