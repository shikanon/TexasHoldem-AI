import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {Session} from '../tools/wpk9_session/cli.mjs'
import {seatPlayer as direct} from '../tools/wpk9_pool/controller.mjs'
import {expected,seatPlayer} from '../tools/wpk9_selector/controller.mjs'
import {publicFeatures,reader,selector,estimate} from '../tools/wpk9_selector/reader.mjs'
import {file,verify as weights} from '../tools/wpk9_selector/fit.mjs'
import {verify,routeTrace} from '../tools/wpk9_selector/trial.mjs'
import {read,hashFile} from '../tools/wpk9/config.mjs'

const {models,check}=weights()
assert.equal(hashFile(file('weights')),expected)
assert(check.overall.brier<.16&&check.overall.n===2160)
assert.throws(()=>publicFeatures(9))
assert.throws(()=>publicFeatures(1).observe({sequence:2}))
assert.throws(()=>estimate(models[0],[NaN]))
{
  const update=selector()
  for(let n=0;n<=10;n++)assert.equal(update(n,1,1).expert,'origin')
  assert.equal(update(11,.55,.85).expert,'memory1')
  assert.equal(update(12,.1,.99).expert,'memory1')
  assert.equal(update(13,.9,.9).streak,0)
  assert.equal(update(14,.35,.35).streak,1)
  assert.equal(update(15,.15,.9).expert,'origin')
  assert.equal(update(16,.54,1).streak,0)
  assert.equal(update(17,.9,.95).streak,1)
  assert.equal(update(18,.9,.95).switches,3)
}
const source=readFileSync('versions/wpk9-v2/examples/selector.jsonl','utf8').trim().split('\n').map(JSON.parse)
const [{seat},...cards]=source
const q=cards.pop(),worker=new Worker({binary:'build/wpk2_public',env:{},timeoutMs:2200})
const a=new Session(seat,x=>seatPlayer(x)),b=new Session(seat,x=>direct(x,'memory1'))
try{
  const publicRows=[]
  for(const {hand,...request} of cards){
    assert.equal(request.op,'complete')
    assert.deepEqual(Object.keys(request),['op','button','stack','actions'])
    const row=await worker.request(request)
    publicRows.push(row)
    await a.accept({hand,...request})
    await b.accept({hand,...request})
  }
  const first=await a.accept(q),again=await a.accept(q),control=await b.accept(q)
  assert.equal(first.action,'r39')
  assert.equal(first.fusion.selector.expert,'memory1')
  assert.equal(first.fusion.selector.hands,28)
  assert.equal(first.fusion.selector.switches,1)
  assert.deepEqual(first.fusion.selector,again.fusion.selector)
  assert.deepEqual(first.prob,control.prob)
  assert.deepEqual(first.actions,control.actions)
  assert.deepEqual(first.fusion.trust,control.fusion.trust)
  assert.equal(first.action,control.action)
  await assert.rejects(a.accept({...q,hand:q.hand+1}))
  await assert.rejects(a.accept({...q,hole:'AcAs'}))
  const shifted=publicRows.map(e=>({...e,button:(e.button+1)%9,
    live:e.live.map(s=>(s+1)%9).sort((a,b)=>a-b),
    actions:e.actions.map(x=>({...x,seat:(x.seat+1)%9}))}))
  const one=routeTrace(seat,publicRows,models)
  assert.deepEqual(routeTrace((seat+1)%9,shifted,models),one)
  const blind=reader(seat,models)
  for(const [i,row] of publicRows.entries()){
    const opaque={...row,sequence:i+1}
    for(const k of ['hole','show','net','strategy','board','opponents','winner'])
      Object.defineProperty(opaque,k,{get(){throw Error('leak '+k)}})
    blind.observe(opaque)
  }
  assert.deepEqual(blind.state,first.fusion.selector)
}finally{a.close();b.close();worker.close()}
if(existsSync(file('match'))){
  const r=read(file('match'))
  verify(r)
  for(const mutation of [d=>d.panels[0].scores[0].selector[0]++,d=>d.inputs.plan='bad',
    d=>d.panels[2].example[0][0]=1,d=>d.outcome.rows[0].special++,d=>d.swaps.away.pop()]){
    const d=structuredClone(r)
    mutation(d)
    assert.throws(()=>verify(d))
  }
}
console.log('PASS two experts, no early changes, reversibility, public inputs, seat symmetry, actual conditional choice')
