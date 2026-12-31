// Package only aggregate statistics. No actions, identities, decks or private
// cards. Check mode also runs without the untracked development/trial cache.
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {read,freeze,check,root,sha,hashFile,name,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const arms=['active','full','v1','v2','v3'],players=arms.slice(2)
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const file=join(root,'reports/wpk9-context-match.json')
const external=join(root,'reports/wpk9-context-external.json')
const digest=path=>hashFile(join(root,path))
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-8
const evidenceSources=['tools/wpk9_context/forecast.mjs','tools/wpk9_context/report.mjs',
  'tools/wpk9_context/runouts.mjs','tools/wpk9_v2/runouts.mjs','tools/wpk9_v2/runouts.cpp',
  'tests/wpk2_context_audit.py','tests/wpk2_hybrid_audit.py','tests/wpk2_recalibrated_audit.py']
export function assess(scores){
  return by(players,k=>{
    const {limited,fallbacks,timeouts,atLeast3000Ms}=scores.timing[k]
    const positive=key=>{const v=scores[key].delta[k].simultaneous95.lower;return Number.isFinite(v)&&v>0}
    const holds=key=>{const v=scores[key].delta[k].mean;return Number.isFinite(v)&&v>=0}
    const conditions={
      post:positive('post'),multi:positive('multi'),all:holds('all'),stable:holds('stable'),
      runtime:limited===0&&fallbacks===0&&timeouts===0&&atLeast3000Ms===0
    }
    return {conditions,passed:Object.values(conditions).every(Boolean)}
  })
}
// Both candidates are evaluated against the same active arm within each
// block. Take the differences before estimating uncertainty.
export function step(m,from,to){
  const x=m.delta[to].diffs.map((v,i)=>v-m.delta[from].diffs[i])
  check(x.length===64&&x.every(Number.isFinite),'unpaired step')
  return {...blockMean(x,critical(x.length-1,.025)),wins:x.filter(v=>v>0).length,
    losses:x.filter(v=>v<0).length,ties:x.filter(v=>v===0).length}
}
function increments({main,matched}){
  const s=main.scores,b=matched.scores
  const metrics={all:s.all,multi:s.multi,post:s.post,postMulti:s.postMulti,stable:s.stable,
    matched:b.post,matchedMulti:b.postMulti}
  return by(Object.keys(metrics),k=>({v2MinusV1:step(metrics[k],'v1','v2'),
    v3MinusV2:step(metrics[k],'v2','v3')}))
}
function make(folder){
  const d=join(root,'.local/wpk2',folder),get=k=>read(join(d,k+'.json'))
  const main=get('result'),matched=get('matched/result'),plan=get('plan')
  const forecast=get('forecast'),controls=get('controls/plan')
  const audit=get('audit'),runouts=get('runouts/result')
  check(sha(get('matched/plan'))===matched.planHash&&matched.design.controls===sha(controls),'matched manifest')
  check(matched.sourceHash===forecast.controlsHash,'control trajectories differ')
  const promotion={eligibleForPromotion:false,changedDefault:false,criteria:assess(main.scores)}
  return {format:'wpk9-context-v1',scripts:by(evidenceSources,digest),
    externalHash:hashFile(external),plan,main,matched,runouts,forecast,audit,promotion,
    increments:increments({main,matched})}
}
function verifyDelta(d,expected,adjust){
  check(d.diffs.length===64&&d.diffs.every(Number.isFinite)&&near(d.mean,expected),'contrast mean or length')
  const signs=d.diffs.filter(v=>v>0).length
  check(d.wins===signs&&d.losses===d.diffs.filter(v=>v<0).length,'sign count')
  for(const [actual,tests] of [[d,1],...(adjust?[[d.simultaneous95,6]]:[])]){
    const v=blockMean(d.diffs,critical(63,.025/tests))
    for(const k of ['lower','upper','mean','se'])check(actual[k]===v[k]||near(actual[k],v[k]),'wrong interval')
  }
}
function metric(m,hands,ids,primary=false){
  for(const id of ids){
    const a=m.arms[id]
    check(a.hands===hands&&Number.isInteger(a.included)&&a.included<=hands&&a.included>=0&&
      near(a.chips*100/(6*hands),a.bb100),'normalization '+id)
    if(id!=='active'){
      const delta=m.delta[id]
      verifyDelta(delta,a.bb100-m.arms.active.bb100,primary&&players.includes(id))
      if(delta.overlap){
        const {both,candidateOnly,baselineOnly}=delta.overlap
        check(both.count+candidateOnly.count===a.included&&both.count+baselineOnly.count===m.arms.active.included&&
          near(both.bb100+candidateOnly.bb100+baselineOnly.bb100,delta.mean),'multiway membership')
      }
    }
  }
  verifyDelta(m.v3MinusV2,m.arms.v3.bb100-m.arms.v2.bb100,false)
  check(m.v3MinusV2.diffs.every((v,i)=>near(v,m.delta.v3.diffs[i]-m.delta.v2.diffs[i])),
    'unpaired V3 treatment')
}
export function validate(report){
  const {plan,main,matched,forecast,runouts,audit,promotion}=report
  const c=plan.config
  check(report.format==='wpk9-context-v1'&&sha(plan)===main.planHash&&c.seed===67005893&&
    c.blocks===64&&c.hands===500&&c.switch_at===200&&c.balance==='carry'&&c.phase==='holdout'&&
    c.lineups.join()==='Abrupt,Stagger,Return,Stable'&&c.room_ids.join()==='0'&&c.rotations===1&&
    Object.keys(c.arms).join()===arms.join()&&c.budget_ms===2400,'protocol mismatch')
  check(report.externalHash===hashFile(external)&&sha(report.scripts)===sha(by(evidenceSources,digest)),'source drift')
  for(const [path,h] of Object.entries({...plan.inputs.sources,...matched.design.code,...plan.extension.code})){
    if(!path.startsWith('build/'))check(digest(path)===h,'changed input '+path)
  }
  check(matched.design.parent===main.planHash&&matched.newContinuationHands===57600&&
    matched.handsPerArm===19200&&forecast.blocks===64&&forecast.planHash===matched.design.controls&&
    forecast.controlsHash===matched.sourceHash&&forecast.script===hashFile(join(import.meta.dirname,'forecast.mjs')),
    'intervention mismatch')
  for(const [id,n,checks] of [['main',640000,40],['matched',128000,20]]){
    const a=audit[id],s=report[id]
    check(a.verified===n&&s.verified===n&&a.overlap===0&&a.deals===32000&&s.digests.length===64&&
      new Set(s.digests).size===64&&a.pairedChecks===checks&&a.planHash===s.planHash,'incomplete audit '+id)
    for(const key of id==='main'?['multi','postMulti']:['postMulti']){
      const m=s.scores[key],parts=a.contributions[key]
      for(const [k,arm] of Object.entries(m.arms)){
        for(const [x,y] of [['three','fourPlus'],['opportunity','noOpportunity']]){
          const u=parts[x].arms[k],v=parts[y].arms[k]
          check(u.count+v.count===arm.included&&u.chips+v.chips===arm.chips&&
            near(u.bb100+v.bb100,arm.bb100),'multiway partition')
          if(k==='active')continue
          for(const part of [parts[x],parts[y]])
            verifyDelta(part.delta[k],part.arms[k].bb100-part.arms.active.bb100,false)
          check(m.delta[k].diffs.every((v,i)=>near(v,parts[x].delta[k].diffs[i]+parts[y].delta[k].diffs[i])),
            'paired partition mismatch')
        }
        if(key==='multi')check(parts.opportunity.arms[k].count===s.scores.timing[k].account.multiwayHandsWithDecision,
          'multiway decision count')
      }
    }
  }
  check(audit.matched.matchedPrefixHands===38400&&runouts.mainHash===sha(main)&&
    runouts.records===sha(main.digests)&&runouts.verified===main.verified&&runouts.design.planHash===main.planHash,
    'conditional diagnostic mismatch')
  const s=main.scores
  check(sha(report.increments)===sha(increments(report)),'incremental summary mismatch')
  for(const [k,rows] of Object.entries(forecast.scores)){
    for(const field of ['first','post','multi']){
      const f=rows[field]
      check(Number.isSafeInteger(f.n)&&f.n>0&&f.nonemptyBlocks>0&&f.nonemptyBlocks<=64&&
        [f.shared,f.personal,f.sharedRaise,f.personalRaise].every(x=>Number.isFinite(x)&&x>=0)&&
        f.trust>=0&&f.trust<=1,'bad forecast '+k+' '+field)
    }
    check(rows.multi.n<=rows.post.n,'invalid multi forecast')
  }
  for(const [k,n] of Object.entries({all:128000,multi:128000,post:57600,postMulti:57600,stable:32000})){
    metric(s[k],n,arms,k==='post'||k==='multi')
    const r=runouts.scores[k]
    for(const id of arms){
      const a=r.arms[id]
      check(a.hands===n&&a.included===s[k].arms[id].included&&near(a.raw,s[k].arms[id].bb100)&&
        a.runouts===a.locked.pre*278256+a.locked.flop*465+a.locked.turn*30,'runout reconciliation')
      if(id!=='active')verifyDelta(r.delta[id],a.adjusted-r.arms.active.adjusted,false)
    }
  }
  const branchArms=['active',...players]
  for(const k of ['post','postMulti']){
    metric(matched.scores[k],19200,branchArms)
    check(sha(s.panels.Abrupt[k].arms.active)===sha(matched.scores[k].arms.active),'changed branch control')
  }
  for(const [key,h] of Object.entries({early:50,mid:100,late:150})){
    metric(s.windows[key],64*3*h,arms)
    metric(matched.scores.windows[key],64*h,branchArms)
  }
  for(const [name,panel] of Object.entries(s.panels)){
    for(const k of ['all','multi'])metric(panel[k],32000,arms)
    if(name!=='Stable')for(const k of ['post','postMulti'])metric(panel[k],19200,arms)
  }
  for(const id of arms){
    const t=s.timing[id],a=t.account,x=t.trace
    check(t.decisions===x.pre+x.post&&t.decisions>0&&t.p99Ms<=t.maxMs&&
      sum(a.netChips)===-a.tableFeeChips&&sum(a.flopLive.slice(3))===s.multi.arms[id].included,
      'settlement or timing mismatch')
    check((id==='v3')===(x.worlds>0)&&x.replies>=x.reraises&&
      (['v2','v3'].includes(id)===(x.personal>0))&&(players.includes(id)===(x.context>0)),'missing treatments')
  }
  check(!plan.extension.eligibleForPromotion&&!promotion.eligibleForPromotion&&!promotion.changedDefault&&
    sha(assess(s))===sha(promotion.criteria),'unexpected promotion')
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [op,folder]=process.argv.slice(2)
  check(op==='check'||(['write','verify'].includes(op)&&name(folder)),'write|verify NAME or check')
  const r=op==='check'?read(file):make(folder)
  validate(r)
  if(op==='write')freeze(file,r)
  check(sha(read(file))===sha(r),'result changed')
  console.log('PASS independent controls, 64 blocks, 6 protected contrasts, matched restart and conditional runouts',sha(r))
}
