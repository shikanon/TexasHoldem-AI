import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {contextLineup,contextSeat,project} from '../tools/wpk9_context/controller.mjs'
import {prepare,controls,candidates} from '../tools/wpk9_context/protocol.mjs'
import {sha} from '../tools/wpk9/config.mjs'
import {ContextModel} from '../tools/wpk9_context/predict.mjs'

const example=new URL('../versions/wpk9-v2/examples/session.jsonl',import.meta.url)
const stream=readFileSync(example,'utf8').trim().split('\n').map(JSON.parse)
const {hand,...q}=stream.at(-1)
const log=[]
const reader=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
try{
  for(const {hand:sequence,...msg} of stream.filter(x=>x.op==='complete'))
    log.push({...await reader.request(msg),sequence})
}finally{reader.close()}

const ids=Array.from({length:9},(_,i)=>'member-'+i)
assert.throws(()=>contextLineup({version:0}))
assert.throws(()=>contextSeat(2,'active'))
const versionResults=[]
const target=q.seat
for(const version of [1,2,3]){
  const table=contextLineup({version,roster:ids}),p=table.players[target]
  try{
    const first=await p.analyze(q)
    assert.equal(first.fusion.weight,0)
    assert.equal(first.fusion.context,0)
    assert.equal(first.fusion.worlds,0)
    assert.throws(()=>table.complete({...log[0],sequence:3},ids))
    for(const r of log)table.complete(r,ids)
    const x=await p.analyze(q)
    const f=x.fusion
    assert.equal(f.contextVersion,version)
    assert.equal(f.trust[target],0)
    assert.equal(f.observed,log.length)
    assert.ok(f.context>0&&f.weight>0&&f.weight<=.93*f.confidence+1e-7)
    assert.ok(x.prob.every((v,i)=>v+1e-6>=.07*f.reference[i]))
    // This public flop is heads-up. A robust multiway overlay must leave it alone.
    assert.equal(f.worlds,0)
    assert.equal(version===1,f.personal===0)
    assert.deepEqual((await p.analyze({...q,undealt:'Qh',otherPlayer:'ignore',outcomes:[3]})).prob,x.prob)
    versionResults.push(x)
    // A known mover keeps the same history. The former occupant and unknown
    // identities cannot inherit it, even if this was the last aggressor.
    table.complete({...log[0],sequence:hand},ids.with(4,ids[3]).with(3,null))
    assert.equal(table.profiles(target)[3].hands,0)
    assert.equal(table.profiles(target)[4].hands,hand)
    table.complete({...log[0],sequence:hand+1},Array(9).fill(null))
    const lost=await p.analyze(q)
    assert.ok(!lost.fusion.trust.some(Boolean)&&!lost.fusion.context&&!lost.fusion.personal)
    assert.deepEqual(lost.prob,lost.fusion.reference)
    await assert.rejects(()=>table.players[0].analyze(q))
    assert.throws(()=>table.complete({...log[0],sequence:hand+1},ids))
  }finally{table.close()}
}
assert.deepEqual(versionResults[0].fusion.reference,versionResults[1].fusion.reference)
assert.deepEqual(versionResults[1].prob,versionResults[2].prob)
const forecast=new ContextModel({hero:2})
const prefix=[[3,0,1,0,false,18,54,true,8],[4,0,1,1,false,18,72,true,8],
  [4,1,0,0,false,0,90,true,3],[4,1,1,1,true,45,180,true,3]]
const trust=Array(9).fill(.8).with(3,0)
const {local,context}=project(forecast,1,8,trust,prefix)
assert.equal(context,3)
assert.deepEqual(local[3],Array(9).fill(-1))
assert.ok(local[4][0]>=local[4][1]&&local[4][1]===local[4][4])
assert.ok(local[4][6]>0&&local[4][7]+local[4][8]<1)
assert.equal(local[4][2],-1)
assert.equal(local[4][5],-1)
const player=contextSeat(target,'v1')
try{
  for(const r of log)player.observe(r)
  const scored=player.stats().forecast[0]
  const count=log.reduce((n,r)=>n+r.actions.filter(a=>a.seat!==target).length,0)
  assert.equal(Object.values(scored).reduce((n,row)=>n+row.n,0),count)
  assert.ok(Object.values(scored).every(r=>r.personal>0&&r.shared>0))
}finally{player.close()}

const snapshotURL=new URL('../.local/wpk2/FullExam1/seed.json',import.meta.url)
import {existsSync} from 'node:fs'
if(existsSync(snapshotURL)){
  const seed=JSON.parse(readFileSync(snapshotURL))
  const a=prepare(seed,false,true),b=prepare(seed)
  assert.equal(a.config.blocks,64)
  assert.equal(a.config.hands,500)
  assert.deepEqual(Object.keys(a.config.arms),[...controls,...candidates])
  assert.deepEqual({...a.config,arms:b.config.arms},b.config)
  assert.notEqual(sha(a),sha(prepare(seed,true,true)))
  assert.throws(()=>prepare({...seed,through:500}))
}
console.log('PASS contexts, player binding, public input, confidence bounds, matched heads-up and trial design')
