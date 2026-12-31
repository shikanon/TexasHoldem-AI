// node tools/wpk9_hybrid/windows.mjs HybridExam1
// Read a completed main experiment only. No new deals or model decisions.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {root,read,check,name,sha,hashFile,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const labels=['Swaps','Reverse','Wave']
const map=(xs,f)=>Object.fromEntries(xs.map(x=>[x,f(x)]))
const sequence=n=>Array.from({length:n},(_,i)=>i)
const bb=6,threshold=50*bb
const fields=['n','active','candidate','largeN','large','other']
const empty=()=>map(fields,()=>0)
const near=(x,y)=>Math.abs(x-y)<1e-8
function combine(rows){
  const out=empty()
  for(const r of rows)for(const k of fields)out[k]+=r[k]
  return out
}

// A hand enters exactly one bucket per pair. Even when only one policy
// has a large net, BOTH outcomes follow it into that same bucket.
function slice(a,b,cut,lo,hi){
  const r=empty()
  for(let t=cut+lo;t<cut+hi;t++){
    const x=a.history[t][0],y=b.history[t][0]
    const large=Math.max(Math.abs(x),Math.abs(y))>=threshold
    r.n++
    r.active+=x
    r.candidate+=y
    r.largeN+=Number(large)
    r[large?'large':'other']+=y-x
  }
  check(r.n>0&&r.candidate-r.active===r.large+r.other,'invalid split')
  return r
}
function summarize(rows,postN,t){
  const n=rows[0].n
  check(rows.every(r=>r.n===n)&&postN>=n,'unequal block weights')
  const scale=100/(bb*n),totals=combine(rows)
  function delta(v){
    const ci=blockMean(v.map(x=>x*scale),t)
    const net=sum(v)
    return {...ci,netBB:net/bb,postContribution:net*100/(bb*postN*rows.length),
      wins:v.filter(x=>x>0).length,ties:v.filter(x=>x===0).length,losses:v.filter(x=>x<0).length}
  }
  const total=delta(rows.map(r=>r.candidate-r.active))
  const large=delta(rows.map(r=>r.large)),other=delta(rows.map(r=>r.other))
  check(near(total.mean,large.mean+other.mean)&&near(total.postContribution,
    large.postContribution+other.postContribution),'contributions do not add up')
  return {blocks:rows.length,n:totals.n,active:totals.active*100/(bb*totals.n),
    candidate:totals.candidate*100/(bb*totals.n),delta:total,
    large:{n:totals.largeN,...large},other:{n:totals.n-totals.largeN,...other}}
}

// All indices here are relative to the first change. Intervals are
// half-open. The short pilot has only 120 post hands, so its last Wave
// phase is a partial 20-hand spell that still contributes its actual mass.
function windows(length){
  check(length>100,'need at least 101 post-change hands')
  const ranges={first20:[0,20],next30:[20,50],next50:[50,100],remaining:[100,length]}
  const wave=sequence(Math.ceil(length/50)).map(i=>[50*i,Math.min(length,50*(i+1))])
  const groups={firstUp:[0],laterUp:[],down:[]}
  for(let i=1;i<wave.length;i++)groups[i%2?'down':'laterUp'].push(i)
  return {ranges,wave,groups}
}
function measure(block,id,cut,length,spec){
  const result={}
  for(const p of block.panels){
    if(!labels.includes(p.label))continue
    const a=p.results.active[0],b=p.results[id][0]
    const pick=([lo,hi])=>slice(a,b,cut,lo,hi)
    const phases=map(Object.keys(spec.ranges),k=>pick(spec.ranges[k]))
    const post=pick([0,length])
    check(equal(post,combine(Object.values(phases))),'nonadditive time windows')
    result[p.label]={post,...phases}
    if(p.label==='Wave'){
      const shifts=spec.wave.map(pick)
      const groups=map(Object.keys(spec.groups),k=>combine(spec.groups[k].map(i=>shifts[i])))
      check(equal(post,combine(shifts))&&equal(post,combine(Object.values(groups))),
        'nonadditive Wave windows')
      result.shifts=shifts
      result.groups=groups
    }
  }
  result.pooled=map(Object.keys(result.Swaps),k=>combine(labels.map(l=>result[l][k])))
  return result
}
function compare(rows,scores,id,spec,t){
  const result={}
  for(const label of [...labels,'pooled']){
    const keys=Object.keys(rows[0][label]),n=rows[0][label].post.n
    const summary=map(keys,k=>summarize(rows.map(r=>r[label][k]),n,t))
    const saved=label==='pooled'?scores.post:scores.panels[label].post
    const pair=saved.delta[id],total=summary.post
    check(near(total.active,saved.arms.active.bb100)&&near(total.candidate,saved.arms[id].bb100)&&
      total.n===saved.arms[id].hands&&rows.every((r,i)=>{
        const x=r[label].post
        return near((x.candidate-x.active)*100/(bb*x.n),pair.diffs[i])
      }),'different post scores')
    if(label!=='pooled'){
      const original=scores.panels[label]
      check(near(summary.first20.delta.mean,original.first20.delta[id].mean)&&
        near((2*summary.first20.delta.mean+3*summary.next30.delta.mean)/5,
          original.first50.delta[id].mean),'different early scores')
    }
    check(near(sum(Object.keys(spec.ranges).map(k=>summary[k].delta.postContribution)),
      total.delta.mean),'weighted post mismatch')
    result[label]=summary
  }
  const waveN=rows[0].Wave.post.n
  result.Wave.byDirection=map(Object.keys(spec.groups),
    k=>summarize(rows.map(r=>r.groups[k]),waveN,t))
  result.Wave.byPhase=spec.wave.map(([lo,hi],i)=>({from:lo+1,to:hi,
    toStyle:i%2?'nit':'maniac',...summarize(rows.map(r=>r.shifts[i]),waveN,t)}))
  for(const xs of [Object.values(result.Wave.byDirection),result.Wave.byPhase])
    check(near(sum(xs.map(x=>x.delta.postContribution)),result.Wave.post.delta.mean),
      'weighted Wave mismatch')
  return result
}

