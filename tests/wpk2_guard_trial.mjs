// Synthetic fixture only. Optional pilot checks a separate, short run and
// requires the native engines and adjacent trainer used to make the pilot.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,sha,name,read} from '../tools/wpk9/config.mjs'
import {loadBlock} from '../tools/wpk9/run.mjs'
import {critical,blockMean} from '../tools/wepoker9_rating.mjs'
import {schedules,route,divergence,contrasts,auditRoutes,prepare} from '../tools/wpk9_guard/trial.mjs'

const seed=78113473
assert.deepEqual(schedules.Abrupt,schedules.Gradual)
for(const [label,roles] of Object.entries(schedules)){
  assert.equal(roles.length,8)
  assert.equal(roles.filter(r=>typeof r!=='string').length,label==='Stable'?0:4)
  for(const t of [1,100,200])assert.equal(route(label,seed,0,0,t),'before')
}
for(const t of [201,350,351,500]){
  assert.equal(route('Stable',seed,1,2,t),'before')
  assert.equal(route('Abrupt',seed,1,2,t),'new')
  assert.equal(route('Return',seed,1,2,t),t<=350?'new':'after')
}
for(const t of [320,321,500])assert.equal(route('Gradual',seed,1,2,t),'new')
const frequency=[0,0,0,0]
for(let b=0;b<40;b++)for(const i of [0,2,4,6])for(let t=201;t<=320;t++){
  const first=route('Gradual',seed,b,i,t)
  assert.equal(first,route('Gradual',seed,b,i,t))
  assert.ok(['old','new'].includes(first))
  frequency[Math.floor((t-201)/30)]+=Number(first==='new')
}
for(const [i,n] of frequency.entries())
  assert.ok(Math.abs(n/(40*4*30)-(i*30+15.5)/120)<.04,'incorrect ramp')

const turn={action:'c',street:'flop',live:3}
const h={request:{stack:Array(9).fill(600),actions:[[1,'r21'],[2,'c']]},
  turns:[turn],fee:3,net:[0,3,-6,0,0,0,0,0,0]}
const a={rot:0,cards:'same',ledger:[h,structuredClone(h)]}
assert.equal(divergence(a,structuredClone(a)),null)
const b=structuredClone(a)
b.ledger[1].request.actions[1][1]='r62'
b.ledger[1].turns[0].action='r62'
assert.deepEqual(divergence(a,b),{hand:2,street:'flop',live:3,from:'c',to:'r'})
for(const mutate of [
  v=>v.cards='different',v=>v.ledger.pop(),v=>v.rot++,
  v=>v.ledger[0].net[2]++,v=>v.ledger[0].fee++,
  v=>v.ledger[1].request.stack[4]++,v=>v.ledger[1].turns[0].live=2,
  v=>v.ledger[1].request.actions[0][1]='r22',v=>v.ledger[1].turns[0].action='r65'
]){
  const bad=structuredClone(b)
  mutate(bad)
  assert.throws(()=>divergence(a,bad))
}
for(const invalid of [{street:'pre'},{live:2}]){
  const pair=structuredClone([a,b])
  for(const row of pair)Object.assign(row.ledger[1].turns[0],invalid)
  assert.throws(()=>divergence(...pair),/outside a multiway/)
}

const counts=Array.from({length:8},()=>({before:0,old:0,new:0,after:0}))
counts[0].before++
const row={rot:0,history:[[0]],search:{decisions:1},ledger:[h],
  stats:{adapters:{2:{hands:1,decisions:1,fallbacks:0,routed:counts,flopLive:[3]}}}}
// Seat 3 at rotation zero corresponds to the first scheduled opponent.
const panels=['Abrupt','Gradual'].map(label=>({label,results:{active:[structuredClone(row)]}}))
for(const p of panels)p.results.active[0].ledger[0].request.actions[0][0]=3
const block={index:0,panels}
const plan={config:{seed,arms:{active:{}},phase:'pilot'}}
auditRoutes(block,plan)
const wrongRoute=structuredClone(block)
wrongRoute.panels[1].results.active[0].stats.adapters[2].routed[0].before=0
assert.throws(()=>auditRoutes(wrongRoute,plan),/bad route/)
const wrongPrefix=structuredClone(block)
wrongPrefix.panels[1].results.active[0].ledger[0].fee++
assert.throws(()=>auditRoutes(wrongPrefix,plan),/mismatched common prefix/)

const metric=()=>({delta:{v2:{simultaneous95:{mean:-10}},
  v4:{mean:1,diffs:Array.from({length:40},(_,i)=>i%2?1.5:.5)}}})
const clean={all:metric(),multi:metric(),post:metric(),stable:metric(),
  timing:{v4:{limited:0,fallbacks:0,timeouts:0,atLeast3000Ms:0,trace:{errors:0}}}}
const ok=contrasts(clean)
assert.ok(ok.passed&&!ok.changedDefault)
for(const key of ['multi','post']){
  const {v2,v4}=clean[key].delta
  assert.ok(!Object.hasOwn(v2,'simultaneous95'))
  assert.deepEqual(v4.simultaneous95,blockMean(v4.diffs,critical(39,.0125)))
  assert.ok(v4.simultaneous95.lower<blockMean(v4.diffs,critical(39,.025)).lower)
}
for(const key of ['post','multi','all','stable','limited','timeouts','fallbacks','atLeast3000Ms','errors']){
  const bad=structuredClone(clean)
  if(['post','multi'].includes(key))bad[key].delta.v4.diffs[0]=-20
  else if(['all','stable'].includes(key))bad[key].delta.v4.mean=-.001
  else if(key==='errors')bad.timing.v4.trace.errors++
  else bad.timing.v4[key]++
  assert.ok(!contrasts(bad).passed,key)
}
console.log('PASS matched speed experiment, gradual draws, guard route integrity, first divergence and two-test gate')

const [op,folder,...extra]=process.argv.slice(2)
if(op){
  assert.ok(op==='pilot'&&name(folder)&&!extra.length)
  const dir=join(root,'.local/wpk2',folder)
  const expected=prepare(true,true),saved=read(join(dir,'plan.json'))
  assert.equal(sha(expected),sha(saved))
  const pilot=loadBlock(dir,saved,0)
  auditRoutes(pilot,saved)
  for(const panel of pilot.panels)divergence(panel.results.active[0],panel.results.v4[0])
  console.log('PASS separate three-arm pilot and locked dependency hashes')
}
