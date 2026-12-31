import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {Filter,encode,model,symbols,normalize,categorical} from '../tools/wpk9_recalibrated/filter.mjs'
import {RecalibratedBook} from '../tools/wpk9_recalibrated/book.mjs'
import {recalibratedLineup} from '../tools/wpk9_recalibrated/controller.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'

const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const spec=model(JSON.parse(read('tools/wpk9_recalibrated/fit.json')).params)
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,`${x} != ${y}`)
const small=model({hazard:.16,prior:[.42,.58],emission:[
  normalize(Array.from({length:symbols},(_,i)=>symbols-i)),
  normalize(Array.from({length:symbols},(_,i)=>1+i))
]})
// Enumerate all hidden-state paths, including hands with missing events.
// Compare next-observation probabilities before the current symbol is read.
const events=[0,4,6,-1,-1,1,2,10,7,12]
const filter=new Filter(small)
let paths=small.prior.map((w,k)=>({w,k}))
for(const [i,y] of events.entries()){
  const est=filter.forecast(i+1)
  const average=j=>paths.reduce((s,{k,w})=>s+w*small.moments[k][j],0)/paths.reduce((s,x)=>s+x.w,0)
  near(est.paid,average(0));near(est.raise,average(1))
  assert.ok(est.uncertainty>=0&&est.uncertainty<=1)
  filter.update(i+1,y)
  paths=paths.flatMap(({k,w})=>small.prior.map((p,j)=>({k:j,
    w:w*(y<0?1:small.emission[k][y])*((j===k?1-small.hazard:0)+p*small.hazard)})))
}
assert.throws(()=>filter.update(events.length,4))
assert.throws(()=>filter.update(20,symbols))
assert.throws(()=>model({...small,prior:[0,1]}))
assert.throws(()=>model({...small,hazard:NaN}))
assert.throws(()=>normalize([1,-1,0]))
assert.throws(()=>new RecalibratedBook('active'))
const closed=actions=>({bb:6,actions:actions.map(([seat,action,street=0,pot=60,bet=0,call=0])=>
  ({seat,street,action,pot,bet,call}))})
const seq=closed([[2,'f'],[3,'c'],[4,'r24'],[5,'r54'],[3,'c'],[3,'r24',1],[4,'r120',1],[3,'r360',2]])
const observed=encode(seq)
assert.deepEqual(observed,[-1,-1,0,2,6,10,-1,-1,-1])
assert.deepEqual(observed.map(categorical),[-1,-1,0,1,2,2,-1,-1,-1])
assert.equal(encode(closed([[2,'r30']]))[2],7)
assert.deepEqual(encode({...seq,board:'ignored',net:[55],hands:['private']}),observed)
const profile=new Filter(spec)
for(let i=1;i<=140;i++)profile.update(i,0)
const slow=profile.forecast(141)
for(let i=141;i<=148;i++)profile.update(i,7)
const turned=profile.forecast(149)
assert.ok(turned.raise>slow.raise+.18)
near(profile.forecast(20000).paid,new Filter(spec).forecast(1).paid)
const dealer=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
const names=Array.from({length:9},(_,i)=>'local-'+i)
const seats=Array(9).fill(null),one=seats.with(2,names[2])
const q={seat:0,button:8,board:''}
const stream=read('versions/wpk9-v2/examples/session.jsonl').trim().split('\n').map(JSON.parse)
const demo=stream.at(-1)
delete demo.hand
const receipts=[]
let raised
try{
  raised=await dealer.request({op:'complete',button:8,stack:Array(9).fill(600),
    actions:[[2,'r30'],...[3,4,5,6,7,8,0,1].map(i=>[i,'f'])]})
  for(const {hand,...row} of stream.filter(s=>s.op==='complete'))
    receipts.push({...await dealer.request(row),sequence:hand})
}finally{dealer.close()}

const profiles=[]
for(const mode of ['direct','reserve']){
  const b=new RecalibratedBook(mode)
  const begin=roster=>b.begin({hand:b.completed+1,roster})
  const first=begin(one)
  assert.ok(first.project(q).forecast.flat().every(v=>v===0))
  assert.throws(()=>first.commit({...raised,sequence:3}))
  assert.throws(()=>first.commit({...raised,roster:names}))
  first.commit(raised)
  assert.throws(()=>first.project(q))
  assert.throws(()=>first.commit(raised))
  const moved=begin(seats.with(4,names[2]).with(2,'new'))
  const z=moved.project(q),shadow=new Filter(spec)
  shadow.update(1,7)
  near(z.forecast[4][1],shadow.forecast(2).raise)
  assert.ok(z.trust[4]>0&&z.trust[4]<.1)
  assert.ok(z.forecast[2].every(v=>!v))
  assert.ok(moved.project({...q,seat:4}).forecast.flat().every(v=>!v))
  z.forecast[4][1]=1
  assert.notEqual(moved.project(q).forecast[4][1],1)
  moved.commit(raised)
  const dup=begin(one.with(5,names[2]))
  assert.ok(!dup.project(q).forecast.flat().some(Boolean))
  dup.commit(raised)
  const restored=begin(one)
  assert.equal(restored.profile(2).hands,2)
  profiles.push(restored.project(q).forecast)
}
assert.deepEqual(...profiles)
// The reserve affects only the outer risk blend, not the learned response
// or the same-state reference. Check both against the legal menu.
const lineups=['direct','reserve'].map(mode=>recalibratedLineup({mode,roster:names}))
try{
  let affected=0
  for(const r of receipts){
    const [a,b]=await Promise.all(lineups.map(x=>x.players[demo.seat].analyze(demo)))
    assert.deepEqual(a.fusion.reference,b.fusion.reference)
    assert.deepEqual(a.fusion.response,b.fusion.response)
    assert.deepEqual(a.fusion.trust,b.fusion.trust)
    assert.equal(a.fusion.riskScale,1)
    assert.ok(b.fusion.weight<=a.fusion.weight+1e-7)
    if(b.fusion.weight<a.fusion.weight)affected++
    for(const x of lineups)x.complete(r,r===receipts.at(-1)?undefined:names)
  }
  assert.ok(affected>0)
  for(const x of lineups){
    const a=await x.players[demo.seat].analyze(demo)
    assert.equal(a.fusion.weight,0)
    assert.deepEqual(a.prob,a.fusion.reference)
  }
}finally{for(const x of lineups)x.close()}
console.log('PASS hidden-state oracle, public encoding, drift, identity and independent reserve')