// The original block validator already enforces the same deck. Compare
// chip states, complete betting actions and all settlements. No card
// values, policy timings or hand-level records enter this report.
function match(block,id){
  const [a,b]=['Swaps','Wave'].map(k=>block.panels.find(p=>p.label===k).results[id][0])
  check(a.rot===b.rot&&a.cards===b.cards&&a.ledger.length===b.ledger.length,'different prefix deals')
  return a.ledger.map((x,i)=>{
    const y=b.ledger[i]
    return x.request.button===y.request.button&&equal(x.request.stack,y.request.stack)&&
      equal(x.request.actions,y.request.actions)&&equal(x.adjustments,y.adjustments)&&
      equal(x.net,y.net)&&x.fee===y.fee
  })
}
function overlap(rows,cut){
  const window=(lo,hi)=>{
    const counts=rows.map(x=>x.slice(lo,hi).filter(Boolean).length)
    return {n:rows.length*(hi-lo),matched:sum(counts),exactBlocks:counts.filter(x=>x===hi-lo).length}
  }
  const common=rows.map(x=>x.indexOf(false)===-1?x.length:x.indexOf(false))
  return {before:window(0,cut),first20:window(cut,cut+20),first50:window(cut,cut+50),
    throughFirst50:window(0,cut+50),contiguousPrefix:{min:Math.min(...common),
      max:Math.max(...common),mean:sum(common)/common.length,matched:sum(common)}}
}

const [folder,...extra]=process.argv.slice(2)
check(name(folder)&&!extra.length,'usage: node tools/wpk9_hybrid/windows.mjs NAME')
const dir=join(root,'.local/wpk2',folder)
check(existsSync(join(dir,'result.json')),'completed experiment required')
const plan=read(join(dir,'plan.json')),saved=read(join(dir,'result.json')),c=plan.config
const ids=Object.keys(c.arms),candidates=ids.filter(id=>id!=='active')
check(c.rotations===1&&c.room_ids.join()==='0'&&c.history==='ledger'&&c.balance==='carry'&&
  c.lineups.length===4&&[...labels,'R'].every(l=>c.lineups.includes(l))&&c.baseline==='active'&&
  c.blocks>1&&saved.planHash===sha(plan)&&saved.digests.length===c.blocks&&
  saved.verified===c.blocks*c.hands*c.lineups.length*ids.length,'unverified main study')
const cut=c.switch_at,length=c.hands-cut,spec=windows(length)
const data=map(candidates,()=>[]),matches=map(ids,()=>[])
for(const b of blocks(dir,plan)){
  check(sha(b)===saved.digests[b.index],'different block digest')
  for(const id of ids)matches[id].push(match(b,id))
  for(const id of candidates)data[id].push(measure(b,id,cut,length,spec))
}
const t=critical(c.blocks-1,.025)
const report={format:'wpk9-hybrid-windows-1',planHash:saved.planHash,
  records:sha(saved.digests),script:hashFile(import.meta.filename),phase:c.phase,
  blocks:c.blocks,hands:c.hands,firstChangedHand:cut+1,postHands:length,
  windows:map(Object.keys(spec.ranges),k=>[spec.ranges[k][0]+1,spec.ranges[k][1]]),
  method:{
    scope:'Exploratory decomposition of existing carry sessions. No new deals. Windows count from the first changed hand inclusive. Outcomes can reflect earlier stack and strategy differences.',
    pairing:'Candidate minus active in BB/100. n counts paired hands. Average panels and repeated phases within deck block first. Two-sided unadjusted 95% t intervals over independent blocks only. Wins, ties and losses count block signs.',
    tails:'large means either policy had absolute hero net of at least 50 BB. Both outcomes go in the same bucket. large.mean and other.mean use the entire window as denominator and sum to delta.mean. These are outcome-defined contributions, not causal effects.',
    contribution:'netBB is the cumulative difference in BB. postContribution divides by the full post-change hand count for that scope in units of BB/100. Contributions add across disjoint windows. Interval bounds do not add.',
    wave:'firstUp is the first turn to maniac. laterUp combines later turns to maniac. down combines turns to nit. All Wave phases carry their actual lengths.',
    prefix:'Swaps vs Wave, same policy and deck. Match requires identical starting stacks, adjustments, button, betting actions, net vectors and fee. exactBlocks match every hand in the named window. contiguousPrefix runs until the first actual divergence. Paired overlap requires both policies to match in that hand.'
  },
  overlap:{byArm:map(ids,id=>overlap(matches[id],cut)),
    paired:map(candidates,id=>overlap(matches[id].map((xs,b)=>xs.map((x,i)=>x&&matches.active[b][i])),cut))},
  results:map(candidates,id=>compare(data[id],saved.scores,id,spec,t))}
process.stdout.write(JSON.stringify(report)+'\n')
