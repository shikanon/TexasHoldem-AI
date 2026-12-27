// Calibration of the model transformation, not a win-rate study. Only the
// first test uses the full-ring solver. Postflop probes hold the base fixed.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from '../tools/wepoker9_worker.mjs'
import { profiles, populationAction, populationPolicy } from '../tools/wepoker9_population.mjs'

if (!process.argv[2]) throw Error('expected TRAINER_DIR')
const dir=pathToFileURL(resolve(process.argv[2])+'/')
const {begin}=await import(new URL('server/friends/hand.ts',dir))
const {defaults}=await import(new URL('src/friends/model.ts',dir))
const {decisionView}=await import(new URL('src/play/decision.ts',dir))
const {act}=await import(new URL('src/play/engine.ts',dir))
const {deck,ranks}=await import(new URL('src/poker.ts',dir))
const cfg={...defaults,capacity:9,mode:'holdem',blind:6,ante:3,twice:false,straddle:false}
const seats=Array.from({length:9},(_,id)=>({id,stack:600}))
const {game}=begin(cfg,seats,1,6)
const start=decisionView(game)
assert.deepEqual(profiles,['nit','station','maniac','fit_or_fold','reg'])
const engine=new Worker()
let publicSolve
try {
  publicSolve=await engine.request({op:'solve',profile:'wpk9-each-1sb',sb:3,bb:6,button:8,
    stack:seats.map(s=>s.stack),actions:[],board:'',mode:'flop_only',rounding:'floor',
    allocation:'proportional',continuation:'multiway',iterations:169,budget_ms:1600,seed:17})
} finally {
  engine.close()
}
assert.equal(publicSolve.limited,false)
assert.equal(publicSolve.actor,start.actor)
assert.equal(Object.keys(publicSolve.rows).length,169)
const sum=xs=>xs.reduce((x,y)=>x+y,0)
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,`${x} differs from ${y}`)
const mass=(policy,symbol)=>sum(policy.prob.filter((_,i)=>policy.actions[i].startsWith(symbol)))
const summary=Object.fromEntries(profiles.map(style=>[style,{fold:0,call:0,raise:0}]))
const cards=deck()
for (let i=0;i<cards.length;i++) for (let j=0;j<i;j++) {
  const hole=[cards[i],cards[j]]
  const [a,b]=hole.map(c=>c[0]).sort((x,y)=>ranks.indexOf(y)-ranks.indexOf(x))
  const row=publicSolve.rows[a+b+(a===b ? '' : hole[0][1]===hole[1][1] ? 's' : 'o')]
  const base={actions:publicSolve.actions,prob:row.prob}
  const view={...start,hole}
  for (const style of profiles) {
    const p=populationPolicy(style,view,base)
    if (style==='reg') assert.deepEqual(p,base)
    assert.deepEqual(p.actions,base.actions)
    assert.ok(p.prob.every(x=>Number.isFinite(x) && x>=0 && x<=1))
    near(sum(p.prob),1)
    summary[style].fold+=mass(p,'f')/1326
    summary[style].call+=mass(p,'c')/1326
    summary[style].raise+=mass(p,'r')/1326
  }
}
for (const s of Object.values(summary)) near(s.fold+s.call+s.raise,1)
const {nit,station,maniac,fit_or_fold,reg}=summary
assert.ok(nit.fold>reg.fold+.12 && nit.raise<reg.raise)
assert.ok(station.call>fit_or_fold.call && station.raise<reg.raise)
assert.ok(fit_or_fold.call>reg.call+.12 && fit_or_fold.fold<reg.fold)
assert.ok(maniac.raise>reg.raise+.20)
console.log('Population UTG expected F/C/R over 1326 hands',Object.fromEntries(
  profiles.map(style=>[style,Object.values(summary[style]).map(x=>+x.toFixed(4))])))

// Reach a real unraised flop, then vary the facing size over identical hands.
let flop=game
while (flop.street===0) flop=act(flop,{type:'call'})
flop.board=['Ks','8s','2d','4h','9c']
const small=act(flop,{type:'raise',to:18})
const big=act(flop,{type:'raise',to:81})
const spot=(game,hole)=>({...decisionView(game),hole:hole.match(/../g)})
const miss=spot(small,'Jc5h'), hit=spot(small,'Kc5h'), draw=spot(small,'Js5s')
const base=Object.freeze({actions:Object.freeze(['f','c','r45','r135','r591']),
  prob:Object.freeze([.36,.39,.14,.10,.01])})
