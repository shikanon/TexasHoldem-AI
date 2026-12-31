// Compare the discretized filter to an independent, continuous Beta oracle
// enumerating every possible sequence of changes on a short path.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {AdaptiveBook} from '../tools/wpk9_bayes/adaptive.mjs'
import {adaptiveLineup} from '../tools/wpk9_bayes/adaptive_controller.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const {mean:mu,strength:s}=JSON.parse(read('tools/wpk9_bayes/adaptive_priors.json')).metrics.vpip
const hazards=[.001,.01,.1]
const near=(x,y,eps=1e-8)=>assert.ok(Math.abs(x-y)<eps,`${x} differs from ${y}`)
function oracle(ys){
  let states=hazards.map(h=>({n:0,y:0,h,w:1/3,reset:false}))
  for(const y of ys){
    const next=[]
    for(const {h,n,y:sum,w} of states){
      const mean=(mu*s+sum)/(s+n)
      next.push({n:n+1,y:sum+y,h,w:w*(n?1-h:1)*(y?mean:1-mean),reset:false})
      if(n)next.push({n:1,y,h,w:w*h*(y?mu:1-mu),reset:true})
    }
    states=next
  }
  const avg=f=>states.reduce((a,r)=>a+f(r)*r.w,0)/states.reduce((a,r)=>a+r.w,0)
  return {n:avg(r=>(1-r.h)*r.n),mean:avg(r=>(1-r.h)*(r.y+mu*s)/(r.n+s)+r.h*mu),
    change:avg(r=>Number(r.reset)),speeds:hazards.map(h=>avg(r=>Number(r.h===h)))}
}
const referee=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
const hand=actions=>referee.request({op:'complete',button:8,stack:Array(9).fill(600),actions})
const fold=(...ids)=>ids.map(i=>[i,'f'])
const names=Array.from({length:9},(_,i)=>'mock-'+i)
const alone=Array(9).fill(null).with(2,names[2])
const start=(book,roster=alone)=>book.begin({hand:book.completed+1,roster})
const view={seat:0,button:8,board:''}
const seq=read('versions/wpk9-v2/examples/session.jsonl').trim().split('\n').map(JSON.parse)
const q=seq.at(-1)
delete q.hand
let paid,pass,three,receipts=[]
try{
  paid=await hand([[2,'r18'],...fold(3,4,5,6,7,8,0,1)])
  pass=await hand(fold(2,3,4,5,6,7,8,0))
  three=await hand([[2,'r18'],[3,'r54'],...fold(4,5,6,7,8,0,1,2)])
  for(const {hand,...row} of seq.filter(x=>x.op==='complete'))receipts.push({...await referee.request(row),sequence:hand})
}finally{referee.close()}

const b=new AdaptiveBook(),ys=[]
for(const y of [1,1,0,0,0,1,1,1,0]){
  const t=start(b),p=t.profile(2),m=p.metrics.vpip,o=oracle(ys)
  near(m.n,o.n)
  near(m.mean,o.mean)
  near(m.change,o.change)
  Object.values(p.speeds).forEach((x,i)=>near(x,o.speeds[i]))
  assert.equal(m.observations,ys.length)
  assert.equal(p.trust===0,!ys.length)
  assert.ok(m.low<=m.mean&&m.mean<=m.high)
  assert.equal(p.metrics.fold3bet.weight,0)
  assert.equal(p.metrics.af.n,0)
  assert.ok(Object.isFrozen(m)&&Object.isFrozen(p.types))
  assert.throws(()=>start(b))
  assert.throws(()=>t.commit({...paid,sequence:10000}))
  assert.throws(()=>t.commit({...pass,bb:12}))
  assert.throws(()=>t.commit({...paid,roster:names}))
  assert.equal(t.profile(2),p)
  t.commit(y?paid:pass)
  assert.throws(()=>t.profile(2))
  assert.throws(()=>t.commit(pass))
  ys.push(y)
}
const moved=start(b,alone.with(2,null).with(7,names[2]))
near(moved.profile(7).metrics.vpip.mean,oracle(ys).mean)
assert.equal(moved.profile(2).trust,0)
const v=moved.project(view)
assert.ok(v.trust[7]>0&&v.counts[7][0]>0)
v.counts[7][0]=9999
assert.ok(moved.project(view).counts[7][0]<10)
assert.ok(!moved.project({...view,seat:7}).trust.some(Boolean))
assert.doesNotMatch(JSON.stringify(v),/mock-|roster|user_id/)
moved.commit(pass)
const dup=start(b,alone.with(7,names[2]))
assert.equal(dup.profile(7).hands,0)
assert.ok(!dup.project(view).trust.some(Boolean))
dup.commit(paid)
const back=start(b)
assert.equal(back.profile(2).hands,10)
back.commit(paid)
const reset=start(b,alone.with(2,'different'))
assert.equal(reset.profile(2).hands,0)
assert.equal(reset.profile(2).trust,0)

