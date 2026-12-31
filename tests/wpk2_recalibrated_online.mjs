import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {OnlineFilter} from '../tools/wpk9_recalibrated/mixture.mjs'
import {OnlineBook,onlineSeat} from '../tools/wpk9_recalibrated/online.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {recalibratedLineup} from '../tools/wpk9_recalibrated/controller.mjs'

const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10)
const filter=new OnlineFilter()
near(filter.forecast(1).paid,.35)
near(filter.forecast(1).raise,.21)
assert.throws(()=>filter.update(1,13))
filter.update(1,7)
assert.deepEqual(filter.forecast(2).weights,[.25,.25,.25,.25])
assert.throws(()=>filter.forecast(1))
const delayed=filter.forecast(12)
filter.update(3,-1)
assert.deepEqual(filter.forecast(12),delayed)
const cold=new OnlineFilter()
for(let i=1;i<=120;i++)cold.update(i,0)
const previous=cold.forecast(121)
for(let i=121;i<=160;i++){
  const p=cold.forecast(i)
  assert.ok(p.paid>=p.raise&&p.paid<=1&&p.raise>0&&p.weights.every(w=>w>0))
  near(p.weights.reduce((s,x)=>s+x),1)
  cold.update(i,8)
}
assert.ok(cold.forecast(161).raise>previous.raise+.3)
for(const w of cold.forecast(100000).weights)near(w,.25)

const lines=readFileSync(new URL('../versions/wpk9-v2/examples/session.jsonl',import.meta.url),'utf8')
  .trim().split('\n').map(JSON.parse)
const q=lines.at(-1)
delete q.hand
const dealer=new Worker({binary:'build/wpk2_public'})
const baseline=recalibratedLineup({mode:'direct'}),online=onlineSeat(q.seat)
try{
  const sample=await dealer.request({op:'complete',button:8,stack:Array(9).fill(600),
    actions:[[2,'r30'],...[3,4,5,6,7,8,0,1].map(i=>[i,'f'])]})
  const book=new OnlineBook(),blank=Array(9).fill(null)
  const observe=roster=>book.begin({hand:book.completed+1,roster})
  observe(blank.with(2,'a')).commit(sample)
  const seat4=observe(blank.with(4,'a').with(2,'b')),query={seat:0,button:8,board:''}
  const {forecast}=seat4.project(query)
  near(forecast[4][1],filter.forecast(2).raise)
  assert.ok(forecast[2].every(x=>!x))
  seat4.commit(sample)
  const dup=observe(blank.with(3,'a').with(4,'a'))
  assert.ok(dup.project(query).forecast.flat().every(x=>!x))
  for(const {hand,...row} of lines.filter(l=>l.op==='complete')){
    const r=await baseline.players[q.seat].analyze(q)
    const estimate=await online.decide(q,{call:r.call})
    assert.deepEqual(r.fusion.reference,estimate.fusion.reference)
    assert.equal(estimate.fusion.observed,hand-1)
    assert.ok(estimate.actions.includes(estimate.action))
    const event={...await dealer.request(row),sequence:hand}
    online.observe(event)
    baseline.complete(event)
  }
  const s=online.stats()
  assert.ok(s.hands>0&&s.hands===s.decisions&&s.fallbacks===0)
}finally{online.close();baseline.close();dealer.close()}
console.log('PASS online forecasts, shared prior, direction changes, anonymous and moved seats, legal decisions')

