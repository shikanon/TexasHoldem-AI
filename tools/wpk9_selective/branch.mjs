// Diagnostic only. Drive the first 200 hands with the frozen active prefix,
// observing all public receipts. No new independent deals or model tuning.
import {isDeepStrictEqual as equal} from 'node:util'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {read,freeze,hashFile,root,check,sha,name,sum,normalize,provenance} from '../wpk9/config.mjs'
import {loadBlock,lock,blockPath,verifyLedger,validateBlock} from '../wpk9/run.mjs'
import {play,runtime} from '../wpk9/play.mjs'
import {others,rule} from '../wpk9/opponents.mjs'
import {matched,waitFor} from '../wpk9_context/branch.mjs'
import {flopCount,summarize} from '../wpk9_context/stats.mjs'
import {select,route,schedules,prepare,auditRoutes,divergence} from './trial.mjs'
import {responseSeat} from '../wpk9_response/controller.mjs'
import {selectiveSeat} from './controller.mjs'
import {validate as validateMain} from './report.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const labels=['Abrupt','Gradual','Return'],arms=['active','v5','v7'],candidates=arms.slice(1),cut=200,N=24
const output=join(root,'reports/wpk9-selective-branch.json')
const keys=['decisions','attempted','priced','accepted','moved','errors']
const by=(items,f)=>Object.fromEntries(items.map(k=>[k,f(k)]))
const observer=row=>row.stats.adapters[(2+row.rot)%9]
const empty=()=>by(keys,()=>0)

// Derive the projected manifest using only the public report. The full
// replay also checks the runtime binaries, trainer, plan and raw block hashes.
export function design(record){
  const parent=record.plan,c=parent.config
  const config=normalize({...c,lineups:labels,arms:by(arms,id=>c.arms[id]),custom:by(labels,l=>c.custom[l])})
  const inputs=structuredClone(parent.inputs)
  return {...parent,config,inputs,extension:{
    stage:'selective-matched',parent:sha(parent),eligibleForPromotion:false,
    code:{...parent.extension.code,'tools/wpk9_selective/branch.mjs':hashFile(import.meta.filename),
      'tools/wpk9_context/branch.mjs':hashFile(join(root,'tools/wpk9_context/branch.mjs'))},
    protocol:'Follow active through hand 200. Reuse an unchanged V5 or V7 row only if its observed prefix matches. Otherwise replay the active prefix, release each public receipt, and let that candidate decide from 201. Preserve all seats, balances, draws and scheduled opponent changes. No new independent deals, refit or promotion.',
    timing:'Use postTiming and suffix for hands 201..500. The full timing collection mixes prefix playback with naturally matched prefixes.'}}
}

function replay(rt,c,b,label,rot,prefix,id){
  const seat=(2+rot)%9,agent=id==='v5'?responseSeat(seat):selectiveSeat(seat),flopLive=[]
  const routed=Array.from({length:8},()=>({before:0,old:0,new:0,rest:0,repeat:0,after:0}))
  let i=0,j=0,count=0,replayed=0
  const primary={async decide(q,legal){
    count++
    check(q.seat===seat,'wrong seat')
    if(i<prefix.length){
      const action=prefix[i][j++]
      replayed++
      check(action,'missing prefix')
      return {actor:seat,action,actions:[action],prob:[1],method:'replay',refinement:{source:'prefix'}}
    }
    const r=await agent.decide(q,legal)
    check(!r.fallback&&!r.limited&&r.fusion.observed===i&&(id==='v5'?r.fusion.response5:r.fusion.selective7).error===false,'invalid continuation')
    return r
  }}
  const observer={
    async decide({base,sequence}){
      check(sequence===i+1,'wrong turn')
      return {action:base.action}
    },
    observe(receipt){
      check(i>=prefix.length||j===prefix[i].length,'missing action')
      agent.observe(receipt)
      flopLive.push(flopCount(receipt,seat))
      j=0;i++
    },
    stats(){
      const t=agent.stats()
      check(t.hands===i&&t.decisions===count-replayed&&!t.fallbacks&&!t.errors,'bad observer')
      return {hands:i,decisions:count,fallbacks:0,routed,flopLive,
        trace:{...by(keys,k=>k==='priced'&&id==='v5'?0:t[k]),decisions:count}}
    },close:agent.close}
  return {...rt,worker:p=>p===c.arms[id]?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected seat');return observer}},
    equity(kind,q,view,u,evaluate){
      check(kind==='equity_tight'&&q.seat!==seat,'wrong opponent')
      const idx=(others.indexOf((q.seat+9-rot)%9)+b)%8,role=schedules[label][idx]
      if(typeof role==='string')return rule(select(role,q,view),q,view,u,evaluate)
      const side=route(label,c.seed,b,idx,i+1)
      routed[idx][side]++
      return rule(select(side==='new'||side==='repeat'?role.to:role.from,q,view),q,view,u,evaluate)
    }}
}