const run=ys=>{
  const book=new AdaptiveBook()
  for(const y of ys)start(book).commit(y?paid:pass)
  return book
}
const history=Array(100).fill(1)
const high=run(history)
const hi=start(high)
const previous=hi.profile(2)
assert.ok(previous.metrics.vpip.weight>.75)
hi.commit(three)
const rare=start(high)
assert.equal(rare.profile(2).metrics.fold3bet.observations,1)
assert.ok(rare.profile(2).metrics.fold3bet.weight<.01)
rare.commit(pass)
for(let i=0;i<4;i++)start(high).commit(pass)
const retreat=start(high)
assert.ok(retreat.profile(2).trust<previous.trust/10)
assert.ok(retreat.profile(2).metrics.vpip.n<previous.metrics.vpip.n/5)
retreat.commit(pass)
for(let i=0;i<150;i++)start(high).commit(pass)
const reverse=start(high)
assert.ok(reverse.profile(2).metrics.vpip.weight>.75&&reverse.profile(2).metrics.vpip.mean<mu)
reverse.commit(pass)
for(let i=0;i<5000;i++)start(high,Array(9).fill(null)).commit(paid)
const stale=start(high).profile(2)
assert.ok(stale.metrics.vpip.n<2&&Math.abs(stale.metrics.vpip.mean-mu)<.003)
const clustered=Array.from({length:120},(_,n)=>Number(n>=60))
const alternating=Array.from({length:120},(_,n)=>n%2)
const late=start(run(clustered)).profile(2)
const interleaved=start(run(alternating)).profile(2)
assert.equal(late.hands,interleaved.hands)
assert.ok(late.metrics.vpip.mean>interleaved.metrics.vpip.mean+.2)
assert.notEqual(late.metrics.vpip.weight,interleaved.metrics.vpip.weight)

// Same public state at each checkpoint. Gains can change sign. A strong
// personal deviation alone must never override the utility check.
const game=adaptiveLineup({roster:names})
try{
  const agent=game.players[q.seat]
  let acceptedEarly=false,refused=false
  for(const r of receipts){
    const x=await agent.analyze(q)
    const f=x.fusion
    assert.equal(f.observed,r.sequence-1)
    assert.equal(f.trust[q.seat],0)
    if(f.weight>0&&r.sequence<=10)acceptedEarly=true
    if(f.gain<0&&f.confidence>0){
      assert.equal(f.weight,0)
      assert.equal(f.support,0)
      assert.deepEqual(x.prob,f.reference)
      refused=true
    }
    if(f.weight>0)near(f.support,f.gain**2/(f.gain**2+f.noise**2))
    assert.ok(f.weight<=.93*f.confidence*f.support+1e-7)
    if(r.sequence===1)assert.ok(!f.trust.some(Boolean)&&!f.weight)
    game.complete(r,r===receipts.at(-1)?undefined:names)
  }
  assert.ok(acceptedEarly&&refused)
  const x=await agent.analyze(q)
  assert.ok(!x.fusion.trust.some(Boolean))
  assert.equal(x.fusion.weight,0)
  assert.deepEqual(x.prob,x.fusion.reference)
  assert.throws(()=>game.complete(receipts.at(-1)))
  assert.throws(()=>game.complete({...receipts[0],sequence:15},[]))
  assert.ok(game.profiles(2).every(x=>!x||!x.hands))
  assert.equal(agent.stats().fallbacks,0)
}finally{game.close()}
assert.throws(()=>game.profiles(2))
console.log('PASS adaptive posterior, continuous oracle, identity, no age gate, drift, payoff support, risk limits')
