// Public aggregate checks require neither private ledgers nor native binaries.
// "verify" also compares against the original trial and independent audit files.
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {root,read,freeze,hashFile,sha,check,sum,name} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {schedules,profiles,contrasts} from './trial.mjs'
import {validate as development} from './ablation.mjs'
import {derive} from './choose.mjs'

const target=join(root,'reports/wpk9-selective-match.json'),dir='tools/wpk9_selective/'
const proof='reports/wpk9-selective-ablation.json',prior='reports/wpk9-focus-match.json'
const files=[proof,prior,dir+'ablation.mjs',dir+'choose.mjs',dir+'report.mjs',
  ...['selective','focus','response','guard','context','recalibrated','hybrid'].map(k=>'tests/wpk2_'+k+'_audit.py')]
const digest=k=>hashFile(join(root,k))
const sources=()=>Object.fromEntries(files.map(k=>[k,digest(k)]))
const previous=read(join(root,prior)),dev=read(join(root,proof))
development(dev)
const model=read(join(root,dir,'model.json'))
check(equal(derive(dev),model)&&dev.selected===(model.eligible?model.mode:null),'wrong development selection')

const labels=Object.keys(schedules),arms=['active','v5','v7'],challengers=arms.slice(1),N=24
const periods=['early','mid','late'],spans={all:500,multi:500,post:300,postMulti:300,early:50,mid:100,late:150}
const get=(s,k)=>s[k]??s.windows[k]
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
const count=x=>Number.isSafeInteger(x)&&x>=0
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const rate=(chips,n)=>n?100*chips/(6*n):null
const interval=critical(N-1,.025),joint=critical(N-1,.0125)

function provenance({format,plan:p,result:m,audit:a,sources:files}){
  const e=p.extension,old=previous.plan
  const {active,v5,v6}=old.config.arms
  const config={...old.config,seed:104862719,jobs:6,arms:{active,v5,v7:v6}}
  check(format==='wpk9-selective-1'&&e.stage==='selective'&&e.eligibleForPromotion===false&&
    equal(e.schedules,schedules)&&equal(e.profiles,profiles)&&equal(e.controls,['active','v5'])&&
    equal(e.candidates,['v7'])&&equal(e.windows,old.extension.windows)&&equal(p.config,config)&&
    equal(Object.keys(p.config.arms),arms)&&equal(files,sources()),'protocol or source drift')
  const expected={...old.extension.code}
  for(const k of ['trial.mjs','opponents.mjs'])delete expected['tools/wpk9_focus/'+k]
  for(const k of ['trial.mjs','opponents.mjs','layers.mjs','controller.mjs','model.json'])expected[dir+k]=digest(dir+k)
  check(equal(e.code,expected)&&equal(p.inputs,old.inputs),'worker, source or training inputs differ')
  // Recover the control plan locked before the final policy was selected.
  const base=structuredClone(p),code=base.extension.code
  delete base.config.arms.v7
  delete base.inputs.sources['build/wpk2_focus']
  delete code['build/wpk2_focus']
  for(const k of ['controller.mjs','model.json','tail.mjs','worker.cpp'])delete code['tools/wpk9_focus/'+k]
  for(const k of ['layers.mjs','controller.mjs','model.json'])delete code[dir+k]
  check(sha(base)===m.controlsPlan,'different control inputs')
  for(const inputs of [p.inputs.sources,e.code])for(const [k,h] of Object.entries(inputs))
    check(hash(h)&&(k.startsWith('build/')||digest(k)===h),'changed input '+k)
  check(sha(p)===m.planHash&&m.planHash===a.planHash&&hash(m.controlsHash)&&m.controlsHash===a.controlsHash&&
    m.verified===144000&&a.verified===m.verified&&a.deals===12000&&a.overlap===0&&
    equal(a.prior,{...previous.audit.prior,FocusExam1:12000,SelectiveSmoke1:25})&&sum(Object.values(a.prior))===157835&&
    a.pairedChecks===16&&a.panelChecks===46&&a.matchedPrefixHands===14400&&
    m.digests.length===N&&new Set(m.digests).size===N&&m.digests.every(hash),'incomplete audit')
}

