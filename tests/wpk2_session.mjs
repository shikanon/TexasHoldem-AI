import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {Session} from '../tools/wpk9_session/cli.mjs'
import {countEvents,engines,tracker} from '../tools/wpk9_session/controller.mjs'
import {countEvents as original,bridge,createObserver} from '../tools/wpk9_history/agent.mjs'
import {loadRoom} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'

const rows=readFileSync('versions/wpk9-v2/examples/session.jsonl','utf8').trim().split('\n').map(JSON.parse)
const {seat}=rows[0],first=rows[1],decision=rows.at(-1)
assert.equal(decision.hand,15)
const closed=rows.slice(1,-1)
const q={...decision}
delete q.hand
const app=new Session(seat)
const reader=new Worker({binary:'build/wpk2_public'})
const peer=bridge(loadRoom(0).file)
const runtime=engines()
const originalAgent=createObserver(seat,850,peer)
const a=tracker(seat,runtime.extra)
try{
  await assert.rejects(app.accept({...first,hand:2}))
  await assert.rejects(app.accept({...first,hole:'4c4s'}))
  await assert.rejects(app.accept({...first,receipt:{}}))
  await assert.rejects(app.accept({...first,actions:first.actions.slice(0,2)}))
  await assert.rejects(app.accept({...first,actions:[[7,'c']]}))
  assert.equal(app.stats.hands,0)
  const plain=await runtime.primary.analyze(q)
  const legal={call:plain.call,raise:!!plain.raise_to,min:plain.raise_to?.[0],max:plain.raise_to?.[1]}
  const probe={q,base:plain,legal,u:q.seed/2**31,seat}
  let early=0
  for(const item of closed){
    const {hand,...summary}=item
    assert.equal(item.hand,app.stats.hands+1)
    const result=await app.accept(item)
    assert.deepEqual(result,{hand,completed:true})
    await assert.rejects(app.accept(item))
    const receipt={...await reader.request(summary),sequence:hand}
    assert.deepEqual(countEvents(receipt),original(receipt))
    const noPrivate=new Proxy(receipt,{get(o,k){
      assert.ok(['button','bb','actions','live','saw_flop','sequence'].includes(k))
      return o[k]
    }})
    originalAgent.observe(noPrivate)
    a.observe(noPrivate)
    const view={...probe,sequence:hand+1}
    const old=await originalAgent.decide(view),now=await a.decide(view)
    assert.equal(now.action,old.action)
    if(hand<10){assert.equal(now.adapted,false);early++}
  }
  assert.equal(early,9)
  assert.equal(a.stats().changed,originalAgent.stats().changed)
  for(const bad of [{mode:'fixed100'},{seat:8},{hole:'4d4d'},{show:['KsKc']},
                    {hand:16},{budget_ms:1000},{iterations:200}])
    await assert.rejects(app.accept({...decision,...bad}))
  const r=await app.accept(decision)
  assert.equal(r.adapted,true)
  assert.equal(r.action,'x')
  assert.equal(r.baseAction,'r116')
  assert.equal(r.opponent,4)
  assert.equal(r.historyHands,14)
  assert.deepEqual(r.actions,plain.actions)
  assert.deepEqual(r.baseProb,plain.prob)
  assert.ok(Math.abs(r.prob.reduce((x,y)=>x+y,0)-1)<1e-6)
  await assert.rejects(app.accept({...decision,hole:'Qc7h'}))
  await assert.rejects(app.accept({...decision,button:7}))
  await assert.rejects(app.accept({...decision,actions:decision.actions.slice(0,-1)}))
  assert.deepEqual((await app.accept(decision)).prob,r.prob)
  const fresh=new Session(seat)
  try{
    const cold=await fresh.accept({...decision,hand:1})
    assert.equal(cold.historyHands,0)
    assert.equal(cold.adapted,false)
    assert.equal(cold.action,plain.action)
  }finally{fresh.close()}
  await assert.rejects(fresh.accept({...decision,hand:1}))
}finally{app.close();reader.close();peer.close();runtime.close();a.close();originalAgent.close()}
for(const input of ['{"seat":2,"op":"start","\\u0073eat":0}','{"op":"start","seat":1,"leak":{}}']){
  const cli=spawnSync(process.execPath,['tools/wpk9_session/cli.mjs'],{input,encoding:'utf8'})
  assert.equal(cli.status,1)
  assert.ok(JSON.parse(cli.stdout).error)
}
console.log('PASS session: public receipts, cold start, model parity, observation order and reset')
