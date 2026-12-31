// Public-only checks. The V6 report independently fixes the old control
// differences by block. The two additional policies each play from hand 1.
import assert from 'node:assert/strict'
import {read,sha,sum} from '../tools/wpk9/config.mjs'
import {validate as validateParent} from '../tools/wpk9_focus/report.mjs'
import {validate} from '../tools/wpk9_selective/ablation.mjs'

const prior=read(new URL('../reports/wpk9-focus-match.json',import.meta.url))
const r=read(new URL('../reports/wpk9-selective-ablation.json',import.meta.url))
validateParent(prior)
validate(r)
const {plan,scores:s,stages,scoreBoard}=r
assert.equal(plan.extension.parent,prior.evidenceHash)
assert.deepEqual(plan.extension.cached,prior.result.digests.slice(0,8))
const c=structuredClone(plan.config)
delete c.arms.screen
delete c.arms.roles
assert.deepEqual(c,{...prior.plan.config,blocks:8,jobs:6})
const labels=c.lineups,ids=['active','v5','v6','screen','roles']
const metric=(s,k)=>s[k]??s.windows[k]
const near=(x,y)=>assert.ok(x===y||Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<1e-7,
  String(x)+' differs from '+y)
function paired(d,n){
  const a=d.diffs
  assert.equal(a.length,8)
  for(const v of a)near(v*n*6/100,Math.round(v*n*6/100))
  const m=sum(a)/8,err=Math.sqrt(sum(a.map(v=>(v-m)**2))/56)
  near(d.mean,m)
  near(d.se,err)
  for(const [k,z] of [['lower',-1],['upper',1]])
    near(d[k],a.every(v=>v===a[0])?null:m+z*2.3646242515927844*err)
  assert.ok(!Object.hasOwn(d,'simultaneous95'))
}
for(const l of [null,...labels]){
  const local=l?s.panels[l]:s,old=l?prior.result.scores.panels[l]:prior.result.scores
  const wide={all:500,multi:500}
  const segments=l==='Stable'?wide:{...wide,post:300,postMulti:300,early:50,mid:100,late:150}
  for(const [k,size] of Object.entries(segments)){
    const n=size*(l?1:k in wide?4:3),m=metric(local,k)
    for(const id of ids){
      const a=m.arms[id]
      assert.equal(a.hands,n*8)
      near(a.bb100,a.chips*100/(6*a.hands))
      if(!['multi','postMulti'].includes(k))assert.equal(a.included,a.hands)
      if(id==='active')continue
      const d=m.delta[id]
      paired(d,n)
      near(d.mean,a.bb100-m.arms.active.bb100)
      if(id==='v5'||id==='v6')assert.deepEqual(d.diffs,metric(old,k).delta[id].diffs.slice(0,8))
      if(k==='multi'||k==='postMulti'){
        const {both,candidateOnly,baselineOnly}=d.overlap
        assert.equal(both.count+candidateOnly.count,a.included)
        assert.equal(both.count+baselineOnly.count,m.arms.active.included)
        assert.equal(both.chips+candidateOnly.chips+baselineOnly.chips,a.chips-m.arms.active.chips)
      }
    }
  }
}
for(const [k,n] of Object.entries({all:2000,multi:2000,post:900,postMulti:900,stable:500})){
  const delta=s[k].delta
  for(const [to,from] of Object.entries({screen:'v5',roles:'screen',v6:'roles'})){
    const d=r.increments[k][to]
    assert.equal(d.from,from)
    paired(d,n)
    d.diffs.forEach((v,i)=>near(v,delta[to].diffs[i]-delta[from].diffs[i]))
  }
}
for(const id of ids){
  const t=s.timing[id]
  assert.equal(sum(t.account.netChips),-t.account.tableFeeChips)
  assert.equal(sum(t.account.flopLive),16000)
  assert.equal(sum(t.account.flopLive.slice(3)),s.multi.arms[id].included)
  if(id==='active')continue
  const z=stages[id],stable=z.Stable
  const post=labels.slice(0,3).map(l=>z[l].pre.moved+z[l].post.moved-z[l].before.moved)
  assert.deepEqual(scoreBoard[id],{stable:stable.before.moved+stable.early.moved+stable.mid.moved+stable.late.moved,
    post:sum(post)})
  if(['screen','roles'].includes(id))for(const l of labels)assert.equal(z[l].pre.priced,0)
}
for(const edit of [
  a=>{a.plan.extension.cached.reverse()},
  a=>{a.plan.config.hands--},
  a=>{a.verified--},
  a=>{a.selected='unknown'},
  a=>{a.scoreBoard.roles.post++},
  a=>{a.scoreBoard.screen.stable++},
  a=>{a.increments.multi.screen.lower=1e7},
  a=>{a.increments.postMulti.roles.diffs[0]++},
  a=>{a.stages.screen.Stable.pre.moved++},
  a=>{a.stages.roles.Return.early.errors++},
  a=>{a.scores.panels.Abrupt.multi.delta.screen.diffs[0]++},
  a=>{a.scores.timing.v6.trace.accepted++},
  a=>{a.scores.stable.arms.v5.chips++}
]){
  const {evidenceHash,...data}=structuredClone(r)
  edit(data)
  assert.throws(()=>validate({...data,evidenceHash:sha(data)}))
}
console.log('PASS V7 development control pairing, incremental intervals, action counts and tampering tests')
