// Public comparison only. The native matched() pass checks exact cards,
// public actions, balances and top-ups. Here we audit their aggregate effects.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,read,hashFile,sum} from '../tools/wpk9/config.mjs'
import {critical,blockMean} from '../tools/wepoker9_rating.mjs'
import {validate} from '../tools/wpk9_response/report.mjs'

const load=k=>read(join(root,'reports/wpk9-response-'+k+'.json'))
const main=load('match'),branch=load('branch')
validate(main)
const {parent,plan,verified,digests,scores:s}=branch
const original=main.result.scores,e=plan.extension
assert.deepEqual(Object.keys(branch).sort(),['digests','parent','plan','scores','verified'])
assert.equal(parent,main.evidenceHash)
assert.equal(e.parent,parent)
assert.equal(e.stage,'response-matched')
assert.equal(e.eligibleForPromotion,false)
assert.deepEqual(plan.inputs,main.plan.inputs)
const labels=['Abrupt','Gradual','Return'],arms=['active','v5']
const {custom,...config}=plan.config
const {custom:prior,...base}=main.plan.config
assert.deepEqual(config,{...base,lineups:labels,jobs:8})
for(const label of labels)assert.deepEqual(custom[label],prior[label])
for(const [k,v] of Object.entries(main.plan.extension.code))assert.equal(e.code[k],v)
for(const k of ['tools/wpk9_response/branch.mjs','tools/wpk9_context/branch.mjs'])
  assert.equal(e.code[k],hashFile(join(root,k)))
assert.equal(verified,72000)
assert.equal(digests.length,24)
assert.equal(new Set(digests).size,24)
assert.ok(digests.every(d=>/^[0-9a-f]{64}$/.test(d)&&!main.result.digests.includes(d)))
assert.deepEqual(Object.keys(s.panels),labels)
assert.ok(!s.stable)

const sizes={all:500,multi:500,post:300,postMulti:300,early:50,mid:100,late:150}
const get=(g,k)=>g[k]??g.windows[k]
const close=(a,b)=>assert.ok(a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7,
  'mismatched values '+a+' vs '+b)
const t=critical(23,.025)
function group(g,reference,n){
  for(const [key,length] of Object.entries(sizes)){
    const m=get(g,key),hands=24*n*length
    assert.equal(m.blocks,24)
    assert.deepEqual(Object.keys(m.arms),arms)
    if(n===1||!['all','multi'].includes(key))assert.deepEqual(m.arms.active,get(reference,key).arms.active)
    for(const arm of Object.values(m.arms)){
      assert.equal(arm.hands,hands)
      assert.ok(Number.isInteger(arm.included)&&arm.included>=0&&arm.included<=hands)
      close(arm.bb100,arm.chips*100/(6*hands))
    }
    const d=m.delta.v5
    assert.ok(!Object.hasOwn(d,'simultaneous95'))
    assert.equal(d.diffs.length,24)
    assert.ok(d.diffs.every(Number.isFinite))
    close(d.mean,m.arms.v5.bb100-m.arms.active.bb100)
    for(const [k,v] of Object.entries(blockMean(d.diffs,t)))close(d[k],v)
    assert.equal(d.wins,d.diffs.filter(v=>v>0).length)
    assert.equal(d.losses,d.diffs.filter(v=>v<0).length)
    assert.equal(d.ties,d.diffs.filter(v=>v===0).length)
    if(n===3){
      const panels=labels.map(l=>get(g.panels[l],key))
      for(const id of arms)for(const k of ['included','chips'])
        assert.equal(m.arms[id][k],sum(panels.map(p=>p.arms[id][k])))
      d.diffs.forEach((v,i)=>close(3*v,sum(panels.map(p=>p.delta.v5.diffs[i]))))
    }
  }
  // The same 200-hand prefix contributes no paired gain to either endpoint.
  for(const [full,tail] of [[g.all,g.post],[g.multi,g.postMulti]]){
    for(const k of ['chips','included'])
      assert.equal(full.arms.active[k]-tail.arms.active[k],full.arms.v5[k]-tail.arms.v5[k])
    full.delta.v5.diffs.forEach((x,i)=>close(x,.6*tail.delta.v5.diffs[i]))
    close(full.delta.v5.mean,.6*tail.delta.v5.mean)
  }
  const windows=Object.values(g.windows)
  for(const id of arms)assert.equal(g.post.arms[id].chips,sum(windows.map(w=>w.arms[id].chips)))
  g.post.delta.v5.diffs.forEach((x,i)=>close(x,sum(windows.map(w=>
    w.delta.v5.diffs[i]*w.arms.active.hands/g.post.arms.active.hands))))
}
group(s,original,3)
for(const label of labels)group(s.panels[label],original.panels[label],1)
assert.deepEqual(s.postTiming.active,original.postTiming.active)
const trace=s.timing.v5.trace
assert.equal(trace.errors,0)
assert.ok(['attempted','accepted','moved'].every(k=>Number.isSafeInteger(trace[k])&&trace[k]>=0))
assert.ok(trace.moved<=trace.accepted&&trace.accepted<=trace.attempted&&trace.attempted<=s.postTiming.v5.decisions)
if(trace.decisions!==undefined)assert.equal(trace.decisions,s.timing.v5.decisions)
for(const id of arms){
  const a=s.timing[id],t=s.postTiming[id]
  assert.ok(t.decisions>0&&t.decisions<a.decisions&&t.p50Ms<=t.p95Ms&&t.p95Ms<=t.p99Ms&&t.p99Ms<=t.maxMs)
  assert.equal(a.decisions-t.decisions,s.timing.active.decisions-s.postTiming.active.decisions)
  assert.equal(sum(a.account.netChips),-a.account.tableFeeChips)
  assert.equal(a.account.netChips[0],s.all.arms[id].chips)
  assert.equal(sum(a.account.flopLive.slice(3)),s.multi.arms[id].included)
  assert.equal(t.overBudget,0)
  assert.equal(t.atLeast3000Ms,0)
  for(const k of ['limited','fallbacks','timeouts'])assert.equal(a[k],0)
}
console.log('PASS matched V5 branches, replay cancellation, active post windows, timing and 24-block intervals')
