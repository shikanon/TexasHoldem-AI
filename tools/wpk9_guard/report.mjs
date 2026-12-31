// Aggregate evidence. A clean checkout can check it without the private ledgers.
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {read,root,sha,freeze,hashFile,check,name,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {schedules,contrasts} from './trial.mjs'
import {validate as driftCheck} from './diagnose.mjs'

const all=['active','v2','v4'],fields={all:80000,multi:80000,post:36000,postMulti:36000,stable:20000}
const target=join(root,'reports/wpk9-guard-match.json')
const driftFile=join(root,'reports/wpk9-guard-drift.json')
const sources=['tools/wpk9_guard/replay.mjs','tools/wpk9_guard/report.mjs','tools/wpk9_v2/runouts.cpp',
  'tools/wpk9_v2/runouts.mjs','tests/wpk2_guard_audit.py','tests/wpk2_context_audit.py',
  'tests/wpk2_recalibrated_audit.py','tests/wpk2_hybrid_audit.py']
const digest=path=>hashFile(join(root,path))
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
function paired(x,expected,adjust=false){
  check(x.diffs.length===40&&x.diffs.every(Number.isFinite)&&near(x.mean,expected),'unpaired contrast')
  for(const k of adjust?[1,2]:[1]){
    const e=blockMean(x.diffs,critical(39,.025/k))
    const actual=k===1?x:x.simultaneous95
    check(Object.keys(e).every(f=>near(e[f],actual[f])),'interval mismatch')
  }
  if(x.wins!==undefined)check(x.wins===x.diffs.filter(v=>v>0).length&&
    x.losses===x.diffs.filter(v=>v<0).length&&x.wins+x.losses+x.ties===40,'signs')
}
function metric(m,n,primary=false){
  for(const k of all){
    const a=m.arms[k]
    check(a.hands===n&&a.included<=n&&a.included>=0&&near(a.bb100,100*a.chips/(6*n)),'rate')
    if(k!=='active')paired(m.delta[k],a.bb100-m.arms.active.bb100,primary&&k==='v4')
  }
}
export function validate(r){
  const {plan:p,result:m,audit:a,replay:x}=r,s=m.scores,c=p.config
  check(r.format==='wpk9-guard-1'&&c.seed===78113473&&c.blocks===40&&c.hands===500&&
    c.budget_ms===2400&&c.balance==='carry'&&c.depth_bb===100&&c.lineups.join()===Object.keys(schedules).join()&&
    c.room_ids.join()==='0'&&c.phase==='holdout'&&c.switch_at===200&&Object.keys(c.arms).join()===all.join()&&
    sha(p.extension.schedules)===sha(schedules)&&!p.extension.eligibleForPromotion,'changed protocol')
  for(const path of sources)check(digest(path)===r.sources[path],'changed evidence '+path)
  for(const [path,h] of Object.entries({...p.inputs.sources,...p.extension.code}))
    if(!path.startsWith('build/'))check(digest(path)===h,'changed experiment file '+path)
  const drift=read(driftFile)
  check(r.driftHash===hashFile(driftFile)&&drift.candidatePlan===sha(p)&&drift.controlsHash===m.controlsHash&&
    drift.controlsPlan===m.controlsPlan,'different projection')
  driftCheck(drift)
  check(sha(p)===m.planHash&&a.planHash===m.planHash&&a.controlsHash===m.controlsHash&&
    a.verified===240000&&m.verified===a.verified&&a.deals===20000&&a.overlap===0&&
    sum(Object.values(a.prior))===113760&&a.matchedPrefixHands===24000&&a.pairedChecks===16&&a.panelChecks===46&&
    m.digests.length===40&&new Set(m.digests).size===40,'incomplete ledger')
  check(x.resultHash===sha(m)&&x.script===r.sources['tools/wpk9_guard/replay.mjs']&&x.boards>x.integrations&&
    x.integrations>0,'bad runout data')
  for(const [key,n] of Object.entries(fields)){
    metric(s[key],n,key==='multi'||key==='post')
    const z=x.conditional[key]
    for(const id of ['v2','v4']){
      paired(z.delta[id],z.arms[id].bb100-z.arms.active.bb100)
      if(key==='multi'||key==='postMulti'){
        const parts=a.contributions[key]
        for(const pair of [['three','fourPlus'],['opportunity','noOpportunity']]){
          const [u,v]=pair.map(t=>parts[t])
          const whole=s[key].arms[id]
          check(u.arms[id].chips+v.arms[id].chips===whole.chips&&
            u.arms[id].count+v.arms[id].count===whole.included,'multiway partition mismatch')
          for(const section of [u,v])paired(section.delta[id],section.arms[id].bb100-section.arms.active.bb100)
        }
      }
    }
  }
  const lengths={early:50,mid:100,late:150}
  for(const [key,n] of Object.entries(lengths))metric(s.windows[key],120*n)
  for(const [label,v] of Object.entries(m.guard)){
    const p=s.panels[label]
    metric(p.all,20000);metric(p.multi,20000)
    if(label!=='Stable'){
      metric(p.post,12000);metric(p.postMulti,12000)
      for(const [key,n] of Object.entries(lengths))metric(p.windows[key],40*n)
    }
    check(v.distinct+v.same===40&&v.distinct===a.firstChange[label].distinct&&
      v.sharedHands===a.firstChange[label].sharedHands,'invalid first change')
    const z=v.stages.multi
    check(z.attempted>=z.accepted&&z.accepted>=z.moved&&z.moved>=v.distinct,'invalid gate events')
  }
  for(const key of ['post','postMulti',...Object.keys(lengths)])for(const id of ['v2','v4']){
    const panel=l=>(s.panels[l][key]??s.panels[l].windows[key]).delta[id]
    const d=a.speed[key][id]
    paired(d,panel('Gradual').mean-panel('Abrupt').mean)
    check(d.diffs.every((v,i)=>near(v,panel('Gradual').diffs[i]-panel('Abrupt').diffs[i])),'speed pairing')
  }
  const {first,later}=x.effect
  check(first.hands===sum(Object.values(m.guard).map(t=>t.distinct))&&
    later.hands+first.hands+sum(Object.values(m.guard).map(t=>t.sharedHands))===80000,'effect counts')
  for(const [k,record] of [['observed',s.all.delta.v4],['conditional',x.conditional.all.delta.v4]]){
    for(const leg of [first,later])paired(leg[k],leg[k].mean)
    check(record.diffs.every((v,i)=>near(v,first[k].diffs[i]+later[k].diffs[i])),'path effect mismatch')
  }
  for(const id of all){
    const t=s.timing[id],u=t.trace
    check(t.decisions===u.decisions&&u.pre+u.post===t.decisions&&t.p99Ms<=t.maxMs&&
      sum(t.account.netChips)===-t.account.tableFeeChips,'timing or fee mismatch')
    if(id==='v4')for(const key of ['attempted','accepted','errors','moved'])
      check(u[key]===sum(Object.values(m.guard).map(x=>x.stages.multi[key])),'event count mismatch')
  }
  check(sha(m.assessment)===sha(contrasts(structuredClone(s)))&&!m.assessment.changedDefault,'verdict')
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [op,folder]=process.argv.slice(2)
  check(op==='check'||(['write','verify'].includes(op)&&name(folder)),'write|verify NAME or check')
  let record
  if(op==='check')record=read(target)
  else{
    const path=join(root,'.local/wpk2',folder)
    const get=k=>read(join(path,k+'.json'))
    record={format:'wpk9-guard-1',sources:Object.fromEntries(sources.map(k=>[k,digest(k)])),
      driftHash:hashFile(driftFile),plan:get('plan'),result:get('result'),audit:get('audit'),replay:get('replay')}
  }
  validate(record)
  if(op==='write')freeze(target,record)
  check(sha(record)===sha(read(target)),'frozen report differs')
  console.log('PASS V4 matched speed, sources, repricing, first actions, two primary intervals and audit',sha(record))
}
