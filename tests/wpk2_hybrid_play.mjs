// A correction to the opponent estimates is distinct from the final
// mixture of action probabilities and the adaptive table's gain support.
import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const privateData=/roster|user_id|member|session_id|hole|board|seed|stack/i
function review(r,observed){
  const f=r.fusion
  assert.equal(f.hybrid,true)
  assert.equal(f.bayes,true)
  assert.equal(f.observed,observed)
  assert.equal(r.historyHands,observed)
  assert.ok(!['adaptive','support','gain','noise','seats'].some(k=>k in f))
  assert.doesNotMatch(JSON.stringify(f),privateData)
  assert.ok(unit(f.correction)&&unit(f.weight)&&unit(f.confidence))
  assert.equal(f.trust.length,9)
  assert.equal(f.trust[0],0)
  assert.ok(f.trust.every(unit))
  assert.equal(f.reference.length,r.prob.length)
  assert.equal(f.response.length,r.prob.length)
  for(const [i,p] of r.prob.entries()){
    const mixed=(1-f.weight)*f.reference[i]+f.weight*f.response[i]
    assert.ok(unit(p)&&Math.abs(p-mixed)<1e-6)
  }
}
function profiles(s,n){
  assert.equal(s.status,'research')
  assert.equal(s.style,'hybrid')
  assert.deepEqual(s.lineup,Array(9).fill('hybrid'))
  assert.equal(s.observed,n)
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.equal(s.profiles.length,9)
  assert.equal(s.profiles[0],null)
  assert.doesNotMatch(JSON.stringify(s.profiles),privateData)
  for(const p of s.profiles.slice(1)){
    assert.equal(p.hands,n)
    assert.ok(unit(p.trust)&&unit(p.change))
    assert.equal(Object.keys(p.metrics).length,8)
    const count=p.metrics.vpip.observations
    assert.ok(Number.isInteger(count)&&count>=0&&count<=n)
    const {stable,slow,fast}=p.speeds
    assert.ok([stable,slow,fast].every(unit)&&Math.abs(stable+slow+fast-1)<1e-7)
    assert.equal(Object.keys(p.types).length,5)
  }
}
const game=new Practice()
try{
  let s=await game.startDefault()
  assert.notEqual(s.style,'hybrid')
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{style,room,depth:100})
  for(let i=1;i<6;i++)await assert.rejects(start('hybrid',i))
  await assert.rejects(move('start',{style:'round',substitute:'hybrid',room:0,depth:100}))
  s=await start('fusion')
  s=await move('play',{action:'f'})
  const notebook=game.notebook()
  s=await start('hybrid')
  profiles(s,0)
  const empty=structuredClone(s.profiles)
  await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook}))
  assert.deepEqual(s,game.read())
  assert.throws(()=>new Notebook(100,'hybrid'))
  for(let i=0;i<18;i++){
    const before=s.profiles
    if(i)s=await move('next')
    if(!s.done){
      assert.deepEqual(s.profiles,before)
      assert.equal(s.final,undefined)
      if(i%3!==0)s=await move('watch')
    }
    while(!s.done){
      assert.deepEqual(s.profiles,before)
      s=await move('play',{action:s.legal.call?'c':'x'})
    }
    profiles(s,i+1)
    assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
    if(s.final.auto)assert.equal(s.final.first,null)
    for(const r of s.final.reviews)review(r,i)
  }
  assert.throws(()=>game.notebook())
  review(game.history(1).final.reviews[0],0)
  s=await start('adaptive')
  assert.equal(s.observed,0)
  s=await move('watch')
  const f=s.final.reviews[0].fusion
  assert.ok(f.adaptive&&unit(f.support)&&!('hybrid' in f)&&!('correction' in f))
  s=await start('hybrid')
  assert.deepEqual(s.profiles,empty)
  assert.throws(()=>game.history(1))
  s=await start('static')
  assert.ok(!('profiles' in s))
  console.log('PASS hybrid practice, 18 single updates, separate correction and action weights, clean restart')
}finally{game.close()}
