// Local round-trip through the dealer, public referee and player controller.
// The shadow replay must never add a second sample to anyone's history.
import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

let seed=818011
function makePack(){
  const draw=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0
  const deck=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(r=>r+s))
  for(let i=deck.length-1;i>0;i--){
    const j=draw()%(i+1),a=deck[j]
    deck[j]=deck[i]
    deck[i]=a
  }
  const handSeed=draw()
  return {hands:Array.from({length:9},(_,i)=>deck.slice(2*i,2*i+2).join('')),
    board:deck.slice(18,23).join(''),key:(a,st,n)=>(handSeed+293*a+17*st+n)>>>1}
}
const probability=x=>Number.isFinite(x)&&x>=0&&x<=1
function verify(s,hands){
  assert.equal(s.status,'research')
  assert.equal(s.style,'bayes')
  assert.deepEqual(s.lineup,Array(9).fill('bayes'))
  assert.equal(s.observed,hands)
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.equal(s.profiles.length,9)
  assert.equal(s.profiles[0],null)
  for(const p of s.profiles.slice(1)){
    assert.equal(p.hands,hands)
    assert.ok(p.age<=hands&&p.age>=0&&probability(p.trust))
    assert.equal(typeof p.warning,'boolean')
    assert.deepEqual(Object.keys(p.types).sort(),['LAG','LoosePassive','Maniac','NIT','TAG'])
    assert.ok(Object.values(p.types).every(probability))
    assert.ok(Math.abs(Object.values(p.types).reduce((a,b)=>a+b,0)-1)<1e-7)
    assert.deepEqual(Object.keys(p.metrics).sort(),['af','fold3bet','foldCbet','gap','pfr','threeBet','vpip','wtsd'])
    for(const x of Object.values(p.metrics)){
      assert.ok(Number.isFinite(x.n)&&x.n>=0)
      assert.ok([x.mean,x.low,x.high,x.weight].every(probability)&&x.low<=x.high)
      if(!x.n)assert.equal(x.weight,0)
    }
    if(hands<=30)assert.equal(p.trust,0)
  }
  assert.doesNotMatch(JSON.stringify(s.profiles),/roster|user_id|member|session_id|hole|board|seed|action|stack/i)
}

const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  assert.notEqual(s.style,'bayes')
  assert.ok(!('profiles' in s))
  const open=(style,room=0)=>game.accept({op:'start',revision:s.revision,style,room,depth:100})
  await assert.rejects(open('bayes',1))
  s=await open('fusion')
  s=await game.accept({op:'play',revision:s.revision,action:'f'})
  const saved=game.notebook()
  s=await open('bayes')
  verify(s,0)
  const cold=structuredClone(s.profiles)
  await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook:saved}))
  assert.deepEqual(s,game.read())
  assert.throws(()=>new Notebook(100,'bayes'))
  assert.throws(()=>game.notebook())
  for(let i=0;i<36;i++){
    const previous=s.profiles
    if(i)s=await game.accept({op:'next',revision:s.revision})
    if(!s.done){
      verify(s,i)
      assert.deepEqual(s.profiles,previous)
      assert.equal(s.final,undefined)
      if(i%4!==0)s=await game.accept({op:'watch',revision:s.revision})
    }
    while(!s.done){
      assert.deepEqual(s.profiles,previous)
      s=await game.accept({op:'play',action:s.legal.call?'c':'x',revision:s.revision})
    }
    verify(s,i+1)
    assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
    if(s.final.auto)assert.equal(s.final.first,null)
    for(const r of s.final.reviews){
      assert.equal(r.historyHands,i)
      assert.equal(r.fusion.bayes,true)
      assert.equal(r.fusion.observed,i)
      assert.equal(r.fusion.trust.length,9)
      assert.equal(r.fusion.trust[0],0)
      if(i<=30)assert.equal(r.fusion.weight,0)
      assert.equal(r.fusion.reference.length,r.prob.length)
      assert.equal(r.fusion.response.length,r.prob.length)
      assert.ok(probability(r.fusion.weight))
      assert.doesNotMatch(JSON.stringify(r.fusion),/roster|user_id|member|session_id|hole|board|seed/i)
    }
  }
  assert.ok(s.profiles.slice(1).some(p=>p.metrics.vpip.n>0))
  assert.throws(()=>game.notebook())
  s.profiles[1].metrics.vpip.mean=-1
  assert.ok(probability(game.read().profiles[1].metrics.vpip.mean))
  s=await open('bayes')
  verify(s,0)
  assert.deepEqual(s.profiles,cold)
  s=await open('static')
  assert.ok(!('profiles' in s))
  console.log('PASS Bayesian practice, 36 single updates, manual and duplicate hands, fresh table')
}finally{game.close()}