// Every difference comes from an integer chip count on a fixed denominator.
function paired(x,n,expected,primary=false){
  const d=x.diffs
  check(d.length===N&&d.every((v,i)=>Number.isFinite(v)&&near(v,rate(Math.round(v*6*n/100),n))&&
    (!expected||near(v,expected(i))))&&Object.hasOwn(x,'simultaneous95')===primary,'unpaired blocks')
  for(const [actual,t] of [[x,interval],...(primary?[[x.simultaneous95,joint]]:[])]){
    const ref=blockMean(d,t)
    check(Object.keys(ref).every(k=>near(ref[k],actual[k])),'wrong interval')
  }
  const total=sum(d)
  check(x.wins===d.filter(v=>v>0).length&&x.losses===d.filter(v=>v<0).length&&
    x.ties===d.filter(v=>!v).length&&near(x.leaveOneOut.min,(total-Math.max(...d))/(N-1))&&
    near(x.leaveOneOut.max,(total-Math.min(...d))/(N-1)),'block diagnostics')
}
const component=(z,hands)=>count(z.count)&&Number.isSafeInteger(z.chips)&&near(z.bb100,rate(z.chips,hands))
function metric(m,n,groups,multi,primary=false){
  const hands=N*n
  check(m.blocks===N&&equal(Object.keys(m.arms),arms)&&equal(Object.keys(m.delta),challengers),'wrong arms')
  for(const z of Object.values(m.arms))
    check(z.hands===hands&&z.sessions===N*groups&&count(z.included)&&z.included<=hands&&(multi||z.included===hands)&&
      Number.isSafeInteger(z.chips)&&near(z.bb100,rate(z.chips,hands))&&near(z.perIncluded100,rate(z.chips,z.included)),
      'hand or chip totals')
  for(const id of challengers){
    const d=m.delta[id],a=m.arms.active,v=m.arms[id]
    paired(d,n,null,primary&&id==='v7')
    check(near(d.mean,v.bb100-a.bb100),'delta inconsistent with chip totals')
    if(multi){
      const {both:b,candidateOnly:x,baselineOnly:y}=d.overlap
      check(b.count+x.count===v.included&&b.count+y.count===a.included&&b.count+x.count+y.count<=hands&&
        b.chips+x.chips+y.chips===v.chips-a.chips&&[b,x,y].every(z=>component(z,hands)),'multiway overlap')
    }
  }
}
function partitions(m,parts){
  const hands=m.arms.active.hands
  for(const [u,v] of [[parts.three,parts.fourPlus],[parts.opportunity,parts.noOpportunity]]){
    for(const id of arms){
      const a=m.arms[id],x=u.arms[id],y=v.arms[id]
      check(x.count+y.count===a.included&&x.chips+y.chips===a.chips&&
        component(x,hands)&&component(y,hands),'multiway partition')
    }
    for(const id of challengers){
      for(const p of [u,v]){
        paired(p.delta[id],hands/N)
        check(near(p.delta[id].mean,p.arms[id].bb100-p.arms.active.bb100),'partition mean')
      }
      check(m.delta[id].diffs.every((d,i)=>near(d,u.delta[id].diffs[i]+v.delta[id].diffs[i])),'partition pairing')
    }
  }
}
function scores(s,a){
  for(const [k,n] of Object.entries(spans)){
    const multi=k==='multi'||k==='postMulti',all=k==='all'||k==='multi'
    const pool=get(s,k),panels=labels.slice(0,all?4:3).map(l=>get(s.panels[l],k))
    metric(pool,n*panels.length,panels.length,multi,k==='post'||k==='multi')
    for(const p of panels)metric(p,n,1,multi)
    for(const id of arms)for(const f of ['chips','included'])
      check(pool.arms[id][f]===sum(panels.map(x=>x.arms[id][f])),'panel totals')
    for(const id of challengers){
      const d=panels.map(x=>x.delta[id].diffs)
      check(pool.delta[id].diffs.every((v,i)=>near(v*d.length,sum(d.map(x=>x[i])))),'panel pairing')
      if(!all)paired(a.speed[k][id],n,i=>d[1][i]-d[0][i])
    }
    if(multi)partitions(pool,a.contributions[k])
  }
  check(equal(s.stable,s.panels.Stable.all),'wrong stable comparison')
  for(const k of [...Object.keys(spans),'stable']){
    const m=get(s,k)
    paired(a.v7MinusV5[k],m.arms.active.hands/N,i=>m.delta.v7.diffs[i]-m.delta.v5.diffs[i])
  }
  for(const pool of [s,...labels.slice(0,3).map(l=>s.panels[l])]){
    const windows=periods.map(k=>pool.windows[k])
    for(const id of arms)check(pool.post.arms[id].chips===sum(windows.map(w=>w.arms[id].chips)),
      'incomplete post windows')
    for(const id of challengers)check(pool.post.delta[id].diffs.every((v,i)=>near(v*300,
      sum(windows.map((w,j)=>w.delta[id].diffs[i]*spans[periods[j]])))),'unpaired post windows')
  }
  // The independently aligned observations cannot be recovered from fixed-window totals.
  for(const [key,n] of [['first50',150],['next200',600]])for(const id of challengers)
    for(const suffix of ['','Multi'])paired(a.relative[key+suffix][id],n)
}

