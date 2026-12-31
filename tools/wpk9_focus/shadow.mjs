// Post-exam detector analysis. Hold public history and the decision point
// fixed to active. No revealed cards, net returns or switch labels reach a policy.
import {join,resolve} from 'node:path'
import {read,root,sha,hashFile,freeze,name,check,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {member,release} from '../wpk9_guard/diagnose.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'
import {advance,evidence} from '../wpk9_response/controller.mjs'
import {focusEvidence,relevance} from './controller.mjs'
import {route,schedules} from './trial.mjs'

const model=read(join(import.meta.dirname,'model.json'))
const labels=Object.keys(schedules),periods=['first','later']
const out=join(root,'reports/wpk9-focus-shadow.json')
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const cell=()=>({n:0,v5:0,liveChange:0,alert:0,correct:0,rawCorrect:0,different:0,
  priceSetter:0,caller:0,pending:0})
const blank=()=>by(labels,()=>by(periods,cell))
const total=(rows)=>by(Object.keys(cell()),k=>sum(rows.map(x=>x[k])))
const files=['tools/wpk9_focus/shadow.mjs','tools/wpk9_guard/diagnose.mjs','tools/wpk9_focus/model.json',
  'tools/wpk9_response/controller.mjs','tools/wpk9_focus/controller.mjs','tools/wpk9_focus/tail.mjs']
const source=()=>by(files,k=>hashFile(join(root,k)))

export function predict(q,rows,held){
  const old=evidence(q,rows,held),roles=relevance(q)
  const {target}=focusEvidence(q,rows,held)
  // Simple comparator: the largest supported signal among eligible seats,
  // using the same threshold but ignoring their positions in the action.
  const raw=roles.map((v,i)=>v?held[i]*rows[i].quality:0)
  const best=Math.max(...raw)
  const top=best>model.cutoff?raw.indexOf(best):null
  let role=null
  if(target!==null){
    const last=q.actions.findLastIndex(a=>a[1][0]==='r')
    role=last>=0&&q.actions[last][0]===target?'priceSetter':
      q.actions.slice(last+1).some(a=>a[0]===target&&a[1]==='c')?'caller':'pending'
  }
  return {positive:old.signal*old.quality>0,target,top,role,live:roles.map(x=>x>0)}
}

export function score(c,p,truth){
  c.n++
  c.v5+=Number(p.positive)
  c.liveChange+=Number(truth.some((v,i)=>v&&p.live[i]))
  if(p.target===null)return
  check(p.live[p.target]&&p.top!==null&&p.positive,'impossible trigger')
  c.alert++
  c[p.role]++
  c.different+=Number(p.target!==p.top)
  c.correct+=Number(truth[p.target])
  c.rawCorrect+=Number(truth[p.top])
}

async function visit(r,b,label,reader,bins,seed){
  const hero=(r.rot+2)%9,model=new DriftBook({hero})
  let held=Array(9).fill(0),count=0
  for(const [i,h] of r.ledger.entries()){
    const t=i+1,rows=model.snapshot()
    const {profile,mode,rounding,allocation,sb,bb,stack,actions}=h.request
    const before=[]
    // Project only public preflop action prefixes. The decision at index j
    // may see actions up to, but excluding, its own choice.
    let at=0
    for(const turn of h.turns){
      if(turn.street!=='pre')break
      while(at<actions.length&&actions[at][0]!==hero)at++
      check(actions[at]?.[1]===turn.action,'seat misalignment')
      const q={profile,mode,rounding,allocation,sb,bb,stack,actions:actions.slice(0,at),board:'',seat:hero}
      before.push(predict(q,rows,held))
      at++;count++
    }
    const truth=rows.map((_,seat)=>{
      if(seat===hero)return false
      const k=member(seat,b),style=schedules[label][k]
      if(typeof style==='string')return false
      return ['new','repeat'].includes(route(label,seed,b,k,t))
    })
    for(const p of before)score(t<=200?bins.first:bins.later,p,truth)
    const receipt=release(h.request,await reader.request(h.request),t)
    model.observe(receipt)
    held=advance(held,model.snapshot(),receipt.actions)
  }
  check(count===r.stats.adapters[hero].trace.pre&&model.completed===500,'incomplete preflop audit')
}
function aggregate(rows){
  return by(labels,k=>by([...periods,'all'],p=>total(rows.flatMap(x=>p==='all'?periods.map(t=>x[k][t]):[x[k][p]]))))
}
async function compute(path,trial){
  const {plan,result}=trial,rows=[],reader=new Worker({timeoutMs:3500})
  try{
    for(const b of blocks(path,plan)){
      check(b.index===rows.length&&sha(b)===result.digests[b.index],'block changed')
      const row=blank()
      for(const p of b.panels)await visit(p.results.active[0],b.index,p.label,reader,row[p.label],plan.config.seed)
      rows.push(row)
    }
  }finally{reader.close()}
  return {parent:trial.evidenceHash,source:source(),rows,panels:aggregate(rows),rowsHash:sha(rows)}
}
export function validate(r,trial){
  check(sha(r.source)===sha(source())&&r.parent===trial.evidenceHash&&r.rows.length===24&&
    sha(r.rows)===r.rowsHash&&sha(aggregate(r.rows))===sha(r.panels),'changed evidence')
  for(const row of r.rows)for(const label of labels)for(const key of periods){
    const t=row[label][key]
    check(Object.keys(cell()).every(k=>Number.isSafeInteger(t[k])&&t[k]>=0&&t[k]<=t.n)&&
      t.n>0&&t.alert<=t.v5&&t.alert===t.priceSetter+t.caller+t.pending&&t.different<=t.alert&&
      Math.max(t.correct,t.rawCorrect)<=Math.min(t.liveChange,t.alert)&&
      Math.abs(t.correct-t.rawCorrect)<=t.different,'invalid alert counts')
    if(label==='Stable'||key==='first')check(!t.liveChange,'incorrect schedule')
  }
  check(sum(labels.map(k=>r.panels[k].all.n))===trial.result.scores.timing.active.trace.pre,
    'inconsistent opportunity count')
}
if(resolve(process.argv[1]??'')===import.meta.filename){
  const [op,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&(op==='check'?!folder:['write','verify'].includes(op)&&name(folder)),'check|write NAME|verify NAME')
  const trial=read(join(root,'reports/wpk9-focus-match.json'))
  const r=op==='check'?read(out):await compute(join(root,'.local/wpk2',folder),trial)
  validate(r,trial)
  if(op==='write')freeze(out,r)
  check(sha(r)===sha(read(out)),'different shadow audit')
  console.log('PASS active preflop opportunities, stable alerts and target accuracy',sha(r))
}
