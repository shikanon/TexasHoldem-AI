// No ledgers needed. Optionally pass an exported analysis JSON file to
// check its internal identities, intervals, and source fingerprints.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {compact,summarize} from '../tools/wpk9_recalibrated/analysis.mjs'
import {root,read,hashFile,sum} from '../tools/wpk9/config.mjs'
import {blockMean,critical} from '../tools/wepoker9_rating.mjs'

const near=(x,y)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<1e-8,JSON.stringify([x,y]))
const seq=(n,f)=>Array.from({length:n},(_,i)=>f(i))
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const config={blocks:3,hands:500,switch_at:200,arms:{hybrid:{},calibrated:{},active:{}}}
const labels=['R','Wave','Reverse','Swaps'],units=1391280
function fixture(c,payoff){
  return seq(c.blocks,b=>compact(c,by(labels,label=>by(Object.keys(c.arms),id=>seq(c.hands,i=>{
    const [raw,n=0,chipSum=0]=payoff(b,label,id,i+1)
    return {raw,adjusted:n?chipSum*(units/n):raw*units,early:Number(!!n),showdowns:Number(!!n),runouts:n}
  })))))
}
const blocks=fixture(config,(b,k,id,h)=>{
  if(id==='active')return [0]
  if(id==='hybrid')return [3]
  if(k==='R')return [6]
  if(h<=200)return [3]
  const offset=k==='Wave'?6:k==='Reverse'?-6:0
  const raw=[6,-3,0][b]+offset+(h<=220?6:h<=250?-4:0)
  return h===221?[raw,30,30*raw+1]:[raw]
})
const {raw,adjusted}=summarize(config,blocks,'calibrated')
assert.deepEqual(raw.post.delta.active.diffs,[100,-50,0])
assert.deepEqual(raw.post.delta.hybrid.diffs,[50,-100,-50])
const d=raw.post.delta.active
assert.deepEqual([d.wins,d.losses,d.ties],[1,1,1])
assert.deepEqual(d.leaveOneOut,{min:-25,max:50,positive:2,negative:1,zero:0,sameDirection:false})
const se=Math.sqrt((12500-2500/3)/6)
near(d.mean,50/3)
near(d.se,se)
near(d.lower,50/3-4.30265272975*se)
near(d.upper,50/3+4.30265272975*se)
near(raw.all.arms.calibrated.bb100,47.5)
near(raw.R.arms.calibrated.bb100,100)
near(raw.first20.delta.active.mean,100+50/3)
near(raw.next30.delta.active.mean,-50)
near(raw.next50.delta.active.mean,50/3)
near(raw.remaining.delta.active.mean,50/3)
assert.equal(raw.next30.arms.calibrated.hands,270)
assert.equal(raw.all.arms.hybrid.hands,6000)
assert.equal(raw.post.arms.hybrid.hands,2700)
assert.equal(adjusted.next30.arms.calibrated.early,9)
assert.equal(adjusted.next30.arms.calibrated.runouts,270)
near(adjusted.next30.delta.active.mean,-50+1/54)
near(adjusted.post.delta.active.mean,50/3+1/540)
assert.equal(adjusted.post.delta.active.wins,2)
assert.equal(adjusted.post.delta.active.ties,0)
assert.throws(()=>summarize(config,blocks.slice(0,2),'calibrated'),/unexpected sample/)

// The worst 5% includes exactly 2.7 sessions on the 54-block design.
const c={...config,blocks:54}
const tails=fixture(c,(b,k,id,h)=>{
  if(id!=='calibrated'||h!==201)return [0]
  const n=[278256,465,30][b%3]
  return [-6*(54-b),n,-3*(54-b)*n]
})
const t=summarize(c,tails,'calibrated')
const es=(54+53+.7*52)/2.7
near(t.raw.Swaps.arms.calibrated.es5LossBB,es)
near(t.adjusted.Swaps.arms.calibrated.es5LossBB,es/2)
near(t.raw.Swaps.arms.calibrated.worstSessionBB,-54)
near(t.adjusted.Swaps.arms.calibrated.worstSessionBB,-27)
assert.equal(t.adjusted.post.delta.hybrid.leaveOneOut.negative,54)
assert.equal(t.adjusted.all.arms.calibrated.hands,108000)
assert.equal(t.adjusted.post.arms.calibrated.hands,48600)
assert.equal(t.raw.next30.delta.hybrid.ties,54)
assert.equal(t.raw.next30.delta.hybrid.lower,null)
assert.equal(t.raw.next30.delta.hybrid.leaveOneOut.sameDirection,false)

function inspect(r){
  assert.equal(r.format,'wpk9-recalibrated-analysis-1')
  assert.equal(r.script,hashFile(join(root,'tools/wpk9_recalibrated/analysis.mjs')))
  assert.equal(r.driver,hashFile(join(root,'tools/wpk9_v2/runouts.mjs')))
  assert.equal(r.rating,hashFile(join(root,'tools/wepoker9_rating.mjs')))
  for(const k of ['solver','records','planHash'])assert.match(r[k],/^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(r),/"(request|stack|hole|user_id|session_id|roster|board|ledger|actions|cards|turns|net|times|show)":/)
  assert.equal(r.verified,r.blocks*r.hands*12)
  const critical95=critical(r.blocks-1,.025)
  for(const arm of Object.keys(r.raw.post.arms)){
    for(const k of Object.keys(r.raw)){
      const a=r.raw[k].arms[arm],b=r.adjusted[k].arms[arm]
      for(const f of ['hands','sessions','early','runouts','showdowns'])assert.equal(a[f],b[f])
      assert.ok(a.early<=a.showdowns&&a.showdowns<=a.hands&&a.runouts>=a.early*30)
    }
    for(const v of [r.raw,r.adjusted]){
      const parts=Object.keys(r.windows).map(k=>v[k].arms[arm])
      const post=v.post.arms[arm]
      near(sum(parts.map(x=>x.hands*x.bb100))/post.hands,post.bb100)
      assert.equal(sum(parts.map(x=>x.hands)),post.hands)
    }
  }
  for(const v of [r.raw,r.adjusted])for(const item of Object.values(v)){
    for(const [base,q] of Object.entries(item.delta)){
      assert.equal(q.diffs.length,r.blocks)
      near(q.mean,item.arms[r.candidate].bb100-item.arms[base].bb100)
      assert.deepEqual([q.wins,q.losses,q.ties],[1,-1,0].map(s=>q.diffs.filter(x=>Math.sign(x)===s).length))
      const expected=blockMean(q.diffs,critical95)
      for(const k of ['mean','se','lower','upper'])
        expected[k]===null?assert.equal(q[k],null):near(q[k],expected[k])
      const deleted=q.diffs.map(x=>(sum(q.diffs)-x)/(r.blocks-1))
      near(Math.min(...deleted),q.leaveOneOut.min)
      near(Math.max(...deleted),q.leaveOneOut.max)
    }
  }
}
if(process.argv[2])inspect(read(process.argv[2]))
console.log('PASS three-arm paired scores, exact fractional runouts, tails and post-change windows')
