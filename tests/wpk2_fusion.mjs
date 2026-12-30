import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {seatAgent,engine} from '../tools/wpk9_combined/controller.mjs'
import {fusedSeat,engineFusion,memory,policies,anchors} from '../tools/wpk9_fusion/controller.mjs'

const ref=new Worker({binary:'build/wpk2_public'}),solver=engineFusion(),reader=memory(),old=engine('plain')
const items=readFileSync('versions/wpk9-v2/examples/session.jsonl','utf8').trim().split('\n').map(JSON.parse)
const receipts=[]
const stats=[]
function rows(aggressive,seat=2){
  return Array.from({length:9},(_,k)=>{
    if(k===seat)return null
    let x=Array(24).fill(0)
    x[0]=x[2]=1
    if(k!==7||aggressive)x[1]=x[3]=1
    return x
  })
}
const req=(first,observations)=>({op:'update',seat:2,first,events:observations})
const cases=[]
const sample=(seat,actions,board='')=>snapshot({...rules[0],seat,actions,board,button:8,
  hole:'AcJd',stack:Array(9).fill(600),seed:86154321})
let cold=0,warm=0,shifts=0
const routes=new Set()
try{
  for(let j=0;j<250;j++){
    const x=await reader.request(req(j,[rows(j>=120)]))
    assert.equal(x.strength[2],0)
    assert.equal(x.alarms,x.details.reduce((s,t)=>s+t.resets,0))
    if(j<9)assert(x.strength.every(x=>x===0))
    for(const a of x.details)assert(Math.abs(a.weights.reduce((s,t)=>s+t,0)-1)<1e-10)
    stats.push(x)
  }
  assert(stats[10].strength[3]<stats[25].strength[3]&&stats[25].strength[3]<stats[90].strength[3])
  assert(stats[90].strength[3]>.95&&stats[90].details[3].age===91)
  assert.equal(stats[249].details[3].resets,0)
  const change=stats.findIndex(x=>x.details[7].resets>0)
  assert(change>119&&change<140)
  assert.equal(stats[change].strength[7],0)
  assert.equal(stats[change+9].strength[7],0)
  assert(stats[change+30].strength[7]>.5)
  assert.equal(stats[change].details[7].age,0)
  assert(stats[change].strength[3]>.98)
  const replay=await reader.request(req(0,Array.from({length:24},()=>rows(false))))
  assert.deepEqual(replay,stats[23])
  await assert.rejects(reader.request({...req(24,[rows(true)]),hole:'AhJd'}))
  await assert.rejects(reader.request(req(7,[rows(true)])))
  const bad=rows(true);bad[2]=Array(24).fill(0)
  await assert.rejects(reader.request(req(0,[bad])))
  for(const {hand,...q} of items.slice(1,-1)){
    const receipt=await ref.request(q)
    receipts.push({...receipt,sequence:hand})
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
  const {hand,...final}=items.at(-1)
  cases.push(snapshot(final))
  for(const q of cases){
    const other=seatAgent(q.seat,old)
    const base=await other.analyze(q)
    other.close()
    for(const [j,name] of policies.entries()){
      const a=fusedSeat(q.seat,solver,reader,name)
      try{
        const start=await a.analyze(q)
        assert.deepEqual(start.prob,base.prob)
        assert.equal(start.action,base.action)
        assert.equal(start.fusion.weight,0)
        cold++
        for(const receipt of receipts)a.observe(receipt)
        const seen=await a.analyze(q)
        const f=seen.fusion
        assert(!seen.limited)
        assert.equal(f.observed,14)
        assert.equal(f.trust[q.seat],0)
        assert.deepEqual(f.reference,base.prob)
        assert.equal(f.base,base.action)
        assert.equal(seen.actions.join(),base.actions.join())
        assert(f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&f.weight<=1-anchors[j]+1e-9)
        for(const [i,z] of seen.prob.entries())assert(z+1e-6>=f.reference[i]*anchors[j])
        const copy=await a.analyze({...q,seed:82925})
        // The same distribution may draw a different reference action.
        assert.deepEqual({...copy.fusion,base:f.base},f)
        assert.deepEqual(copy.prob,seen.prob)
        warm++
        shifts+=Number(f.tv>1e-5)
        routes.add(seen.route)
        await assert.rejects(a.analyze({...q,seat:(q.seat+1)%9}))
        assert.throws(()=>a.observe(receipts[0]))
      }finally{a.close()}
    }
  }
  assert(['multi','heads','table'].every(k=>routes.has(k))&&shifts>12)
  const test=fusedSeat(2,solver,reader,'active')
  const reader2=memory(),test2=fusedSeat(2,solver,reader2,'active')
  try{
    for(const r of receipts){
      test.observe(r)
      test2.observe({...r,hole:'TcTc',opponents:[[1,2]],board:'AhAsKd',net:[-1000,1000],fee:100,
        actions:r.actions.map(a=>({...a,hole:'JhJd',payout:Math.PI}))})
    }
    const a=await test.analyze(cases.at(-1))
    const b=await test2.analyze(cases.at(-1))
    assert.deepEqual(a.fusion,b.fusion)
    assert.deepEqual(a.prob,b.prob)
  }finally{test.close();test2.close();reader2.close()}
  console.log('PASS fusion',cold,'cold',warm,'warm',shifts,'adjusted distributions, change at hand',change+1)
}finally{solver.close();ref.close();reader.close();old.close()}