// Decide reuse solely by common public history and balances. Never select
// between different continuations using subsequent rewards or their sign.
export function common(active,row,n=cut){
  check(active.rot===row.rot&&active.cards===row.cards&&row.ledger.length===active.ledger.length&&
    row.ledger.length>n,'unmatched cards or lengths')
  for(let i=0;i<n;i++){
    const a=active.ledger[i],r=row.ledger[i]
    if(!equal(a.request.actions,r.request.actions))return false
    check(equal(a.request,r.request)&&equal(a.adjustments,r.adjustments)&&equal(a.net,r.net)&&
      a.fee===r.fee&&equal(active.history[i],row.history[i]),'inconsistent common hand')
  }
  const a=active.ledger[n],r=row.ledger[n]
  check(a.request.button===r.request.button&&equal(a.request.stack,r.request.stack)&&
    equal(a.adjustments,r.adjustments),'unmatched starting balances')
  return true
}

function compare(block,plan,original,out){
  validateBlock(plan,block.index,block)
  auditRoutes(block,plan)
  const b=block.index
  for(const [i,p] of block.panels.entries())for(const id of candidates){
    const source=original.panels[i],a=p.results.active[0],v=p.results[id][0],old=source.results[id][0]
    check(p.label===source.label&&equal(p.roster,source.roster)&&sha(a)===sha(source.results.active[0]),'changed control')
    const reuse=common(a,old)
    check(common(a,v),'matched branch diverged during prefix')
    if(reuse)check(sha(old)===sha(v),'changed reused row')
    else matched(a,v,cut)
    if(!out)continue
    const first=divergence(a,old)?.hand??0,prior=observer(old).stages.before
    check(reuse===(!first||first>cut)&&reuse===(prior.moved===0),'reuse and first change differ')
    const slot=out.reuse[id].byPanel[p.label],mode=reuse?'reused':'rerun'
    out.reuse[id][mode]++
    slot[mode]++
    slot[mode+'Blocks'].push(b)
    slot.firstHands.push(first)
    slot.beforeMoved.push(prior.moved)
    const obs=observer(v),count=sum(v.ledger.slice(cut).map(h=>h.turns.length))
    const suffix=reuse?by(keys,k=>sum(['early','mid','late'].map(w=>obs.stages[w][k]))):
      {...obs.trace,decisions:count}
    check(suffix.decisions===count&&!suffix.errors&&suffix.moved<=suffix.accepted&&
      suffix.priced<=suffix.attempted&&suffix.accepted<=suffix.attempted&&suffix.attempted<=count,
      'bad post-prefix counters')
    for(const k of keys)out.suffix[id][k]+=suffix[k]
  }
}

