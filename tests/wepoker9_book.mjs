import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildBook, BookWorker } from '../tools/wepoker9_book.mjs'

const dir=mkdtempSync(join(tmpdir(),'wpk9-book-'))
const file=join(dir,'book.json'), binary=join(dir,'fixture.mjs')
const legal={call:6,raise:true,min:12,max:597}
const q={profile:'wpk9-each-1sb',sb:3,bb:6,button:8,stack:Array(9).fill(600),
  mode:'flop_only',rounding:'floor',allocation:'proportional',actions:[],op:'decide',
  continuation:'multiway',seat:2,board:'',hole:'AcAh',seed:42,iterations:2,budget_ms:1200}
const opts={binary}
const opened=[]
function load(path,options) {
  const worker = new BookWorker(path,options)
  opened.push(worker)
  return worker
}
try {
  // Two tiny runs against the real C++ engine cannot qualify. A miss must
  // use the ordinary engine, including its decision and legality validation.
  const probe=join(dir,'probe.json')
  const smoke=await buildBook(probe,{iterations:2})
  assert.equal(smoke.stable_classes,0)
  assert.deepEqual(smoke.attempts.map(a=>a.status),['accepted','accepted'])
  const real=load(probe)
  const ordinary=await real.decide(q,legal)
  assert.equal(ordinary.method,'wpk9_multiway_v3')
  assert.equal(real.stats.misses,1)
  real.close()
  await assert.rejects(buildBook(file,{hole:'AcAh'}),/private/)
  await assert.rejects(buildBook(file,{seeds:[17,17]}),/duplicate/)
  await assert.rejects(buildBook(file,{seeds:[17]}),/invalid search/)

  // Synthetic public samples test the statistical gates without a long solve.
  writeFileSync(binary,`#!${process.execPath}
import {createInterface} from 'node:readline'
for await (const line of createInterface({input:process.stdin})) {
  const q=JSON.parse(line)
  const header={request_id:q.request_id,actor:2,call:6,pot:36,raise_to:[12,597]}
  if (q.op==='decide') {
    console.log(JSON.stringify({...header,action:'c',method:'ordinary'}))
    continue
  }
  if (q.op!=='solve' || q.board!=='' || !['research','multiway'].includes(q.continuation) ||
      ['hole','seat','user_id','show'].some(k=>k in q)) process.exit(1)
  const a=q.seed===17
  const row=(visits,p)=>({visits,prob:[p,1-p,0,0]})
  const rows={AA:row(a ? 8 : 24,a ? .3 : .5),QQ:row(16,a ? .3 : .51),JJ:row(a ? 7 : 25,.1),
    KK:row(a ? 15 : 16,.3),AKs:{visits:16,prob:[0,0,1,0]},AKo:{visits:16,prob:[0,0,0,1]}}
  if (a) rows['22']=row(35,.3)
  const r={...header,method:'wpk9_multiway_v3',leaf:'multiway',limited:false,
    iterations:113,actions:['f','c','r12','r597'],rows}
  if (q.continuation==='research') {
    r.method='wpk9_research_v4'
    r.leaf='range_weighted'
    for (const x of Object.values(rows)) x.effective_visits=x.visits
    rows.AA.effective_visits=a?6:18
    rows.AKs.effective_visits=11
    rows.AKo.effective_visits=a?5:16
    if (q.seed===36) rows.AA.effective_visits=30
  }
  if (q.seed===30) r.limited=true
  if (q.seed===31) r.actions.push('r600')
  if (q.seed===32) r.rows.AA.prob=[1,1,0,0]
  if (q.seed===33) r.method='other'
  if (q.seed===34) r.iterations=112
  if (q.seed===35) r.actor=3
  console.log(JSON.stringify(r))
}
`,{mode:0o700})
  const report=await buildBook(file,{iterations:113,seeds:[17,29,30,31,32,33,34]},opts)
  assert.deepEqual(report.attempts.map(r=>r.status),
    ['accepted','accepted','limited','invalid','invalid','invalid','invalid'])
  assert.deepEqual(report.stable.sort(),['AA','AKo','AKs'])
  assert.equal(report.supported_classes,4)
  assert.ok(!readFileSync(file,'utf8').includes('hole'))
  await assert.rejects(buildBook(file,{iterations:113},opts),/EEXIST/)
  await assert.rejects(buildBook(join(dir,'other.json'),{iterations:113,seeds:[17,35]},opts),/inconsistent/)
  const worker=load(file,opts)
  const reply=await worker.decide(q,legal)
  assert.equal(reply.method,'wpk9_book_v1')
  assert.equal(reply.visits,32)
  assert.equal(reply.seeds,2)
  assert.ok(Math.abs(reply.max_tv-.2)<1e-12)
  assert.ok(Math.abs(reply.prob[0]-.45)<1e-12)
  assert.deepEqual(await worker.decide(q,legal),reply)
  reply.actions.length=0
  reply.prob.length=0
  assert.equal((await worker.decide({...q,hole:'KhAh'},legal)).action,'r12')
  assert.equal((await worker.decide({...q,hole:'AhKd'},legal)).action,'r597')
  const sampled=new Set()
  for (let seed=0; seed<32; seed++) sampled.add((await worker.decide({...q,seed},legal)).action)
  assert.deepEqual([...sampled].sort(),['c','f'])
  for (const change of [{hole:'QcQh'},{hole:'JcJh'},{hole:'KhKd'},{hole:'2s2c'},{hole:'AcAc'},
    {hole:'ZcAh'},{mode:'fixed100'},{rounding:'ceil'},{allocation:'main_first'},{sb:2},{bb:8},
    {profile:'wpk9-each-1bb'},{stack:[599,...q.stack.slice(1)]},{actions:[[2,'c']]},{button:7},
    {seat:3},{continuation:'rollout'},{board:'Ac5d3h'},{iterations:0}])
    assert.notEqual((await worker.decide({...q,...change},legal)).method,'wpk9_book_v1')
  for (const change of [{call:3},{raise:false},{min:14},{max:500}])
    assert.notEqual((await worker.decide(q,{...legal,...change})).method,'wpk9_book_v1')
  const v4=join(dir,'v4.json')
  const research=await buildBook(v4,{iterations:113,seeds:[17,29,36],continuation:'research'},opts)
  assert.deepEqual(research.stable,['AA'])
  assert.equal(research.attempts.at(-1).status,'invalid')
  const multi=load([file,v4],opts)
  const cached=multi.lookup({...q,continuation:'research'},legal)
  assert.equal(cached.effective_visits,24)
  assert.equal(cached.leaf,'range_weighted')
  assert.equal(multi.lookup(q,legal).leaf,'multiway')
  assert.equal(worker.lookup({...q,continuation:'research'},legal),undefined)
  assert.equal(multi.lookup({...q,hole:'KhAh',continuation:'research'},legal),undefined)
  assert.equal(load([file,file],opts).stats.stable_classes,0)
  const saved=readFileSync(file,'utf8')
  writeFileSync(file,saved.replace('flop_only','every_hand'))
  assert.equal(load(file,opts).stats.stable_classes,0)
  writeFileSync(file,saved)
  writeFileSync(binary,'\n// updated\n',{flag:'a'})
  assert.equal(load(file,opts).stats.stable_classes,0)
  assert.equal((await worker.decide(q,legal)).method,'ordinary')
  assert.equal(worker.stats.stable_classes,0)
  worker.close()
  assert.equal((await worker.decide(q,legal)).fallback,'worker closed')
} finally {
  for (const worker of opened) worker.close()
  rmSync(dir,{recursive:true})
}
console.log('WPK9 book OK — public solve, weighted rows, strict state, stability, stale and sparse fallback')
