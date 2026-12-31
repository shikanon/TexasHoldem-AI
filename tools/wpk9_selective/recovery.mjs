// Score preflop opportunities on the same active histories. Only the
// evaluation side knows who switched. No cards or payoffs reach the book.
import {join,resolve} from 'node:path'
import {read,root,sha,hashFile,freeze,name,check,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {member,release} from '../wpk9_guard/diagnose.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'
import {advance} from '../wpk9_response/controller.mjs'
import {relevance} from '../wpk9_focus/controller.mjs'
import {route,schedules,onset} from './trial.mjs'
import {selectiveEvidence} from './layers.mjs'

const model=read(join(import.meta.dirname,'model.json'))
const out=join(root,'reports/wpk9-selective-recovery.json')
const labels=Object.keys(schedules),by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const classes=['steady','before','old','new','repeat','reset20','reset50','resetLate']
const switched=k=>k==='new'||k==='repeat'
const counts=()=>({live:0,chosen:0,instant:0,heldOnly:0,instantOnly:0})
const cell=()=>({turns:0,opportunities:0,alerts:0,hits:0,instant:0,instantHits:0,byPhase:by(classes,counts)})
const files=['tools/wpk9_selective/recovery.mjs','tools/wpk9_guard/diagnose.mjs',
  'tools/wpk9_selective/model.json','tools/wpk9_selective/layers.mjs','tools/wpk9_selective/trial.mjs',
  'tools/wpk9_selective/opponents.mjs','tools/wpk9_guard/drift.mjs','tools/wpk9_response/controller.mjs']
const source=()=>by(files,k=>hashFile(join(root,k)))

export function phase(label,seed,b,k,t){
  if(typeof schedules[label][k]==='string')return 'steady'
  const side=route(label,seed,b,k,t)
  if(!['rest','after'].includes(side))return side
  const age=t-onset(b,k)-(side==='rest'?60:210)
  check(label==='Return'&&age>=0,'invalid recovery window')
  return age<20?'reset20':age<50?'reset50':'resetLate'
}
export function predict(q,rows,held){
  const live=relevance(q).map(x=>x>0)
  const select=h=>selectiveEvidence(q,rows,h,model.mode).target
  return {live,chosen:select(held),instant:select(rows.map(r=>r.signal))}
}
export function score(c,{live,chosen,instant},truth){
  c.turns++
  c.opportunities+=Number(truth.some((v,i)=>live[i]&&switched(v)))
  for(const target of [chosen,instant])check(target===null||live[target],'ineligible target')
  c.alerts+=Number(chosen!==null)
  c.hits+=Number(chosen!==null&&switched(truth[chosen]))
  c.instant+=Number(instant!==null)
  c.instantHits+=Number(instant!==null&&switched(truth[instant]))
  for(const [i,eligible] of live.entries())if(eligible){
    const z=c.byPhase[truth[i]]
    z.live++
    z.chosen+=Number(chosen===i)
    z.instant+=Number(instant===i)
    z.heldOnly+=Number(chosen===i&&instant!==i)
    z.instantOnly+=Number(instant===i&&chosen!==i)
  }
}

async function visit(r,b,label,reader,bins,seed){
  const hero=(r.rot+2)%9,book=new DriftBook({hero})
  let held=Array(9).fill(0)
  for(const [i,h] of r.ledger.entries()){
    const t=i+1,rows=book.snapshot(),before=[]
    const {profile,mode,rounding,allocation,sb,bb,stack,actions}=h.request
    let at=0
    for(const turn of h.turns){
      if(turn.street!=='pre')break
      while(at<actions.length&&actions[at][0]!==hero)at++
      check(actions[at]?.[1]===turn.action,'seat misalignment')
      const q={profile,mode,rounding,allocation,sb,bb,stack,actions:actions.slice(0,at),board:'',seat:hero}
      before.push(predict(q,rows,held))
      at++
    }
    const truth=rows.map((_,s)=>s===hero?null:phase(label,seed,b,member(s,b),t))
    for(const p of before)score(t<=200?bins.first:bins.later,p,truth)
    const receipt=release(h.request,await reader.request(h.request),t)
    book.observe(receipt)
    held=advance(held,book.snapshot(),receipt.actions)
  }
  check(bins.first.turns+bins.later.turns===r.stats.adapters[hero].trace.pre&&book.completed===500,
    'incomplete opportunity count')
}
const total=rows=>by(Object.keys(rows[0]),k=>typeof rows[0][k]==='object'?
  total(rows.map(x=>x[k])):sum(rows.map(x=>x[k])))
async function compute(path,trial){
  const {plan,result}=trial,rows=[],reader=new Worker({timeoutMs:3500})
  try{
    for(const b of blocks(path,plan)){
      check(b.index===rows.length&&sha(b)===result.digests[b.index],'block changed')
      const row=by(labels,()=>({first:cell(),later:cell()}))
      for(const p of b.panels)await visit(p.results.active[0],b.index,p.label,reader,row[p.label],plan.config.seed)
      rows.push(row)
    }
  }finally{reader.close()}
  return {parent:trial.evidenceHash,source:source(),rows,panels:total(rows),rowsHash:sha(rows)}
}

export function validate(r,trial){
  check(sha(r.source)===sha(source())&&r.parent===trial.evidenceHash&&r.rows.length===24&&
    sha(r.rows)===r.rowsHash&&sha(total(r.rows))===sha(r.panels),'changed recovery evidence')
  const count=x=>Number.isSafeInteger(x)&&x>=0
  for(const row of r.rows){
    check(sha(row.Abrupt.first)===sha(row.Gradual.first),'inconsistent shared prefix')
    for(const l of labels)for(const k of ['first','later']){
      const t=row[l][k],z=t.byPhase
      const add=(field,filter=()=>true)=>sum(classes.filter(filter).map(c=>z[c][field]))
      check([t.turns,t.opportunities,t.alerts,t.hits,t.instant,t.instantHits].every(v=>count(v)&&v<=t.turns)&&
        t.turns>0&&t.alerts===add('chosen')&&t.instant===add('instant')&&
        t.hits===add('chosen',switched)&&t.instantHits===add('instant',switched)&&
        Math.max(t.hits,t.instantHits)<=t.opportunities&&t.opportunities<=add('live',switched)&&
        add('live')<=8*t.turns,'inconsistent alert counts')
      for(const c of classes){
        const u=z[c]
        check(Object.keys(counts()).every(f=>count(u[f])&&u[f]<=u.live)&&u.heldOnly<=u.chosen&&
          u.instantOnly<=u.instant&&u.chosen-u.heldOnly===u.instant-u.instantOnly&&
          u.chosen+u.instantOnly<=u.live,'invalid target counts')
        if(l==='Stable'&&c!=='steady'||k==='first'&&!['before','steady'].includes(c)||
           l!=='Return'&&(c.startsWith('reset')||c==='repeat')||l!=='Gradual'&&c==='old')
          check(!u.live,'strategy leaked across conditions')
      }
    }
  }
  check(sum(labels.map(k=>r.panels[k].first.turns+r.panels[k].later.turns))===
    trial.result.scores.timing.active.trace.pre,'incomplete preflop audit')
}
if(resolve(process.argv[1]??'')===import.meta.filename){
  const [op,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&(op==='check'?!folder:['write','verify'].includes(op)&&name(folder)),'check|write NAME|verify NAME')
  const trial=read(join(root,'reports/wpk9-selective-match.json'))
  const {validate:checkTrial}=await import('./report.mjs')
  checkTrial(trial)
  const r=op==='check'?read(out):await compute(join(root,'.local/wpk2',folder),trial)
  validate(r,trial)
  if(op==='write')freeze(out,r)
  check(sha(r)===sha(read(out)),'changed recovery record')
  console.log('PASS V7 preflop target accuracy and recovery windows',sha(r))
}