async function lane({path,dir,parent,plan,digests,index}){
  const c=plan.config
  let rt
  try{
    for(let b=index;b<c.blocks;b+=c.jobs){
      await waitFor(path,b)
      const original=loadBlock(path,parent,b)
      check(!digests||sha(original)===digests[b],'source changed')
      const file=blockPath(dir,b)
      if(existsSync(file)){compare(loadBlock(dir,plan,b),plan,original);continue}
      const block={index:b,plan:sha(plan),panels:[]}
      for(const [i,src] of original.panels.slice(0,3).entries()){
        const {active}=src.results,row=active[0],results={active,v5:[],v7:[]}
        for(const [j] of candidates.entries()){
          const id=candidates[(i+j+b)%2]
          let v=src.results[id][0]
          if(!common(row,v)){
            rt??=await runtime(c,trainer)
            const prefix=row.ledger.slice(0,cut).map(h=>h.turns.map(t=>t.action))
            const local=replay(rt,c,b,src.label,row.rot,prefix,id)
            v=await play(local,c,trainer,b,0,src.label,row.rot,id)
          }
          results[id].push(v)
        }
        block.panels.push({...src,results})
      }
      compare(block,plan,original)
      freeze(file,{hash:sha(block),data:block})
      console.error('matched block',b)
    }
  }finally{rt?.close()}
}

const sizes={all:500,multi:500,post:300,postMulti:300,early:50,mid:100,late:150}
const get=(g,k)=>g[k]??g.windows[k]
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
const count=x=>Number.isSafeInteger(x)&&x>=0
const t=critical(N-1,.025)
function group(g,reference,n,id,reused){
  for(const [key,length] of Object.entries(sizes)){
    const m=get(g,key),hands=N*n*length
    check(m.blocks===N&&equal(Object.keys(m.arms),arms)&&equal(Object.keys(m.delta),candidates),'wrong groups')
    if(n===1||!['all','multi'].includes(key))check(equal(m.arms.active,get(reference,key).arms.active),'changed active totals')
    for(const z of Object.values(m.arms))
      check(z.hands===hands&&count(z.included)&&z.included<=hands&&Number.isSafeInteger(z.chips)&&
        near(z.bb100,z.chips*100/(6*hands)),'wrong grouping or rate')
    const d=m.delta[id]
    check(!Object.hasOwn(d,'simultaneous95')&&d.diffs.length===N&&d.diffs.every(Number.isFinite)&&
      near(d.mean,m.arms[id].bb100-m.arms.active.bb100),'invalid diagnostic contrast')
    const estimate=blockMean(d.diffs,t),total=sum(d.diffs)
    check(Object.keys(estimate).every(k=>near(d[k],estimate[k]))&&
      d.wins===d.diffs.filter(v=>v>0).length&&d.losses===d.diffs.filter(v=>v<0).length&&
      d.ties===d.diffs.filter(v=>v===0).length&&
      near(d.leaveOneOut.min,(total-Math.max(...d.diffs))/(N-1))&&
      near(d.leaveOneOut.max,(total-Math.min(...d.diffs))/(N-1)),'wrong paired inference')
    if(n===3){
      const panels=labels.map(l=>get(g.panels[l],key))
      for(const id of arms)for(const k of ['included','chips'])
        check(m.arms[id][k]===sum(panels.map(p=>p.arms[id][k])),'inconsistent panel totals')
      check(d.diffs.every((v,i)=>near(3*v,sum(panels.map(p=>p.delta[id].diffs[i])))),'pooled contrasts')
    }else check(reused.every(i=>d.diffs[i]===get(reference,key).delta[id].diffs[i]),'changed reused contrast')
  }
  for(const [full,tail] of [[g.all,g.post],[g.multi,g.postMulti]]){
    for(const k of ['chips','included'])
      check(full.arms.active[k]-tail.arms.active[k]===full.arms[id][k]-tail.arms[id][k],'unequal prefix')
    check(full.delta[id].diffs.every((x,i)=>near(x,.6*tail.delta[id].diffs[i])),'prefix did not cancel')
  }
  const windows=Object.values(g.windows)
  for(const id of arms)check(g.post.arms[id].chips===sum(windows.map(w=>w.arms[id].chips)),'post windows')
  check(g.post.delta[id].diffs.every((x,i)=>near(x,sum(windows.map(w=>
    w.delta[id].diffs[i]*w.arms.active.hands/g.post.arms.active.hands)))),'post window contrasts')
}

