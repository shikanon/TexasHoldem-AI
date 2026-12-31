// Exercise the local practice path from deal to settlement. Only synthetic
// cards are used. The replay and human seat must share one public update.
import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

let seed=32807
const draw=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0
function makePack(){
  const cards=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(r=>r+s))
  for(let i=cards.length-1;i>0;i--){
    const j=draw()%(i+1)
    ;[cards[i],cards[j]]=[cards[j],cards[i]]
  }
  const key=draw()
  return {hands:Array.from({length:9},(_,i)=>cards.slice(2*i,2*i+2).join('')),
    board:cards.slice(18,23).join(''),key:(seat,street,n)=>(key+293*seat+17*street+n)>>>1}
}
const probability=x=>Number.isFinite(x)&&x>=0&&x<=1
const privateData=/roster|user_id|member|session_id|hole|board|seed|stack|local-member/i
function distribution(values,keys){
  assert.deepEqual(Object.keys(values).sort(),keys)
  assert.ok(Object.values(values).every(probability))
  assert.ok(Math.abs(Object.values(values).reduce((a,b)=>a+b,0)-1)<1e-7)
}
function verify(s,n){
  assert.equal(s.status,'research')
  assert.equal(s.style,'adaptive')
  assert.deepEqual(s.lineup,Array(9).fill('adaptive'))
  assert.equal(s.observed,n)
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.equal(s.profiles.length,9)
  assert.equal(s.profiles[0],null)
  assert.doesNotMatch(JSON.stringify(s.profiles),privateData)
  for(const p of s.profiles.slice(1)){
    assert.equal(p.hands,n)
    assert.ok(probability(p.change)&&probability(p.trust))
    if(!n)assert.equal(p.trust,0)
    distribution(p.speeds,['fast','slow','stable'])
    distribution(p.types,['LAG','LoosePassive','Maniac','NIT','TAG'])
    const count=p.metrics.vpip.observations
    assert.ok(Number.isInteger(count)&&count>=0&&count<=n)
    if(count<2)assert.equal(p.change,0)
    assert.deepEqual(Object.keys(p.metrics).sort(),['af','fold3bet','foldCbet','gap','pfr','threeBet','vpip','wtsd'])
    for(const x of Object.values(p.metrics)){
      assert.ok(Number.isFinite(x.n)&&x.n>=0)
      assert.ok([x.low,x.high,x.mean,x.weight].every(probability)&&x.low<=x.high)
    }
  }
}
const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  assert.notEqual(s.style,'adaptive')
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{room,depth:100,style})
  for(let i=1;i<6;i++)await assert.rejects(start('adaptive',i))
  s=await start('fusion')
  s=await move('play',{action:'f'})
  const saved=game.notebook()
  s=await start('adaptive')
  verify(s,0)
  const cold=structuredClone(s.profiles)
  await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook:saved}))
  assert.deepEqual(s,game.read())
  assert.throws(()=>new Notebook(100,'adaptive'))
  assert.throws(()=>game.notebook())
  for(let i=0;i<18;i++){
    const previous=s.profiles
    if(i)s=await move('next')
    if(!s.done){
      assert.deepEqual(s.profiles,previous)
      assert.equal(s.final,undefined)
      if(i%3!==0)s=await move('watch')
    }
    while(!s.done){
      assert.deepEqual(s.profiles,previous)
      s=await move('play',{action:s.legal.call?'c':'x'})
    }
    verify(s,i+1)
    assert.ok(!s.final.invalid&&!s.final.timing.limited&&!s.final.timing.fallbacks)
    if(s.final.auto)assert.equal(s.final.first,null)
    for(const r of s.final.reviews){
      const f=r.fusion
      assert.equal(r.historyHands,i)
      assert.equal(f.adaptive,true)
      assert.equal(f.bayes,true)
      assert.equal(f.observed,i)
      assert.equal(f.trust.length,9)
      assert.equal(f.trust[0],0)
      assert.ok(f.trust.every(probability)&&probability(f.weight)&&probability(f.support))
      assert.ok(!('gain' in f)&&!('noise' in f))
      if(!f.support)assert.equal(f.weight,0)
      assert.equal(f.response.length,r.prob.length)
      assert.equal(f.reference.length,r.prob.length)
      assert.doesNotMatch(JSON.stringify(f),privateData)
    }
  }
  assert.ok(s.profiles.slice(1).some((p,i)=>p.speeds.stable!==cold[i+1].speeds.stable))
  assert.ok(s.profiles.slice(1).some(p=>p.trust>0),'evidence can count before the old 30-hand threshold')
  assert.throws(()=>game.notebook())
  s.profiles[1].speeds.fast=-1
  assert.ok(probability(game.read().profiles[1].speeds.fast))
  s=await start('bayes')
  assert.equal(s.observed,0)
  assert.ok(!('speeds' in s.profiles[1])&&!('change' in s.profiles[1]))
  s=await move('watch')
  assert.equal(s.profiles[1].trust,0)
  s=await start('adaptive')
  assert.deepEqual(s.profiles,cold)
  s=await start('static')
  assert.ok(!('profiles' in s))
  console.log('PASS dynamic Bayesian practice, 18 single updates, posterior views and mode isolation')
}finally{game.close()}
