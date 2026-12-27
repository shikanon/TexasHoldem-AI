import assert from 'node:assert/strict'
import { Adapt } from '../tools/wepoker9_adapt.mjs'
import { Worker } from '../tools/wepoker9_worker.mjs'

const players=Array.from({length:9},(_,seat)=>({seat,user_id:'00000999999999999999999'+seat}))
const folds=n=>Array.from({length:n},(_,i)=>[2+i,'f'])
const room={profile:'wpk9-each-1sb',sb:3,bb:6,button:8,mode:'flop_only',rounding:'floor',
  allocation:'proportional',stack:Array(9).fill(600)}
const pre={...room,seat:0,hole:'Ad4c',board:'',actions:folds(7)}
const panel={actions:['f','c','r15','r36'],prob:[.30,.30,.28,.12],pot:36,call:3}
const checks=(a,b)=>[[a,'x'],[b,'x']]
const sbRaise=[...folds(7),[0,'r15']]
const postPrefix=[...folds(6),[8,'r18'],[0,'f'],[1,'c'],[1,'x']]
const flop={...room,seat:8,hole:'Jd5c',board:'Ks8s2d',actions:postPrefix}
const postPanel={actions:['x','r22','r49'],prob:[.52,.30,.18],pot:66,call:0}
const worker=new Worker()
async function settle(actions,showdown) {
  const show=Array(9).fill(null)
  if (showdown) {
    show[1]='Js5d'
    show[showdown[0]]='9dAc'
  }
  const raw=await worker.request({...room,op:'settle',actions,show,
    board:showdown ? 'Ks8s2d4hTc' : actions.at(-1)[0]===1 && actions.at(-2)[0]===8 ? 'Ks8s2d' : ''})
  return {button:8,bb:6,live:raw.live,saw_flop:raw.saw_flop,actions:raw.actions}
}
const limps=[...folds(5),[7,'c'],[8,'c']]
let fold,call,postFold,postCall,twoLimpers
try {
  fold=await settle([...sbRaise,[1,'f']])
  call=await settle([...sbRaise,[1,'c'],...Array(3).fill(checks(0,1)).flat()],[0])
  postFold=await settle([...postPrefix,[8,'r22'],[1,'f']])
  postCall=await settle([...postPrefix,[8,'r22'],[1,'c'],...Array(2).fill(checks(1,8)).flat()],[8])
  twoLimpers=await settle([...limps,[0,'r30'],[1,'f'],[7,'f'],[8,'f']])
} finally {worker.close()}

function train(learner,hero,from,to,receipt,roster=players) {
  for (let sequence=from;sequence<=to;sequence++) {
    const safe={...receipt,sequence,
      get board(){ throw Error('dealer-only board') },
      get show(){ throw Error('opponent cards') },
      get net(){ throw Error('privileged outcome') }}
    assert.equal(learner.observe({players:roster,hero,receipt:safe}),true)
  }
}
function policy(learner,q=pre,base=panel,people=players) {
  const original=structuredClone(base)
  const r=learner.policy({players:people,hero:q.seat,q,base})
  assert.deepEqual(base,original)
  assert.deepEqual(r.actions,base.actions)
  const sum=xs=>xs.reduce((a,b)=>a+b,0)
  assert.ok(r.prob.every(x=>Number.isFinite(x) && x>=0 && x<=1))
  assert.ok(Math.abs(sum(r.prob)-1)<1e-10)
  assert.ok(r.weight>=0 && r.weight<=.05)
  assert.ok(Math.abs(sum(r.prob.map((p,i)=>Math.abs(p-base.prob[i])))/2-r.weight)<1e-10)
  if (!r.weight) assert.deepEqual(r.prob,base.prob)
  return r
}
const learner=new Adapt()
assert.equal(policy(learner).weight,0)
train(learner,0,1,19,fold)
assert.equal(policy(learner).weight,0)
assert.equal(learner.observe({players,hero:0,receipt:{...fold,sequence:19}}),false)
assert.equal(policy(learner).weight,0)
assert.throws(()=>learner.observe({players,hero:0,receipt:{...fold,sequence:21}}),/missing/)
assert.throws(()=>learner.observe({players,hero:0,receipt:{...fold,sequence:20,live:[0,1]}}),/live/)
train(learner,0,20,60,fold)
const steal=policy(learner)
assert.equal(steal.reason,'late_steal')
assert.ok(steal.prob[2]>panel.prob[2] && steal.prob[0]<panel.prob[0])
assert.deepEqual(policy(learner,pre,panel,players.slice().reverse()),steal)
const switched=players.with(1,{seat:1,user_id:'new-user'})
for (const ids of [switched,players.with(1,{seat:1,user_id:null}),
    players.with(1,{seat:1,user_id:players[3].user_id}),
    players.with(1,{seat:1,user_id:players[2].user_id}).with(2,{seat:2,user_id:players[1].user_id})])
  assert.equal(policy(learner,pre,panel,ids).weight,0)
