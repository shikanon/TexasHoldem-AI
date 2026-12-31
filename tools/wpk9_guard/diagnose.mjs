// Descriptive shadow replay of EXACTLY the original active control. No
// candidate decisions or payoffs are read. The detector sees public actions
// only. Schedule and assignment labels are joined to pre-hand snapshots.
import {existsSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {read,root,check,sha,hashFile,sum,freeze,name} from '../wpk9/config.mjs'
import {blockPath,lock} from '../wpk9/run.mjs'
import {others} from '../wpk9/opponents.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {prepare,schedules,route} from './trial.mjs'
import {DriftBook} from './drift.mjs'

const target=join(root,'reports/wpk9-guard-drift.json')
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const names=Object.keys(schedules),ids=others.map((_,i)=>i),seed=78113473
const windows={all:[1,500],pre:[151,200],post:[201,500],first20:[201,220],next30:[221,250],
  ramp:[251,320],plateau:[321,350],return20:[351,370],return30:[371,400],late:[401,500]}
const slices=Object.keys(windows)
const bins=Array.from({length:501},(_,t)=>slices.filter(k=>windows[k][0]<=t&&t<=windows[k][1]))
const fields=['signal','quality','postQuality']
const keys=['n','nonzero','aboveHalf','assignedNew',...fields]
const sources=['tools/wpk9_guard/diagnose.mjs','tools/wpk9_guard/trial.mjs','tools/wpk9_guard/drift.mjs',
  'tools/wpk9_guard/guard.json','tools/wpk9_context/predict.mjs','tools/wpk9_context/fit.json',
  'tools/wpk9_bayes/model.mjs','tools/wpk9/opponents.mjs','tools/wepoker9_rating.mjs','tools/wepoker9_worker.mjs']
const design=()=>({
  format:'wpk9-guard-drift-v1',seed,blocks:40,hands:500,windows,schedules,
  sources:by(sources,k=>hashFile(join(root,k))),
  scope:'Original active only. One snapshot per opponent before each hand, even without a decision. True routes are used only for scoring. All percentages are descriptive, never policy inputs.',
  counts:'n is opponent seat-hands. aboveHalf counts signal > 0.5 for diagnosis only. assignedNew counts new-style assignments including hands without a turn. Steady seats can face a changing environment.',
  contrasts:'Mean (changing minus steady) signal, subtracting the same gap in hands 151–200. Paired by 40 deal blocks. Ordinary 95% t intervals without multiplicity adjustment. No causal interpretation or promotion.',
  quality:'quality and postQuality measure discounted support for V2 over V1 in preflop and postflop predictions. They do not measure probability of successful exploitation.'
})
const changing=(label,i)=>typeof schedules[label][i]==='object'
export function member(seat,b){
  const i=others.indexOf((seat+9-b%9)%9)
  check(i>=0,'hero has no opponent assignment')
  return (i+b)%8
}
const empty=()=>by(slices,()=>by(keys,()=>0))
export function record(binsByMember,label,b,t,seat,s){
  const i=member(seat,b)
  const side=changing(label,i)?route(label,seed,b,i,t):'before'
  for(const w of bins[t]){
    const r=binsByMember[i][w]
    r.n++
    r.nonzero+=Number(s.signal>0)
    r.aboveHalf+=Number(s.signal>.5)
    r.assignedNew+=Number(side==='new')
    for(const key of fields)r[key]+=s[key]
  }
}

// Only the referee receives the settlement request. Discard every field
// except the public action prefix and verify seat/action alignment.
export function release(request,{actions},sequence){
  check(actions.length===request.actions.length,'action length differs')
  return {sequence,button:request.button,actions:actions.map(({seat,action,street,call,pot,can_raise},i)=>{
    check(request.actions[i][0]===seat&&request.actions[i][1]===action,'changed public move')
    return {seat,action,street,call,pot,can_raise}
  })}
}
async function project(reader,r,label,b){
  const hero=(2+b)%9
  const observed=Array.from({length:8},()=>({before:0,old:0,new:0,after:0}))
  const cells=ids.map(empty),book=new DriftBook({hero})
  for(const [j,{request}] of r.ledger.entries()){
    const t=j+1
    const snapshot=book.snapshot()
    for(let seat=0;seat<9;seat++)if(seat!==hero)record(cells,label,b,t,seat,snapshot[seat])
    const receipt=release(request,await reader.request(request),t)
    book.observe(receipt)
    for(const {seat} of receipt.actions)if(seat!==hero){
      const i=member(seat,b)
      if(changing(label,i))observed[i][route(label,seed,b,i,t)]++
    }
  }
  check(book.completed===500&&sha(observed)===sha(r.stats.adapters[hero].routed),'actual route mismatch')
  return cells
}
function validateBlock(block,b,controls){
  check(block.index===b&&block.plan===sha(controls)&&block.panels.length===4,'control block mismatch')
  for(const [j,p] of block.panels.entries()){
    const [r]=p.results.active
    check(p.room===0&&p.label===names[j]&&p.results.active.length===1&&r.rot===b%9&&
      r.ledger.length===500&&r.cards===block.panels[0].results.active[0].cards,'active panel or deck mismatch')
  }
  const [a,g]=block.panels.slice(0,2).map(p=>sha(p.results.active[0].ledger.slice(0,200).map(x=>x.request)))
  check(a===g,'unmatched initial trajectory')
}
const changedIds=l=>ids.filter(i=>changing(l,i))
const steadyIds=l=>ids.filter(i=>!changing(l,i))
const total=(cells,k)=>sum(cells.map(x=>x[k]))
function combine(rows){
  const n=total(rows,'n')
  check(n>0,'empty drift cells')
  return {...by(keys,k=>total(rows,k)/(fields.includes(k)?n:1)),aboveHalfRate:total(rows,'aboveHalf')/n}
}
function summarize(rows){
  const panels=by(names,label=>{
    const pool=(r,w,subset)=>combine(subset.map(i=>r.cells[label][i][w]))
    const mean=(w,subset)=>combine(rows.flatMap(r=>subset.map(i=>r.cells[label][i][w])))
    const changed=changedIds(label),steady=steadyIds(label)
    const gap=(r,w)=>pool(r,w,changed).signal-pool(r,w,steady).signal
    return by(slices,w=>{
      const result={members:ids.map(i=>mean(w,[i])),steady:mean(w,steady)}
      if(changed.length){
        result.changing=mean(w,changed)
        const deltas=rows.map(r=>gap(r,w)-gap(r,'pre'))
        result.adjustedSignalGap={...blockMean(deltas,critical(rows.length-1,.025)),diffs:deltas}
      }
      return result
    })
  })
  return {controlsHash:sha(rows.map(r=>r.source)),cacheHash:sha(rows.map(sha)),
    hands:rows.length*names.length*500,opponentSeatHands:rows.length*names.length*500*8,panels}
}
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-9
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
export function validate(r){
  check(sha(r.design)===sha(design())&&[r.controlsPlan,r.controlsHash,r.cacheHash,r.candidatePlan].every(digest)&&
    r.hands===80000&&r.opponentSeatHands===640000,'wrong drift design or source')
  for(const label of names)for(const [w,[lo,hi]] of Object.entries(windows)){
    const x=r.panels[label][w]
    check(x.members.length===8,'missing member')
    for(const [i,m] of x.members.entries()){
      const n=40*(hi-lo+1)
      let expected=0
      if(changing(label,i))for(let b=0;b<40;b++)for(let t=lo;t<=hi;t++)
        expected+=Number(route(label,seed,b,i,t)==='new')
      check(m.n===n&&m.assignedNew===expected&&Number.isInteger(m.nonzero)&&Number.isInteger(m.aboveHalf)&&
        0<=m.aboveHalf&&m.aboveHalf<=m.nonzero&&m.nonzero<=n&&near(m.aboveHalfRate,m.aboveHalf/n)&&
        fields.every(k=>m[k]>=0&&m[k]<=1)&&m.signal*n<=m.nonzero&&m.signal*n>=.5*m.aboveHalf,'bad member counts')
    }
    for(const [group,subset] of [['steady',steadyIds(label)],['changing',changedIds(label)]]){
      if(!subset.length){check(!x[group],'unexpected changing group');continue}
      for(const k of keys.concat('aboveHalfRate')){
        const denom=fields.includes(k)||k==='aboveHalfRate'?subset.length:1
        check(near(x[group][k],sum(subset.map(i=>x.members[i][k]))/denom),'cohort mismatch')
      }
    }
    if(label!=='Stable'){
      const a=x.adjustedSignalGap,pre=r.panels[label].pre
      check(a.diffs.length===40&&a.diffs.every(Number.isFinite)&&
        near(a.mean,x.changing.signal-x.steady.signal-pre.changing.signal+pre.steady.signal),'panel gap mismatch')
      const estimate=blockMean(a.diffs,critical(39,.025))
      check(Object.entries(estimate).every(([k,v])=>a[k]===v||near(a[k],v)),'wrong paired interval')
    }
  }
  check(sha(r.panels.Abrupt.pre)===sha(r.panels.Gradual.pre),'common prefix mismatch')
}
async function waitFor(base,b){
  const file=blockPath(base,b)
  while(!existsSync(file)){
    try{
      const pid=Number(readFileSync(join(base,'.running'),'utf8'))
      check(Number.isSafeInteger(pid)&&pid>0,'invalid producer PID')
      process.kill(pid,0)
    }catch(e){
      if(existsSync(file))break
      throw Error('unfinished control block '+b,{cause:e})
    }
    await delay(2500)
  }
}
async function main(){
  const [mode,folder,...extra]=process.argv.slice(2)
  if(mode==='check'&&!folder){validate(read(target));console.log('PASS drift aggregate, role counts and intervals');return}
  check(!extra.length&&['run','verify'].includes(mode)&&name(folder),'run|verify NAME or check')
  const rootDir=join(root,'.local/wpk2',folder),base=join(rootDir,'controls'),dir=join(rootDir,'drift')
  const plans=()=>{
    const controls=read(join(base,'plan.json')),candidate=read(join(rootDir,'plan.json'))
    check(sha(controls)===sha(prepare())&&sha(candidate)===sha(prepare(true)),'different frozen experiment')
    return {design:design(),controlsPlan:sha(controls),candidatePlan:sha(candidate)}
  }
  const manifest=plans(),stamp=sha(manifest),controls=read(join(base,'plan.json'))
  const releaseLock=lock(dir),reader=new Worker({timeoutMs:3500}),rows=[],decks=new Set()
  try{
    const planFile=join(dir,'plan.json')
    if(mode==='run')freeze(planFile,manifest)
    check(stamp===sha(read(planFile)),'changed drift projection')
    for(let b=0;b<40;b++){
      if(mode==='run')await waitFor(base,b)
      const {hash:source,data:block}=read(blockPath(base,b))
      check(source===sha(block),'wrong control digest')
      validateBlock(block,b,controls)
      decks.add(block.panels[0].results.active[0].cards)
      const file=blockPath(dir,b)
      if(!existsSync(file)||mode==='verify'){
        const cells={}
        for(const panel of block.panels)cells[panel.label]=await project(reader,panel.results.active[0],panel.label,b)
        const data={stamp,source,b,cells}
        if(mode==='run')freeze(file,{hash:sha(data),data})
        else check(sha(data)===read(file).hash,'changed active projection')
      }
      const {hash,data}=read(file)
      check(data.stamp===stamp&&data.source===source&&data.b===b&&hash===sha(data),'stale projection')
      rows.push(data)
      console.error('active drift replay',b+1)
    }
    check(stamp===sha(plans())&&decks.size===40,'changed sources or duplicate decks')
    const result={...manifest,...summarize(rows)}
    validate(result)
    if(mode==='run')freeze(target,result)
    check(sha(read(target))===sha(result),'changed drift result')
    console.log('PASS active-only drift',result.opponentSeatHands,sha(result))
  }finally{reader.close();releaseLock()}
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename)await main()