const large={actions:['f','c','r162','r324','r591'],prob:base.prob}
const faced=(style,v)=>populationPolicy(style,v,base)
const fold=(style,v)=>mass(faced(style,v),'f')
const post={}
for (const style of profiles) {
  const p=faced(style,miss)
  const bigP=populationPolicy(style,spot(big,'Jc5h'),large)
  post[style]=[mass(p,'f'),mass(bigP,'f'),fold(style,draw),fold(style,hit)].map(x=>+x.toFixed(4))
  for (const [g,v,b] of [[small,miss,base],[small,hit,base],[big,spot(big,'Jc5h'),large],
    [flop,spot(flop,'Jc5h'),{actions:['x','r24','r81'],prob:[.8,.1,.1]}]]) {
    const p=populationPolicy(style,v,b)
    near(sum(p.prob),1)
    for (const u of [0,.05,.24,.40,.61,.8,.99,1-Number.EPSILON]) {
      let calls=0
      const move=populationAction(style,v,b,()=>{calls++;return u})
      assert.equal(calls,1)
      assert.doesNotThrow(()=>act(g,move))
    }
  }
}
console.log('Population fold given miss vs small/large, draw, top pair',post)
assert.ok(fold('fit_or_fold',miss)>fold('fit_or_fold',hit)+.5)
assert.ok(fold('fit_or_fold',draw)<fold('fit_or_fold',miss))
assert.ok(post.station[0]<post.reg[0] && post.station[1]>post.station[0])
assert.ok(post.nit[0]>post.reg[0] && post.nit[1]>post.nit[0])
assert.ok(mass(faced('maniac',miss),'r')>mass(faced('reg',miss),'r')+.25)
const pure={actions:base.actions,prob:[1,0,0,0,0]}
const attack=populationPolicy('maniac',miss,pure)
assert.ok(attack.prob[3]>0 && attack.prob[4]===0)
assert.deepEqual(populationPolicy('reg',miss,pure),pure)
// A paired public board alone does not count as a private hit.
assert.equal(fold('fit_or_fold',{...miss,board:['Ks','Kd','2d']}),fold('fit_or_fold',miss))
// A draw missed on the river gets no draw credit.
assert.equal(fold('fit_or_fold',{...draw,board:flop.board,street:'河牌'}),fold('fit_or_fold',miss))

// Check the information boundary explicitly. These traps fail if a policy
// tries to read another seat, raw game object or identifying fields.
const forbidden=()=>{throw Error('private field touched')}
const stripped={...miss,seats:Array.from({length:9},(_,i)=>i===miss.actor ?
  {stack:miss.seats[i].stack,position:'BB',get hole(){return forbidden()},get player(){return forbidden()}} :
  new Proxy({}, {get:forbidden})),get cfg(){return forbidden()},get history(){return forbidden()},
  get handId(){return forbidden()}}
for (const style of profiles) {
  assert.deepEqual(faced(style,stripped),faced(style,miss))
  // Maximum call, no right to reopen; a forced fold cannot be undone.
  const closed={...miss,legal:{call:18,raise:false}}
  assert.deepEqual(populationAction(style,closed,{actions:['f'],prob:[1]},()=>.999),{type:'fold'})
  const facing={actions:['f','c'],prob:[.5,.5]}
  const p=populationPolicy(style,closed,facing)
  near(sum(p.prob),1)
  assert.deepEqual(p.actions,facing.actions)
  // Using another legal size must not add to the overall frequency of raises.
  const split={actions:['f','c','r45','r135','r155','r591'],prob:[.36,.39,.14,.07,.03,.01]}
  near(mass(faced(style,miss),'r'),mass(populationPolicy(style,miss,split),'r'))
}
assert.throws(()=>populationAction('unknown',miss,base,()=>.2),/profile/)
for (const x of [1,-.01,NaN,Infinity]) assert.throws(()=>populationAction('reg',miss,base,()=>x),/random/)
for (const b of [
  {actions:['x'],prob:[1]}, {actions:['r0'],prob:[1]}, {actions:['r17'],prob:[1]},
  {actions:['r592'],prob:[1]}, {actions:['c','c'],prob:[.4,.6]}, {actions:['c'],prob:[.2]},
  {actions:['f','c'],prob:[1.2,-.2]}, {actions:['f'],prob:[NaN]}, {actions:[],prob:[]},
]) assert.throws(()=>populationPolicy('reg',miss,b))
for (const v of [
  {...miss,hole:['Ks','Ks']}, {...miss,hole:['Qx','Th']}, {...miss,board:flop.board},
  {...miss,legal:{call:18,raise:false}}, {...miss,legal:{call:0,raise:false}},
]) assert.throws(()=>populationPolicy('reg',v,base))
console.log('WPK9 population OK — solver-backed calibration, sizing, no hidden cards, legal actions')
