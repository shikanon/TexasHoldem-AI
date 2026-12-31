import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {HybridBook} from '../tools/wpk9_hybrid/belief.mjs'
import {hybridLineup} from '../tools/wpk9_hybrid/controller.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'

const dealer=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
const hand=actions=>dealer.request({op:'complete',button:8,stack:Array(9).fill(600),actions})
const fold=(...seats)=>seats.map(s=>[s,'f'])
const names=Array.from({length:9},(_,i)=>'test-'+i)
const missing=Array(9).fill(null),one=missing.with(2,'member')
const begin=(book,roster=one)=>book.begin({hand:book.completed+1,roster})
const state={seat:0,button:8,board:''}
const seq=readFileSync(new URL('../versions/wpk9-v2/examples/session.jsonl',import.meta.url),'utf8').trim().split('\n').map(JSON.parse)
const q=seq.at(-1)
delete q.hand
let paid,pass,receipts=[]
try{
  paid=await hand([[2,'r18'],...fold(3,4,5,6,7,8,0,1)])
  pass=await hand(fold(2,3,4,5,6,7,8,0))
  for(const {hand,...row} of seq.filter(x=>x.op==='complete'))
    receipts.push({...await dealer.request(row),sequence:hand})
}finally{dealer.close()}

assert.throws(()=>new HybridBook('active'))
for(const mode of ['recover','initiative']){
  const book=new HybridBook(mode),first=begin(book)
  assert.ok(!first.project(state).trust.some(Boolean))
  assert.throws(()=>first.commit({...paid,sequence:2}))
  assert.throws(()=>first.commit({...paid,roster:names}))
  first.commit(paid)
  assert.throws(()=>first.project(state))
  assert.throws(()=>first.commit(paid))
  const next=begin(book),early=next.project(state)
  assert.ok(early.trust[2]>0&&early.trust[2]<.10)
  next.commit(paid)
  for(let j=2;j<125;j++)begin(book).commit(paid)
  const t=begin(book),stable=t.project(state)
  assert.ok(stable.trust[2]>.90)
  assert.equal(stable.pressure[2]>0,mode==='initiative')
  assert.equal(t.profile(2).metrics.fold3bet.observations,0)
  stable.counts[2][0]=0
  assert.ok(t.project(state).counts[2][0]>0)
  t.commit(pass)
  for(let j=0;j<9;j++)begin(book).commit(pass)
  const changed=begin(book),shift=changed.project(state)
  assert.ok(shift.correction>stable.correction+.05)
  assert.ok(shift.trust[2]<stable.trust[2])
  assert.ok(shift.counts[2][3]/shift.counts[2][2]<.50)
  changed.commit(pass)
  for(let j=0;j<220;j++)begin(book).commit(pass)
  const moved=begin(book,missing.with(6,'member').with(2,'new'))
  const m=moved.project(state)
  assert.equal(moved.profile(6).hands,356)
  assert.ok(m.trust[6]>.8&&m.correction<shift.correction)
  assert.equal(m.trust[2],0)
  assert.ok(!moved.project({...state,seat:6}).counts.flat().some(Boolean))
  moved.commit(pass)
  const ambiguous=begin(book,one.with(5,'member'))
  assert.ok(!ambiguous.project(state).trust.some(Boolean))
  ambiguous.commit(paid)
  const back=begin(book)
  assert.equal(back.profile(2).hands,357)
  back.commit(paid)
  for(let j=0;j<4000;j++)begin(book,missing).commit(pass)
  assert.ok(begin(book).project(state).trust[2]<.02)

  const game=hybridLineup({roster:names,mode})
  try{
    const agent=game.players[q.seat]
    let mixed=false
    for(const r of receipts){
      const x=await agent.analyze(q),f=x.fusion
      assert.equal(f.trust[q.seat],0)
      assert.equal(f.observed,r.sequence-1)
      assert.ok(f.weight<=.93*f.confidence+1e-7&&f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5)
      assert.ok(x.prob.every((p,k)=>p+1e-6>=.07*f.reference[k]))
      if(r.sequence===1)assert.deepEqual(x.prob,f.reference)
      if(r.sequence<=10&&f.weight>0)mixed=true
      game.complete(r,r===receipts.at(-1)?undefined:names)
    }
    assert.ok(mixed)
    const lost=await agent.analyze(q)
    assert.ok(!lost.fusion.trust.some(Boolean)&&!lost.fusion.weight)
    assert.deepEqual(lost.prob,lost.fusion.reference)
  }finally{game.close()}
}
console.log('Hybrid public evidence, identity, drift, memory loss and local risk constraints passed')