assert.equal(policy(learner,{...pre,mode:'every_hand'}).weight,0)
assert.equal(policy(learner,{...pre,stack:room.stack.with(1,50)}).weight,0)
assert.equal(policy(learner,pre,{...panel,prob:[1,0,0,0]}).weight,0)
train(learner,0,61,68,call)
assert.equal(policy(learner).weight,0) // recent trend reversal
train(learner,0,69,69,call,switched)
assert.equal(policy(learner,pre,panel,switched).weight,0)
assert.equal(policy(learner).weight,0)
const loose=new Adapt()
train(loose,0,1,50,call)
assert.equal(policy(loose).reason,'reduce_light_open')
assert.equal(policy(loose,{...pre,hole:'AsAh'}).reason,'value_open')
const aggressive=new Adapt()
train(aggressive,1,1,50,fold)
const defend={...pre,seat:1,hole:'AhJs',actions:sbRaise}
const defence={actions:['f','c','r45'],prob:[.35,.45,.2],call:9,pot:48}
assert.equal(policy(aggressive,defend,defence).reason,'wide_open')
const table=new Adapt()
const isolate={...pre,actions:limps}
const isoPanel={...panel,pot:48,actions:['f','c','r27','r46']}
train(table,0,1,19,twoLimpers)
assert.equal(policy(table,isolate,isoPanel).weight,0)
train(table,0,20,50,twoLimpers)
const iso=policy(table,isolate,isoPanel)
assert.equal(iso.reason,'reduce_light_isolation')
assert.ok(iso.weight>0 && iso.weight<=.0125 && iso.prob[1]>isoPanel.prob[1] && iso.prob[3]<isoPanel.prob[3])
assert.equal(policy(table,{...isolate,hole:'AsAh'},isoPanel).weight,0)
assert.equal(policy(table,{...isolate,actions:[...folds(6),[8,'c']]},isoPanel).weight,0)
assert.equal(policy(table,{...isolate,actions:[...folds(5),[7,'r15'],[8,'c']]},defence).weight,0)
const field=new Adapt()
train(field,8,1,50,call)
const fieldPanel={...panel,prob:[.30,.58,0,.12],call:6}
const trim=policy(field,{...pre,seat:8,actions:folds(6)},fieldPanel)
assert.equal(trim.reason,'reduce_field_open')
assert.ok(trim.weight>0 && trim.weight<=.0125 && trim.prob[0]>.30 && trim.prob[2]===0)
const cash=new Adapt()
train(cash,0,1,50,fold)
assert.equal(policy(cash,{...pre,mode:'fixed100'}).weight,0)

const bettor=new Adapt()
train(bettor,8,1,15,postFold)
assert.equal(policy(bettor,flop,postPanel).weight,0)
train(bettor,8,16,50,postFold)
assert.equal(policy(bettor,flop,postPanel).reason,'small_bluff')
assert.equal(policy(bettor,{...flop,hole:'Js5s'},postPanel).weight,0)
assert.equal(policy(bettor,flop,{...postPanel,actions:['x','r23','r49']}).weight,0)
assert.equal(policy(bettor,{...flop,board:'Ks8s2d4h'},postPanel).weight,0)
assert.equal(policy(bettor,{...flop,actions:postPrefix.filter(([s])=>s!==7)},postPanel).weight,0)
const value=new Adapt()
train(value,8,1,50,postCall)
assert.equal(policy(value,flop,postPanel).reason,'reduce_bluff')
assert.equal(policy(value,{...flop,hole:'KhAc'},postPanel).reason,'value_bet')
console.log('WPK9 adapt OK — verified public receipts, bounded shifts, drift, seats, street and size')
