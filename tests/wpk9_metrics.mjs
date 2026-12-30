// Deterministic toy ledgers. No game engine, downloaded model or disk fixture.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {normalize,sha} from '../tools/wpk9/config.mjs'
import {roster} from '../tools/wpk9/play.mjs'
import {blockPath} from '../tools/wpk9/run.mjs'
import {score,panelScores,bootstrapTail,assess,gates} from '../tools/wpk9/metrics.mjs'

const list=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const near=(x,y)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<1e-9,x+' vs '+y)
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const config=options=>normalize({
  baseline:'base',arms:{base:{kind:'prior'},next:{kind:'blueprint'}},
  lineups:['R'],primary:'R',hands:100,rotations:2,...options
})

// Exercise score's actual chronological slicing and replay validation without
// persisting synthetic ledgers. Restore the built-in binding before returning.
function chronologicalScore(shortened=false) {
  const c=config({blocks:2,hands:205,rotations:1,balance:shortened?'no_rebuy':'carry'})
  const plan={version:'wpk9-1.1',config:c}, stamp=sha(plan), files=new Map(), dir='synthetic-wpk9'
  const record=(b,values)=>{
    const history=list(205,i=>[i%100===0?values[i/100]:0,0,0,60,'BTN','open',2,0,0,1,600,0])
    return {rot:b,chips:sum(values),fees:0,cards:sha(['deck',b]),history,stats:{},
      search:{reasons:{},decisions:100,adopted:100,fallbacks:0,timeouts:0,limited:0},
      times:list(100,i=>(100-i)*1000)}
  }
  for(const [index,values] of [[12,-6,60],[-30,12,-60]].entries()){
    const results={base:[record(index,[0,0,0])],next:[record(index,values)]}
    if(shortened&&index===1) {
      const r=results.next[0]
      r.history.length=99
      r.chips=values[0]
      r.cards=sha(['deck',index,99])
    }
    const data={index,plan:stamp,panels:[{room:0,label:'R',roster:roster(c,'R',index),results}]}
    files.set(blockPath(dir,index),JSON.stringify({hash:sha(data),data}))
  }
  const read=fs.readFileSync
  try {
    fs.readFileSync=(name,...args)=>files.has(name)?files.get(name):read(name,...args)
    syncBuiltinESMExports()
    return score(dir,plan,3)
  } finally {
    fs.readFileSync=read
    syncBuiltinESMExports()
  }
}

{
  // Hundred-hand windows are +2, -1, -5 and +2 BB. The five-hand
  // remainders belong to overall EV but never roll into a new session.
  const report=chronologicalScore(), r=report.panels[0].arms.next
  assert.equal(report.replayed,820)
  assert.equal(report.comparisons,18)
  assert.equal(r.windows,4)
  assert.equal(r.profit100,.5)
  assert.equal(r.median100,.5)
  assert.equal(r.maxDrawdownBB,13)
  near(r.bb100,-200/410)
  assert.equal(r.segments.first50.n,100)
  assert.equal(r.segments.first50.chips,-18)
  assert.equal(r.segments.next50.chips,0)
  assert.equal(r.segments.after100.n,210)
  assert.equal(r.segments.after100.chips,6)
  assert.deepEqual(r.latencyMs,{p50:50,p95:95,p99:99,max:100})
  assert.equal(r.es5,null)
  assert.equal(r.profitDelta95,null)
  const {base,next}=chronologicalScore(true).panels[0].arms
  assert.equal(next.windows,2)
  assert.equal(next.hands,304)
  for(const arm of [base,next]){
    assert.equal(arm.complete,false)
    assert.equal(arm.pairedBlocks,null)
    assert.equal(arm.delta,null)
  }
}

