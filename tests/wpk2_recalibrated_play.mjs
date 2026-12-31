// The risk budget and the eventual action mixture have separate meanings.
// Verify both in the review, including the copy saved by the local dealer.
import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

const probability=x=>Number.isFinite(x)&&x>=0&&x<=1
const privateData=/roster|user_id|member|session_id|hole|board|seed|stack|counts/i
function checkReview({fusion:f,historyHands,prob},n){
  assert.equal(historyHands,n)
  assert.equal(f.observed,n)
  assert.ok(f.recalibrated&&f.bayes)
  assert.ok(!['hybrid','adaptive','support','gain','noise','seats'].some(k=>k in f))
  assert.doesNotMatch(JSON.stringify(f),privateData)
  assert.ok([f.riskScale,f.correction,f.weight,f.confidence].every(probability))
  assert.ok(f.weight<=.93*f.confidence*f.riskScale+1e-7)
  assert.equal(f.trust.length,9)
  assert.equal(f.trust[0],0)
  assert.ok(f.trust.every(probability))
  if(!n)assert.equal(f.weight,0)
  assert.equal(f.reference.length,prob.length)
  assert.equal(f.response.length,prob.length)
  for(const [j,p] of prob.entries()){
    const mixed=(1-f.weight)*f.reference[j]+f.weight*f.response[j]
    assert.ok(Math.abs(p-mixed)<1e-6)
  }
}
function checkProfiles(s,n){
  assert.equal(s.observed,n)
  assert.equal(s.status,'research')
  assert.equal(s.style,'recalibrated')
  assert.deepEqual(s.lineup,Array(9).fill('recalibrated'))
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.equal(s.profiles.length,9)
  assert.equal(s.profiles[0],null)
  assert.doesNotMatch(JSON.stringify(s.profiles),privateData)
  for(const p of s.profiles.slice(1)){
    assert.equal(p.hands,n)
    assert.deepEqual(Object.keys(p.metrics).sort(),['af','fold3bet','foldCbet','gap','pfr','threeBet','vpip','wtsd'])
    const {observations}=p.metrics.vpip
    assert.ok(Number.isInteger(observations)&&observations>=0&&observations<=n)
    const {stable,slow,fast}=p.speeds
    assert.ok([p.trust,p.change,stable,slow,fast].every(probability))
    assert.ok(Math.abs(stable+slow+fast-1)<1e-7)
    assert.equal(Object.keys(p.types).length,5)
  }
}
const game=new Practice()
try{
  let s=await game.startDefault()
  assert.equal(s.style,s.selection.style)
  assert.notEqual(s.style,'recalibrated')
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{style,room,depth:100})
  for(let room=1;room<6;room++)await assert.rejects(start('recalibrated',room))
  await assert.rejects(move('start',{style:'round',substitute:'recalibrated',room:0,depth:100}))
  s=await start('fusion')
  s=await move('play',{action:'f'})
  const notebook=game.notebook()
  s=await start('recalibrated')
  checkProfiles(s,0)
  const cold=structuredClone(s.profiles)
  await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook}))
  assert.deepEqual(game.read(),s)
  assert.throws(()=>new Notebook(100,'recalibrated'))
  for(let i=0;i<18;i++){
    const previous=s.profiles
    if(i)s=await move('next')
    while(!s.done){
      assert.equal(s.final,undefined)
      assert.deepEqual(s.profiles,previous)
      s=i%3?await move('watch'):await move('play',{action:s.legal.call?'c':'x'})
    }
    assert.ok(!s.final.invalid&&!s.final.timing.limited&&!s.final.timing.fallbacks)
    if(s.final.auto)assert.equal(s.final.first,null)
    checkProfiles(s,i+1)
    for(const r of s.final.reviews)checkReview(r,i)
    assert.deepEqual(game.history(i+1).final.reviews,s.final.reviews)
  }
  assert.throws(()=>game.notebook())
  s=await start('hybrid')
  assert.deepEqual(s.profiles,cold)
  s=await move('watch')
  const f=s.final.reviews[0].fusion
  assert.ok(f.hybrid&&probability(f.correction)&&!('recalibrated' in f)&&!('riskScale' in f))
  s=await start('recalibrated')
  assert.deepEqual(s.profiles,cold)
  assert.throws(()=>game.history(1))
  s=await start('static')
  assert.ok(!('profiles' in s))
  console.log('PASS probability calibration practice, 18 single updates, risk review and mode isolation')
}finally{game.close()}