// Paired block differences, retaining the covariance of the two policies.
function contrasts(scores){
  const group=g=>by(Object.keys(sizes),k=>{
    const {v5,v7}=get(g,k).delta
    const diffs=v7.diffs.map((v,i)=>v-v5.diffs[i])
    return {...blockMean(diffs,t),diffs,wins:diffs.filter(x=>x>0).length,
      losses:diffs.filter(x=>x<0).length,ties:diffs.filter(x=>x===0).length}
  })
  return {...group(scores),panels:by(labels,l=>group(scores.panels[l]))}
}

export function checkReuse(reuse,main,id){
  check(equal(Object.keys(reuse.byPanel),labels),'incorrect panel order')
  for(const label of labels){
    const x=reuse.byPanel[label],z=main.result[id==='v7'?'selective':'response'][label]
    check(x.firstHands.length===N&&x.firstHands.every(v=>count(v)&&v<=500)&&
      x.beforeMoved.length===N&&x.beforeMoved.every(count)&&sum(x.beforeMoved)===z.stages.before.moved&&
      x.firstHands.filter(Boolean).length===z.distinct&&x.firstHands.filter(v=>v===0).length===z.same&&
      sum(x.firstHands.map(v=>v?v-1:500))===z.sharedHands,'wrong initial moves')
    const partitions={reused:[],rerun:[]}
    for(const [b,t] of x.firstHands.entries()){
      const rerun=t>0&&t<=cut
      check(rerun===(x.beforeMoved[b]>0),'unexplained initial move')
      partitions[rerun?'rerun':'reused'].push(b)
    }
    for(const [k,arr] of Object.entries(partitions))
      check(equal(arr,x[k+'Blocks'])&&x[k]===arr.length,'wrong reuse group')
  }
  const {Abrupt:a,Gradual:g}=reuse.byPanel
  check(equal(a.rerunBlocks,g.rerunBlocks)&&equal(a.beforeMoved,g.beforeMoved)&&
    a.rerunBlocks.every(i=>a.firstHands[i]===g.firstHands[i]),'unpaired change schedules')
  for(const k of ['reused','rerun'])
    check(reuse[k]===sum(labels.map(l=>reuse.byPanel[l][k])),'reuse total')
  check(reuse.reused+reuse.rerun===72,'incomplete groups')
}

export function validate(branch,main){
  validateMain(main)
  const {evidenceHash,...payload}=branch
  const {parent,plan,verified,digests,reuse,suffix,scores:s}=payload
  check(evidenceHash===sha(payload)&&parent===main.evidenceHash&&equal(plan,design(main)),'branch provenance')
  check(verified===108000&&digests.length===N&&new Set(digests).size===N&&
    digests.every(d=>/^[0-9a-f]{64}$/.test(d)&&!main.result.digests.includes(d)),'invalid branch ledger')
  const original=main.result.scores
  check(equal(Object.keys(s.panels),labels)&&!s.stable,'wrong panel selection')
  check(equal(s.postTiming.active,original.postTiming.active),'wrong control timing')
  check(equal(payload.v7MinusV5,contrasts(s)),'wrong V7 vs V5 matched scores')
  for(const id of candidates){
    checkReuse(reuse[id],main,id)
    group(s,original,3,id)
    for(const label of labels)group(s.panels[label],original.panels[label],1,id,reuse[id].byPanel[label].reusedBlocks)
    const h=suffix[id]
    check(keys.every(k=>count(h[k]))&&h.errors===0&&h.decisions===s.postTiming[id].decisions&&
      h.moved<=h.accepted&&h.accepted<=h.attempted&&h.priced<=h.attempted&&
      h.attempted<=h.decisions&&(id==='v7'||h.priced===0),'incorrect continuation counters')
  }
  for(const id of arms){
    const a=s.timing[id],t=s.postTiming[id]
    check(t.decisions>0&&t.decisions<a.decisions&&t.p50Ms<=t.p95Ms&&t.p95Ms<=t.p99Ms&&t.p99Ms<=t.maxMs&&
      a.decisions-t.decisions===s.timing.active.decisions-s.postTiming.active.decisions&&
      sum(a.account.netChips)===-a.account.tableFeeChips&&a.account.netChips[0]===s.all.arms[id].chips&&
      sum(a.account.flopLive.slice(3))===s.multi.arms[id].included&&
      !t.atLeast3000Ms&&!a.limited&&!a.fallbacks&&!a.timeouts,'invalid runtime or settlement')
  }
}