// Each score is net chips in one 100-hand rotation. Construct the minimal
// summaries independently so that we can vary just the paired observations.
function stats(rows,comparisons=12,options={}) {
  const c=config({blocks:rows.length,rotations:rows[0].scores.base.length,...options})
  const totals={}
  for(const id of ['base','next']) {
    const windows=rows.flatMap(x=>x.scores[id]).map(x=>x/6)
    const hands=windows.length*c.hands
    totals[id]={hands,chips:6*sum(windows),ended:0,positive:0,fees:0,direct:0,showdowns:0,won:0,
      split:0,drawdown:0,topup:0,windows,segments:{},search:{decisions:hands,fallbacks:0,timeouts:0},
      times:new Map([[120,hands]]),
      byBlock:rows.map(x=>x.scores[id].filter(v=>v>0).length/c.rotations)}
  }
  return panelScores(c,rows,totals,comparisons)
}

{
  // Three independent blocks, two highly correlated rotations per block.
  // Pairs gain 1, 3, 5 BB/100 despite large common swings of the two arms.
  const rows=[[600,-120],[-360,-240],[0,0]].map((base,block)=>({
    block,scores:{base,next:base.map(x=>x+6*(1+2*block))}
  }))
  const r=stats(rows).next
  assert.deepEqual(r.pairedBlocks,[1,3,5])
  assert.equal(r.positiveBlocks,3)
  near(r.profitDelta95.mean,1/3)
  near(r.profitDelta95.se,1/3)
  // For two degrees of freedom F(t)=(1+t/sqrt(2+t*t))/2.
  const critical=p=>(1-2*p)/Math.sqrt(2*p*(1-p))
  for(const [estimate,p] of [[r.delta95,.025],[r.delta,.05/12]]){
    near(estimate.mean,3)
    near(estimate.se,2/Math.sqrt(3))
    near(estimate.lower,3-critical(p)*2/Math.sqrt(3))
    near(estimate.upper,3+critical(p)*2/Math.sqrt(3))
  }
  const repeat=rows.map(({block,scores})=>({block,scores:{
    base:Array(9).fill(sum(scores.base)/2),next:Array(9).fill(sum(scores.next)/2)
  }}))
  assert.deepEqual(stats(repeat).next.delta,r.delta)
  assert.equal(stats(rows.slice(0,1)).next.delta95.lower,null)
  for(const {scores} of rows)scores.next=scores.base.map(x=>x+6)
  assert.equal(stats(rows).next.delta.lower,null)
}

{
  // 41 blocks × 2 rotations = 82 windows. The bottom 5% is exactly
  // four full losses plus a tenth of a fifth loss, ranked separately.
  const rows=list(41,block=>({block,scores:{base:[24,24],next:[24,24]}}))
  function losses(id,start,values) {
    values.forEach((v,i)=>{rows[start+(i>>1)].scores[id][i%2]=-6*v})
  }
  losses('base',0,[10,8,6,4,2])
  losses('next',20,[12,9,8,5,3])
  const {base,next}=stats(rows)
  near(base.es5,28.2/4.1)
  near(next.es5,34.3/4.1)
  near(next.tailChange.mean,6.1/4.1)
  near(next.bootstrap.point,6.1/4.1)
  // Each leave-one-block-out sample has a four-window tail. Dropping a
  // whole pair from the bottom four brings in both the fifth and +4 BB.
  const deleted=[6.5,4.5,-4,-2,...Array(37).fill(1.5)]
  const mean=sum(deleted)/41
  near(next.tailChange.se,Math.sqrt(40/41*sum(deleted.map(x=>(x-mean)**2))))
  const small=stats(rows.slice(0,39)).next
  assert.equal(small.tailChange.upper,null)
  assert.equal(small.bootstrap,null)
}

