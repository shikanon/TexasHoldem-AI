import assert from 'node:assert/strict'
import {validate} from '../tools/wpk9_guard/ablation.mjs'
import {read,sha} from '../tools/wpk9/config.mjs'

const r=read(new URL('../reports/wpk9-guard-ablation.json',import.meta.url))
validate(r)
assert.equal(r.design.eligibleForPromotion,false)
assert.deepEqual(r.raw.rows[0].cards,[12,24,38,19,0])
assert.deepEqual(r.raw.rows[1].cards,r.raw.rows[0].cards)
const sum=a=>a.reduce((s,v)=>s+v,0)
const mean=a=>sum(a)/a.length
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,a+' != '+b)
function ev(row,j,k){
  const p=row.policies[k].prob
  // Independent direct pricing in chips, with float-rounding normalization.
  let value=0
  for(let a=0;a<5;a++)value+=p[a]*row.validationChips[j][a]
  return value/(6*1536*sum(p))
}
for(const [tag,n] of [['three',3],['four',4],['both',0]]){
  const block=i=>r.raw.rows.filter(x=>x.index===i&&(!n||n===x.players))
  const g=r.summary[tag]
  assert.equal(g.blocks,24)
  assert.equal(g.nodes,n?24:48)
  for(const [key,candidate,prior] of [
    ['mixtureMinusField',1,0],['stressMinusMixture',2,1],['stressMinusField',2,0]
  ]){
    const contrast=g.differences[key]
    assert.ok(contrast.shift>0&&contrast.shift<=1&&contrast.withinRaise>=-1e-12)
    near(contrast.withinRaise+contrast.actionClass,contrast.shift)
    for(const [j,scenario] of ['nominal','raise'].entries()){
      const d=contrast[scenario]
      const values=Array.from({length:24},(_,i)=>
        mean(block(i+1).map(x=>ev(x,j,candidate)-ev(x,j,prior))))
      const avg=mean(values),se=Math.sqrt(sum(values.map(v=>(v-avg)**2))/(24*23))
      near(d.mean,avg)
      near(d.se,se)
      near(d.lower,avg-2.06865761042*se)
      near(d.upper,avg+2.06865761042*se)
      assert.equal(d.wins+d.losses+d.ties,24)
    }
  }
}
for(const mutate of [
  x=>{x.design.eligibleForPromotion=true},
  x=>{x.raw.rows[4].index=0},
  x=>{x.raw.rows[6].seed=x.raw.rows[7].seed},
  x=>{x.raw.rows[5].legal[1]='r30'},
  x=>{x.raw.rows[5].validationChips[0][5]=1},
  x=>{x.raw.rows[4].policies[0].prob[2]=12},
  x=>{x.raw.planning++},
  x=>{x.summary.both.blocks=48}
]){
  const edited=structuredClone(r)
  mutate(edited)
  edited.hash=sha(edited.raw)
  assert.throws(()=>validate(edited))
}
console.log('PASS synthetic pricing, 24-cluster intervals, stack menus, repeated seeds and malformed policy rejection')
