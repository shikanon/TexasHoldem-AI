// The integrated path must reproduce the old solver followed by the
// appropriate observer whenever the decision has a fully computed estimate.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {snapshot,rules,loadRoom} from '../tools/wpk9_v2/engine.mjs'
import {countEvents} from '../tools/wpk9_session/controller.mjs'
import {engines,createAgent} from '../tools/wpk9_field/controller.mjs'
import {bridge} from '../tools/wpk9_table/agent.mjs'
import {seatAgent,engine} from '../tools/wpk9_combined/controller.mjs'
import {FullTable} from '../tools/wpk9_combined/cli.mjs'

const withPre=process.argv[2]!=='--early'
const items=readFileSync('versions/wpk9-v2/examples/session.jsonl','utf8').trim().split('\n').map(JSON.parse)
const ref=new Worker({binary:'build/wpk2_public'})
const old=engines(),base=engine('plain'),adapt=engine('field')
const only=engine('heads')
const deep=withPre?engine('full'):null
const table=withPre?bridge(loadRoom(0).file):null
const receipts=[],cases=[]
const hand=items.at(-1)
const rows=Array.from({length:9},()=>Array(24).fill(0))
const project=reply=>[reply.action,reply.prob]
const sample=(seat,actions,board='')=>snapshot({...rules[0],seat,actions,board,button:8,
  hole:'AcJd',stack:Array(9).fill(600),seed:86154321})
let count=0,heads=0,multi=0,first=0
try{
  for(const {hand,...q} of items.slice(1,-1)){
    const event=await ref.request(q)
    const receipt={...event,sequence:hand}
    const obs=countEvents(receipt)
    for(let a=0;a<9;a++)for(let j=0;j<24;j++)rows[a][j]=rows[a][j]*.976+obs[a][j]
    receipts.push(receipt)
  }
  for(let n=1;n<=5;n++){
    const actor=11-n
    cases.push(sample(actor%9,[[2,'r18'],...Array.from({length:actor-3},(_,i)=>[(3+i)%9,'f'])]))
    const live=Array.from({length:n-1},(_,j)=>9-(n-1)+j)
    const opening=[[2,'r18'],...[3,4,5,6,7,8].map(k=>[k,live.includes(k)?'c':'f']),[0,'f'],[1,'c']]
    const next=[1,2,...live].map(i=>[i,'x'])
    cases.push(sample(2,[...opening,[1,'x']],'Js2h9d'))
    cases.push(sample(2,[...opening,...next,[1,'r50']],'Js2h9dQs'))
    cases.push(sample(2,[...opening,...next,...next,[1,'r50']],'Js2h9dQs4c'))
  }
  cases.push(sample(2,[]),sample(3,[[2,'r18']]),sample(4,[[2,'c'],[3,'c']]))
  const {hand:h,...other}=hand
  cases.push(snapshot(other))
  for(const q of cases){
    const reference=await old.primary.analyze(q)
    const a=createAgent(q.seat,old,'both')
    const workers=[base,only,adapt,...(deep?[deep]:[])].map(w=>seatAgent(q.seat,w))
    const [plain,duel,field,full]=workers
    try{
      assert.deepEqual(project(await field.analyze(q)),project(reference))
      for(const r of receipts){
        for(const agent of [a,...workers])agent.observe(r)
      }
      const orig=await plain.analyze(q)
      assert.deepEqual(project(orig),project(reference))
      const staged=await a.decide({q,sequence:15,base:reference})
      const one=await field.analyze(q)
      assert.ok(!one.limited&&!staged.fallback)
      assert.deepEqual(project(one),project(staged))
      assert.deepEqual(project(await duel.analyze(q)),project(one.route==='multi'?reference:one))
      heads+=Number(one.route==='heads')
      multi+=Number(one.route==='multi')
      if(full){
        const complete=await full.analyze(q)
        if(complete.route==='table'){
          const {seat,actions,button,hole,stack}=q
          const counts=rows.map((row,i)=>i===seat?Array(24).fill(0):row)
          const t=await table.request({op:'table',counts,seat,actions,button,hole,stack})
          assert.ok(!reference.experiment.searched&&t.use)
          assert.deepEqual(complete.prob,t.prob)
          assert.deepEqual(complete.actions,t.actions)
          first++
        }else assert.deepEqual(project(complete),project(one))
      }
      count++
    }finally{a.close();for(const w of workers)w.close()}
  }
  const cli=new FullTable(hand.seat,'field')
  try{
    const cold=await cli.accept({...hand,hand:1})
    assert.equal(cold.action,'r116')
    for(const r of items.slice(1,-1))await cli.accept(r)
    assert.fail('changed action history accepted')
  }catch(e){assert.match(e.message,/changed public action history/)}
  finally{cli.close()}
  const app=new FullTable(hand.seat,'field')
  try{
    for(const r of items.slice(1,-1))await app.accept(r)
    const prediction=await app.accept(hand)
    assert.equal(prediction.action,'x')
    assert.equal(prediction.route,'heads')
    assert.equal(prediction.historyHands,14)
    assert.equal(prediction.known,1)
    await assert.rejects(app.accept({...hand,show:[]}))
    await assert.rejects(app.accept({...hand,seat:8}))
    await assert.rejects(app.accept({...hand,counts:rows}))
    await assert.rejects(app.accept({...hand,mode:'fixed100'}))
    await assert.rejects(app.accept({...hand,hand:16}))
  }finally{app.close()}
  const q=cases[7],counts=rows.map((r,i)=>i===q.seat?Array(24).fill(0):r)
  const req={...q,op:'observed',counts,completed:14}
  for(const extra of [{otherHole:'AsAd'},{counts:rows},{completed:0},{mode:'every_hand'},
    {counts:[...counts.slice(1),[-1,1]]},{iterations:0}]){
    await assert.rejects(adapt.request({...req,...extra}))
  }
  assert.ok(heads>=4&&multi>=16&&(!withPre||first>=3))
  console.log('PASS integrated parity',{count,heads,multi,first})
}finally{for(const w of [ref,old,base,only,adapt,deep,table])w?.close()}