{
  // Let A and B count the copies of two exceptional blocks in a resample.
  // Tail loss difference is 5*min(A,2) - 2*min(B,2) BB. Each endpoint
  // occurs with probability (39/40)^40 - (38/40)^40 - (38/40)^39 > 5%.
  const rows=list(40,block=>({block,scores:{
    base:Array(2).fill(block===1?-24:0),next:Array(2).fill(block===0?-60:0)
  }}))
  const formal=stats(rows,180,{phase:'holdout',bootstrap:5000})
  assert.ok(formal.next.bootstrap.count>=18000)
  assert.ok(formal.next.bootstrap.upper!==null)
  const boot=(r,count=5000)=>bootstrapTail(r,'next','base',count,.05,17)
  assert.deepEqual(boot(rows),{point:3,count:5000,alpha:.05,lower:-4,upper:10})
  assert.deepEqual(boot(rows),boot(rows))
  assert.equal(boot(rows.slice(1)),null)
  assert.equal(boot(rows,99).upper,null)
  // Correlated arms shifted by exactly one BB. Independent resampling
  // would invent uncertainty even though every paired draw has the same ES.
  for(const {scores} of rows)scores.next=scores.base.map(x=>x-6)
  const tied=boot(rows)
  near(tied.point,1)
  assert.equal(tied.lower,null)
  assert.equal(tied.upper,null)
}

function decision(change=()=>{}) {
  const c=config({phase:'holdout',blocks:40,rotations:9,lineups:['R','T'],strong:['T']})
  const result=()=>({complete:true,delta:{lower:1,upper:6},absolute:{lower:-3,upper:4},
    tailChange:{lower:-1,upper:5},bootstrap:{lower:-2,upper:4},latencyMs:{max:2999},
    search:{timeouts:0,decisions:100,fallbacks:20},profiles:{usage:{}}})
  const panels=c.lineups.map(label=>({room:0,label,arms:{base:result(),next:result()}}))
  const [primary,guard]=panels.map(p=>p.arms.next)
  guard.delta={lower:-1.9,upper:1}
  change({c,primary,guard,panels})
  return assess({config:c,panels},'next',0)
}

{
  const ok=decision()
  assert.equal(ok.result,'pass')
  assert.equal(ok.positiveNet,null) // a relative gain need not show positive net
  assert.equal(decision(({primary})=>{primary.absolute.lower=1}).positiveNet,true)
  assert.equal(decision(({primary})=>{primary.absolute.upper=-1}).positiveNet,false)
  const expect=(outcome,change)=>assert.equal(decision(change).result,outcome)
  expect('pass',({c,panels})=>{
    c.room_ids.push(1)
    const other=structuredClone(panels)
    for(const p of other){
      p.room=1
      p.arms.next.search.timeouts=1
    }
    panels.push(...other)
  })
  for(const override of [{phase:'pilot'},{jobs:2},{blocks:39},{balance:'reset'},
    {rotations:8},{hands:99},{strong:[]}]){
    expect('insufficient',({c})=>Object.assign(c,override))
  }
  expect('reject',({primary})=>{primary.delta={lower:-4,upper:0}})
  expect('insufficient',({primary})=>{primary.delta.lower=0})
  expect('reject',({guard})=>{guard.delta={lower:-9,upper:-3}})
  expect('insufficient',({guard})=>{guard.delta.lower=-3})
  for(const k of ['bootstrap','tailChange']){
    expect('insufficient',({guard})=>{guard[k].upper=5.01})
    expect('insufficient',({guard})=>{guard[k]=null})
    expect('reject',({guard})=>{guard[k]={lower:5.01,upper:9}})
  }
  expect('reject',({primary})=>{primary.latencyMs.max=3000})
  expect('reject',({primary})=>{primary.search.timeouts=1})
  expect('reject',({panels})=>{panels[0].arms.base.search.timeouts=1})
  expect('reject',({panels})=>{panels[1].arms.base.search.fallbacks=21})
  expect('reject',({guard})=>{guard.search.fallbacks=21})
  expect('insufficient',({primary})=>{primary.complete=false})
  assert.equal(gates({missing:null,failed:false}),'reject')
}
console.log('WPK9 metrics OK — chronological windows, paired t intervals, clustered ES5 and gates')
