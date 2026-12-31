// Public aggregate only. No trainer checkout, binaries or raw ledgers needed for check.
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {root,read,freeze,hashFile,sha,check,sum,name} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {schedules,profiles,contrasts} from './trial.mjs'

const target=join(root,'reports/wpk9-response-match.json')
const files=['tools/wpk9_response/report.mjs','tests/wpk2_response_audit.py','tests/wpk2_guard_audit.py',
  'tests/wpk2_context_audit.py','tests/wpk2_hybrid_audit.py','tests/wpk2_recalibrated_audit.py']
const digest=k=>hashFile(join(root,k))
const sources=()=>Object.fromEntries(files.map(k=>[k,digest(k)]))
const labels=Object.keys(schedules),arms=['active','v5'],N=24
const spans={all:500,multi:500,post:300,postMulti:300,early:50,mid:100,late:150}
const get=(s,k)=>s[k]??s.windows[k]
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
const count=x=>Number.isSafeInteger(x)&&x>=0
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const rate=(chips,n)=>100*chips/(6*n)
const interval=critical(N-1,.025),joint=critical(N-1,.0125)

function paired(x,expected,primary=false){
  const d=x.diffs
  check(d.length===N&&d.every(Number.isFinite)&&near(x.mean,expected)&&
    Object.hasOwn(x,'simultaneous95')===primary,'contrast mismatch')
  for(const [actual,t] of [[x,interval],...(primary?[[x.simultaneous95,joint]]:[])]){
    const reference=blockMean(d,t)
    check(Object.keys(reference).every(k=>near(reference[k],actual[k])),'wrong interval')
  }
  const total=sum(d)
  check(x.wins===d.filter(v=>v>0).length&&x.losses===d.filter(v=>v<0).length&&
    x.ties===d.filter(v=>!v).length&&near(x.leaveOneOut.min,(total-Math.max(...d))/(N-1))&&
    near(x.leaveOneOut.max,(total-Math.min(...d))/(N-1)),'block diagnostics')
}
function metric(m,n,multi,primary=false){
  check(m.blocks===N&&equal(Object.keys(m.arms),arms)&&equal(Object.keys(m.delta),['v5']),'wrong arms')
  const {active:a,v5:v}=m.arms,d=m.delta.v5
  for(const z of [a,v])check(z.hands===n&&count(z.included)&&z.included<=n&&(multi||z.included===n)&&
    Number.isSafeInteger(z.chips)&&near(z.bb100,rate(z.chips,n)),'hand or chip totals')
  paired(d,v.bb100-a.bb100,primary)
  if(multi){
    const {both:b,candidateOnly:x,baselineOnly:y}=d.overlap
    check(b.count+x.count===v.included&&b.count+y.count===a.included&&
      b.chips+x.chips+y.chips===v.chips-a.chips&&[b,x,y].every(z=>count(z.count)&&
      near(z.bb100,rate(z.chips,n))),'multiway overlap')
  }
}
function partitions(m,parts){
  for(const [u,v] of [[parts.three,parts.fourPlus],[parts.opportunity,parts.noOpportunity]]){
    for(const id of arms){
      const a=m.arms[id],x=u.arms[id],y=v.arms[id]
      check(x.count+y.count===a.included&&x.chips+y.chips===a.chips&&[x,y].every(z=>
        count(z.count)&&near(z.bb100,rate(z.chips,a.hands))),'multiway partition')
    }
    for(const p of [u,v])paired(p.delta.v5,p.arms.v5.bb100-p.arms.active.bb100)
    check(m.delta.v5.diffs.every((d,i)=>near(d,u.delta.v5.diffs[i]+v.delta.v5.diffs[i])),'partition pairing')
  }
}
function response(m,a){
  const trace=m.scores.timing.v5.trace
  const keys=['decisions','attempted','accepted','moved','errors','signal','quality','mix','edge']
  const stages=labels.map(l=>{
    const {stages,...first}=m.response[l]
    check(equal(first,a.firstChange[l])&&first.distinct+first.same===N&&
      first.sharedHands>=first.same*500&&first.sharedHands<=N*500-first.distinct&&
      sum(Object.values(first.first))===3*first.distinct,'first disagreement')
    for(const x of Object.values(stages))check(keys.slice(0,5).every(k=>count(x[k]))&&x.decisions>=x.attempted&&
      x.attempted>=x.errors&&x.attempted>=x.accepted&&x.accepted>=x.moved&&Number.isFinite(x.edge)&&
      ['signal','quality','mix'].every(k=>x[k]>=0&&x[k]<=x.decisions),'stage counts')
    for(const k of keys)check(near(stages.pre[k]+stages.post[k],
      sum(['before','early','mid','late'].map(t=>stages[t][k]))),'stage totals')
    check(stages.multi.decisions<=stages.post.decisions&&stages.pre.moved+stages.post.moved>=first.distinct,
      'inconsistent response events')
    return stages
  })
  for(const k of keys)check(near(trace[k],sum(stages.map(x=>x.pre[k]+x.post[k]))),'trace totals')
  const post=stages.slice(0,3).map(x=>x.early.decisions+x.mid.decisions+x.late.decisions)
  check(sum(stages.map(x=>x.multi.decisions))===m.scores.multiTiming.v5.decisions&&
    sum(post)===m.scores.postTiming.v5.decisions,'decision slice timing')
}
export function validate(record){
  const {format,plan:p,result:m,audit:a}=record,c=p.config,s=m.scores,e=p.extension
  check(format==='wpk9-response-1'&&e.stage==='response'&&e.eligibleForPromotion===false&&
    equal(e.schedules,schedules)&&equal(e.profiles,profiles)&&c.seed===83395147&&c.blocks===N&&
    c.hands===500&&c.phase==='holdout'&&c.history==='ledger'&&c.rotations===1&&c.switch_at===200&&
    c.depth_bb===100&&c.balance==='carry'&&c.budget_ms===2400&&equal(c.room_ids,[0])&&
    equal(c.lineups,labels)&&equal(Object.keys(c.arms),arms)&&c.baseline==='active','wrong protocol')
  check(equal(record.sources,sources())&&['trial.mjs','controller.mjs','model.json'].every(k=>
    hash(e.code['tools/wpk9_response/'+k])),'version drift')
  for(const entries of [p.inputs.sources,e.code])for(const [path,h] of Object.entries(entries))
    check(hash(h)&&!path.includes('..')&&(path.startsWith('build/')||digest(path)===h),'changed input '+path)
  check(sha(p)===m.planHash&&m.planHash===a.planHash&&hash(m.controlsPlan)&&hash(m.controlsHash)&&
    m.controlsHash===a.controlsHash&&m.verified===96000&&a.verified===m.verified&&a.deals===12000&&
    sum(Object.values(a.prior))===133785&&a.overlap===0&&a.pairedChecks===8&&a.panelChecks===23&&
    a.matchedPrefixHands===9600&&m.digests.length===N&&new Set(m.digests).size===N&&
    m.digests.every(hash),'incomplete audit')
  for(const [k,hands] of Object.entries(spans)){
    const multi=['multi','postMulti'].includes(k),all=k==='all'||k==='multi'
    const pool=get(s,k),panels=labels.slice(0,all?4:3).map(l=>get(s.panels[l],k))
    metric(pool,N*hands*panels.length,multi,k==='post'||k==='multi')
    for(const p of panels)metric(p,N*hands,multi)
    for(const id of arms)for(const f of ['chips','included'])
      check(pool.arms[id][f]===sum(panels.map(x=>x.arms[id][f])),'panel totals')
    check(pool.delta.v5.diffs.every((v,i)=>near(v*panels.length,sum(panels.map(x=>x.delta.v5.diffs[i])))),
      'panel pairing')
    if(multi)partitions(pool,a.contributions[k])
    if(!all){
      const [abrupt,gradual]=panels.map(x=>x.delta.v5),d=a.speed[k].v5
      paired(d,gradual.mean-abrupt.mean)
      check(d.diffs.every((v,i)=>near(v,gradual.diffs[i]-abrupt.diffs[i])),'change speed pairing')
    }
  }
  for(const pool of [s,...labels.slice(0,3).map(l=>s.panels[l])]){
    const windows=['early','mid','late'].map(k=>pool.windows[k])
    for(const id of arms)check(pool.post.arms[id].chips===sum(windows.map(w=>w.arms[id].chips)),
      'incomplete post windows')
    check(pool.post.delta.v5.diffs.every((v,i)=>near(v*pool.post.arms.active.hands,
      sum(windows.map(w=>w.delta.v5.diffs[i]*w.arms.active.hands)))),'unpaired post windows')
  }
  check(equal(s.stable,s.panels.Stable.all),'wrong stable comparison')
  for(const id of arms){
    const t=s.timing[id],u=t.trace,b=t.account
    check(t.decisions===u.decisions&&u.pre+u.post===t.decisions&&t.p99Ms<=t.maxMs&&
      b.netChips[0]===s.all.arms[id].chips&&sum(b.netChips)===-b.tableFeeChips&&
      sum(b.flopLive.slice(3))===s.multi.arms[id].included&&
      b.multiwayHandsWithDecision===a.contributions.multi.opportunity.arms[id].count,'timing or settlement')
  }
  response(m,a)
  check(equal(m.assessment,contrasts(structuredClone(s)))&&!m.assessment.changedDefault,'wrong verdict')
  check(record.evidenceHash===sha([p,m,a]),'evidence digest mismatch')
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const [op,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&(op==='check'?!folder:['verify','write'].includes(op)&&name(folder)),'check | write NAME | verify NAME')
  let r
  if(op==='check')r=read(target)
  else{
    const load=k=>read(join(root,'.local/wpk2',folder,k+'.json'))
    const plan=load('plan'),result=load('result'),audit=load('audit')
    check(sha(load('controls/plan'))===result.controlsPlan,'different control plan')
    r={format:'wpk9-response-1',sources:sources(),plan,result,audit,evidenceHash:sha([plan,result,audit])}
  }
  validate(r)
  if(op==='write')freeze(target,r)
  check(sha(r)===sha(read(target)),'frozen report differs')
  console.log('PASS V5 paired performance, two simultaneous limits, four panels, response stages and audit',sha(r))
}
