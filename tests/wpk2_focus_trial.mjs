import assert from 'node:assert/strict'
import {join} from 'node:path'
import {root,sha,name,read} from '../tools/wpk9/config.mjs'
import {loadBlock} from '../tools/wpk9/run.mjs'
import {styles} from '../tools/wpk9/opponents.mjs'
import {critical,blockMean} from '../tools/wepoker9_rating.mjs'
import {profiles,schedules,route,select,onset,divergence,contrasts,auditRoutes,prepare} from '../tools/wpk9_focus/trial.mjs'

// Each new policy changes its primitive on the observed public path.
assert.equal(Object.keys(profiles).length,4)
for(const [id,p] of Object.entries(profiles)){
  assert.ok(!styles[id]&&p.length===4&&p.every(k=>styles[k]))
  const choose=(moves,call=0)=>select(id,{actions:moves.map((m,i)=>[i,m])},
    {legal:{call},pot:100,seats:[{},{}],board:[]})
  assert.equal(choose([]),p[0])
  assert.equal(choose(['r15'],15),p[1])
  assert.equal(choose(['r15','c'],15),p[2])
  assert.equal(choose(['r60'],60),p[3])
}
const seed=92748163
assert.deepEqual(schedules.Abrupt,schedules.Gradual)
for(const [label,roles] of Object.entries(schedules)){
  assert.equal(roles.length,8)
  assert.equal(roles.filter(r=>typeof r!=='string').length,label==='Stable'?0:4)
  assert.equal(route(label,seed,1,2,200),'before')
}
const counts=[0,0,0,0]
for(let b=0;b<24;b++)for(let i=0;i<8;i++){
  const start=onset(b,i),get=(l,t)=>route(l,seed,b,i,start+t)
  assert.ok(start>=201&&start<=241)
  assert.equal(get('Abrupt',-1),'before')
  assert.equal(get('Abrupt',0),'new')
  assert.equal(get('Stable',200),'before')
  for(const [t,k] of [[0,'new'],[74,'new'],[75,'rest'],[134,'rest'],[135,'repeat'],[199,'repeat'],[200,'after']])
    assert.equal(get('Return',t),k)
  if(i%2)continue
  for(let t=0;t<120;t++){
    const first=get('Gradual',t)
    assert.equal(first,get('Gradual',t))
    counts[Math.floor(t/30)]+=Number(first==='new')
  }
}
for(const [i,n] of counts.entries())assert.ok(Math.abs(n/(24*4*30)-(i*30+15.5)/120)<.04)

// V6 may first diverge preflop, heads-up or multiway. An opponent can
// never drive that first difference, nor can a change of physical deals.
for(const [street,live] of [['pre',9],['turn',2],['flop',4]]){
  const h={request:{stack:Array(9).fill(600),actions:[[1,'r21'],[2,'c']]},
    turns:[{action:'c',street,live}],fee:3,net:[0,3,-6,0,0,0,0,0,0]}
  const a={rot:0,cards:'same',ledger:[h]}
  const v=structuredClone(a)
  assert.equal(divergence(a,v),null)
  v.ledger[0].request.actions[1][1]='r62'
  v.ledger[0].turns[0].action='r62'
  assert.deepEqual(divergence(a,v),{hand:1,street,live,from:'c',to:'r'})
  for(const mutate of [x=>x.cards='changed',x=>x.ledger[0].request.actions[0][1]='r33',
    x=>x.ledger[0].request.stack[2]++,x=>x.ledger[0].turns[0].live--]){
    const bad=structuredClone(v)
    mutate(bad)
    assert.throws(()=>divergence(a,bad))
  }
}
const metric=()=>({delta:{v6:{mean:1,diffs:Array.from({length:24},(_,i)=>i%2?1.5:.5)}}})
const good={all:metric(),multi:metric(),post:metric(),stable:metric(),
  timing:{v6:{limited:0,fallbacks:0,timeouts:0,atLeast3000Ms:0,trace:{errors:0}}}}
const result=contrasts(good)
assert.ok(result.passed&&!result.changedDefault)
for(const key of ['multi','post']){
  const {v6}=good[key].delta
  assert.deepEqual(v6.simultaneous95,blockMean(v6.diffs,critical(23,.0125)))
}
for(const key of ['post','multi','all','stable','limited','timeouts','fallbacks','atLeast3000Ms','errors']){
  const bad=structuredClone(good)
  if(['post','multi'].includes(key))bad[key].delta.v6.diffs[0]=-20
  else if(['all','stable'].includes(key))bad[key].delta.v6.mean=-.001
  else if(key==='errors')bad.timing.v6.trace.errors++
  else bad.timing.v6[key]++
  assert.ok(!contrasts(bad).passed,key)
}
console.log('PASS V6 new profiles, shared style draws, all-street changes and dual gate')

const [op,folder,...extra]=process.argv.slice(2)
if(op){
  assert.ok(op==='pilot'&&name(folder)&&!extra.length)
  const dir=join(root,'.local/wpk2',folder)
  const expected=prepare(true,true),saved=read(join(dir,'plan.json'))
  assert.equal(sha(expected),sha(saved))
  const pilot=loadBlock(dir,saved,0)
  auditRoutes(pilot,saved)
  for(const {results} of pilot.panels)for(const id of ['v5','v6'])divergence(results.active[0],results[id][0])
  const bad=structuredClone(pilot)
  bad.panels[1].results.v6[0].stats.adapters[2].routed[0].before++
  assert.throws(()=>auditRoutes(bad,saved),/bad route/)
  console.log('PASS paired V6 pilot and integrity checks')
}
