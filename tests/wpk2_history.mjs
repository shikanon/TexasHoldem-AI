import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createObserver,countEvents,bridge} from '../tools/wpk9_history/agent.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {loadRoom,NinePlayer,rules} from '../tools/wpk9_v2/engine.mjs'

const [pre,flop,turn,river,jam]=readFileSync('versions/wpk9-v2/examples/public.jsonl','utf8')
  .trim().split('\n').map(s=>JSON.parse(s))
const host=new Worker()
const player=new NinePlayer(0)
const worker=bridge(loadRoom(0).file)
try{
  const receipt=await host.request({...rules[0],op:'settle',button:8,stack:pre.stack,
    actions:[...flop.actions,[2,'f']],board:flop.board,show:Array(9).fill(null)})
  const r={...receipt,button:8,bb:6}
  const counts=countEvents(r)
  assert.deepEqual(counts[1].slice(0,14),[1,1,1,0,0,0,1,0,1,0,0,0,1,1])
  assert.equal(counts[2][15],1)
  assert.equal(counts[3][7],1)
  assert.deepEqual(countEvents({...r,show:['AcAs'],net:null}),counts)
  assert.throws(()=>countEvents({...r,actions:[...r.actions,{seat:9}]}))
  assert.throws(()=>createObserver(9,400,worker))
  assert.throws(()=>createObserver(1,1001,worker))
  let captured
  const original=createObserver(2,0,{request(input){
    captured=structuredClone(input)
    return worker.request(input)
  }})
  const personal=createObserver(2,850,worker)
  const info=async q=>{
    const base=await player.analyze(q)
    const legal={call:base.call,raise:!!base.raise_to,min:base.raise_to?.[0],max:base.raise_to?.[1]}
    return {q:{...q,secret:'strip',others:['AcAs']},legal,base,u:q.seed/2**31}
  }
  const cold=await info(flop)
  assert.equal((await original.decide({...cold,sequence:1})).action,cold.base.action)
  assert.equal(captured,undefined)
  for(const x of [original,personal]){
    assert.throws(()=>x.observe({...r,sequence:2}))
    for(let i=1;i<=15;i++)x.observe({...r,sequence:i})
    assert.throws(()=>x.observe({...r,sequence:15}))
    await assert.rejects(x.decide({...cold,sequence:17}))
    const first=await info(pre)
    assert.equal((await x.decide({...first,sequence:16})).action,first.base.action)
  }
  for(const q of [flop,turn,river,jam]){
    const request={...await info(q),sequence:16}
    const plain=await original.decide(request)
    assert.equal(plain.fallback,undefined)
    assert.equal(plain.action,request.base.action)
    const v=await personal.decide(request)
    assert.equal(v.fallback,undefined)
    assert(request.base.actions.includes(v.action))
  }
  assert.equal(captured.opponent,1)
  assert.equal(captured.secret,undefined)
  assert.equal(captured.others,undefined)
  assert.equal(captured.counts.length,24)
  assert(Math.abs(captured.counts[0]-(1-.976**15)/.024)<1e-6)
  for(const patch of [{counts:[]},{counts:Array(24).fill(-1)},{opponent:3},{hidden:1},
    {weight:-1},{weight:1001},{hole:'AcAc'},{seat:0},{actions:pre.actions,board:''}]){
    await assert.rejects(worker.request({...captured,...patch}))
  }
  assert.equal((await worker.request(captured)).actor,2)
  assert.equal(original.stats().changed,0)
  assert.equal(personal.stats().adjusted,4)
  original.close()
  await assert.rejects(original.decide({...cold,sequence:16}))
  console.log('PASS public history, cold start, isolation, two-player gate and zero intervention')
} finally {
  host.close()
  player.close()
  worker.close()
}