function disagreement(x){
  check([x.same,x.distinct,x.sharedHands,...Object.values(x.first)].every(count)&&
    x.distinct+x.same===N&&x.sharedHands>=x.same*500&&x.sharedHands<=N*500-x.distinct&&
    sum(Object.values(x.first))===3*x.distinct,'first disagreement')
  for(const re of [/^(pre|flop|turn|river)$/, /^live[2-9]$/, /^[frcx]_[frcx]$/])
    check(sum(Object.entries(x.first).filter(([k])=>re.test(k)).map(([,v])=>v))===x.distinct,'first event groups')
}
function response(s,id,panels,events){
  const trace=s.timing[id].trace
  const keys=['decisions','attempted','priced','accepted','moved','errors','signal','quality','mix','edge']
  const rows=labels.map(l=>{
    const {stages,...first}=panels[l]
    disagreement(first)
    check(equal(first,events[l]),'different first change')
    for(const x of Object.values(stages))check(keys.slice(0,6).every(k=>count(x[k]))&&x.decisions>=x.attempted&&
      x.attempted>=x.errors+x.accepted&&x.accepted>=x.moved&&Number.isFinite(x.edge)&&
      (id==='v7'?x.priced<=x.attempted:x.priced===0)&&
      ['signal','quality','mix'].every(k=>Number.isFinite(x[k])&&x[k]>=0&&x[k]<=x.decisions),'stage counts')
    if(id==='v7')check(!stages.pre.priced&&stages.post.priced>=stages.post.accepted&&
      stages.post.priced===stages.multi.priced&&stages.post.accepted===stages.multi.accepted,
      'V7 only reprices multiway postflop')
    for(const k of keys)check(near(stages.pre[k]+stages.post[k],
      sum(['before',...periods].map(t=>stages[t][k]))),'stage totals')
    check(stages.multi.decisions<=stages.post.decisions&&stages.pre.moved+stages.post.moved>=first.distinct,
      'inconsistent response events')
    return stages
  })
  check(equal(rows[0].before,rows[1].before),'different shared prefix')
  for(const k of keys)check(near(trace[k],sum(rows.map(x=>x.pre[k]+x.post[k]))),'trace totals')
  for(const k of ['pre','post'])check(trace[k]===sum(rows.map(x=>x[k].decisions)),'street timing')
  check(sum(rows.map(x=>x.multi.decisions))===s.multiTiming[id].decisions&&
    sum(rows.slice(0,3).flatMap(x=>periods.map(k=>x[k].decisions)))===s.postTiming[id].decisions,
    'decision slice timing')
}
function timing(s,a,id){
  const t=s.timing[id],u=t.trace,b=t.account
  for(const v of [t,s.multiTiming[id],s.postTiming[id]]){
    const ms=[v.p50Ms,v.p95Ms,v.p99Ms,v.maxMs]
    check([v.decisions,v.overBudget,v.atLeast3000Ms].every(count)&&v.decisions<=t.decisions&&
      v.atLeast3000Ms<=v.overBudget&&v.overBudget<=v.decisions&&v.maxMs<=t.maxMs&&
      !!v.overBudget===(v.maxMs>2400)&&!!v.atLeast3000Ms===(v.maxMs>=3000)&&
      ms.every((x,i)=>Number.isFinite(x)&&x>=(ms[i-1]??0)),'latency')
  }
  check([t.limited,t.fallbacks,t.timeouts].every(x=>count(x)&&x<=t.decisions)&&
    t.decisions===u.decisions&&u.pre+u.post===t.decisions&&b.netChips.length===9&&
    b.netChips[0]===s.all.arms[id].chips&&sum(b.netChips)===-b.tableFeeChips&&
    b.flopLive.length===10&&sum(b.flopLive)===s.all.arms[id].hands&&
    sum(b.flopLive.slice(3))===s.multi.arms[id].included&&
    b.multiwayHandsWithDecision===a.contributions.multi.opportunity.arms[id].count,'timing or settlement')
}
export function validate(record){
  const {plan:p,result:m,audit:a}=record,s=m.scores
  provenance(record)
  scores(s,a)
  for(const id of arms)timing(s,a,id)
  response(s,'v5',m.response,a.responseChange)
  response(s,'v7',m.selective,a.firstChange)
  for(const l of labels)disagreement(a.firstVsV5[l])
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
    r={format:'wpk9-selective-1',sources:sources(),plan,result,audit,evidenceHash:sha([plan,result,audit])}
  }
  validate(r)
  if(op==='write')freeze(target,r)
  check(sha(r)===sha(read(target)),'frozen report differs')
  console.log('PASS V7 policy, three-arm audit, paired comparisons, stages and timing',sha(r))
}