async function main(){
  const [op,folder,...args]=process.argv.slice(2)
  check(!args.length&&(op==='check'?!folder:['precompute','run','verify'].includes(op)&&name(folder)),
    'check | precompute NAME | run NAME | verify NAME')
  const pre=op==='precompute',record=pre?null:read(join(root,'reports/wpk9-selective-match.json'))
  if(op==='check'){
    validate(read(output),record)
    console.log('PASS public V7 matched branches')
    return
  }
  if(!pre)validateMain(record)
  const path=join(root,'.local/wpk2',folder),dir=join(path,'matched')
  const parent=read(join(path,'plan.json')),plan=design({plan:parent}),release=lock(dir)
  function inputs(){
    check(sha(parent)===sha(prepare(true))&&(pre||sha(parent)===sha(record.plan))&&
      sha(read(join(path,'plan.json')))===sha(parent)&&sha(plan)===sha(design({plan:parent}))&&
      sha(plan.inputs)===sha(provenance(plan.config,trainer)),'source inputs changed')
  }
  try{
    inputs()
    const f=join(dir,'plan.json')
    if(op!=='verify')freeze(f,plan)
    check(sha(plan)===sha(read(f)),'changed plan')
    if(op!=='verify'){
      const jobs=Array.from({length:plan.config.jobs},(_,index)=>new Promise((ok,fail)=>{
        const workerData={path,dir,plan,parent,digests:record?.result.digests,index}
        const w=new Worker(import.meta.filename,{workerData})
        w.once('error',fail)
        w.once('exit',s=>s?fail(Error('worker failed')):ok())
      }))
      const failure=(await Promise.allSettled(jobs)).find(x=>x.status==='rejected')
      if(failure)throw failure.reason
    }
    if(pre){inputs();console.log('PASS cached matched branches',plan.config.blocks);return}
    const verified=await verifyLedger(dir,plan)
    const out={reuse:by(candidates,()=>({reused:0,rerun:0,byPanel:by(labels,()=>({
      reused:0,rerun:0,reusedBlocks:[],rerunBlocks:[],firstHands:[],beforeMoved:[]}))})),suffix:by(candidates,empty)}
    const {digests,scores}=summarize(dir,plan,verified,b=>{
      const original=loadBlock(path,parent,b.index)
      check(sha(original)===record.result.digests[b.index],'unverified source')
      compare(b,plan,original,out)
    })
    inputs()
    const payload={parent:record.evidenceHash,plan,verified,digests,...out,scores,v7MinusV5:contrasts(scores)}
    const result={...payload,evidenceHash:sha(payload)}
    validate(result,record)
    if(op==='run')freeze(output,result)
    check(sha(result)===sha(read(output)),'changed result')
    console.log('PASS matched V7',verified,out.reuse.v5.rerun,'V5 reruns',out.reuse.v7.rerun,'V7 reruns',sha(result))
  }finally{release()}
}
if(!isMainThread&&workerData?.plan?.extension?.stage==='selective-matched')await lane(workerData)
else if(isMainThread&&resolve(process.argv[1]??'')===import.meta.filename)await main()
