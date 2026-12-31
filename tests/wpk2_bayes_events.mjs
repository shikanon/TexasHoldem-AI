// Run after make build/wpk2_public. Generate legal, public-only fixtures
// with the same native referee used for replay of completed practice hands.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {handEvents} from '../tools/wpk9_bayes/events.mjs'

const referee=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
const folds=(...seats)=>seats.map(seat=>[seat,'f'])
const late=folds(2,3,4,5,6,7)
const heads=[...late,[8,'r12'],[0,'f'],[1,'c']]
const complete=(actions,stacks={},offset=0)=>{
  const shift=s=>(s+offset)%9
  const stack=Array(9).fill(600)
  for(const [s,n] of Object.entries(stacks))stack[shift(+s)]=n
  return referee.request({op:'complete',button:shift(8),stack,
    actions:actions.map(([s,a])=>[shift(s),a])})
}
const hand=async (...args)=>handEvents(await complete(...args))

try{
  const walk=await hand([...late,...folds(8,0)])
  assert.equal(walk.length,9)
  assert.equal(walk[1].pos,'BB')
  for(const pair of Object.values(walk[1].counts))assert.deepEqual(pair,[0,0])
  assert.deepEqual(walk[0].counts.vpip,[1,0])
  assert.deepEqual(walk[0].gap,[1,0])
  const limped=await hand([...late,[8,'c'],[0,'c'],[1,'x'],[0,'x'],[1,'x'],[8,'r15'],...folds(0,1)])
  assert.deepEqual(limped[0].gap,[1,1])
  assert.deepEqual(limped[1].counts.vpip,[1,0])
  assert.deepEqual(limped[1].counts.foldCbet,[0,0])
  assert.deepEqual(limped[0].counts.wtsd,[1,0])
  assert.deepEqual(limped[8].counts.wtsd,[1,0])

  const squeezed=[[2,'r18'],...folds(3,4,5,6),[7,'c'],[8,'r60'],...folds(0,1)]
  const pre=await hand([...squeezed,...folds(2,7)])
  assert.deepEqual(pre[7].counts.threeBet,[1,0])
  assert.deepEqual(pre[8].counts.threeBet,[1,1])
  assert.deepEqual(pre[8].counts.af,[0,0])
  assert.deepEqual(pre[7].counts.fold3bet,[0,0])
  assert.deepEqual(pre[2].counts.fold3bet,[1,1])
  assert.deepEqual(pre[2].counts.pfr,[1,1])
  assert.deepEqual(pre[2].gap,[1,0])
  const cold=await hand([[2,'r18'],[3,'r54'],[4,'r138'],...folds(5,6,7,8,0,1,2,3)])
  assert.deepEqual(cold[2].counts.fold3bet,[0,0])

  // Short all-in does not reopen action. The opener can still call or fold.
  const short=await hand([[2,'r18'],...folds(3,4,5,6,7),[8,'r20'],...folds(0,1),[2,'c']],{8:23})
  assert.deepEqual(short[8].counts.threeBet,[1,1])
  assert.deepEqual(short[2].counts.fold3bet,[1,0])
  assert.deepEqual(short[2].byStreet[0].raise,[1,1])
  assert.deepEqual(short[2].counts.wtsd,[1,1])
  const jam=await hand([...late,[8,'r597'],[0,'f'],[1,'c']],{1:21})
  assert.deepEqual(jam[1].counts.vpip,[1,1])
  assert.deepEqual(jam[1].counts.pfr,[0,0])
  assert.deepEqual(jam[1].gap,[0,0])
  assert.deepEqual(jam[1].counts.threeBet,[0,0])
  assert.deepEqual(jam[1].counts.wtsd,[1,1])
  assert.deepEqual(jam[1].counts.af,[0,0])
  const forced=await hand([...late,...folds(8,0)],{1:9})
  assert.deepEqual(forced[1].counts.vpip,[0,0])

  // A check-raise ends direct c-bet opportunities for later defenders.
  const xr=await hand([...squeezed,[2,'c'],[7,'c'],[2,'x'],[7,'x'],[8,'r120'],
    [2,'r270'],...folds(7,8)])
  assert.deepEqual(xr[2].counts.foldCbet,[1,0])
  assert.deepEqual(xr[7].counts.foldCbet,[0,0])
  assert.deepEqual(xr[8].counts.foldCbet,[0,0])
  assert.deepEqual(xr[2].counts.af,[1,1])
  assert.deepEqual(xr[2].byStreet[1].large,[1,0])
  const multi=await hand([...late,[8,'r12'],[0,'c'],[1,'c'],
    [0,'x'],[1,'x'],[8,'r63'],[0,'c'],[1,'c'],
    [0,'x'],[1,'x'],[8,'x'],[0,'x'],[1,'x'],[8,'r253'],[0,'f'],[1,'c']])
  for(const s of [0,1])assert.deepEqual(multi[s].counts.foldCbet,[1,0])
  assert.deepEqual(multi[0].counts.af,[1,0])
  assert.deepEqual(multi[1].counts.af,[2,0])
  assert.deepEqual(multi[8].counts.af,[2,2])
  assert.deepEqual(multi[8].byStreet[1].large,[1,1])
  assert.deepEqual(multi[0].byStreet[3].facing,[1,1])
  assert.deepEqual(multi[1].counts.wtsd,[1,1])
  assert.deepEqual(multi[0].counts.wtsd,[1,0])
  const mixed=await hand([...heads,[1,'x'],[8,'r18'],[1,'r36'],[8,'c'],
    [1,'x'],[8,'x'],[1,'x'],[8,'x']])
  assert.deepEqual(mixed[8].counts.af,[2,1])
  assert.deepEqual(mixed[1].counts.af,[1,1])

  const line=[...heads,[1,'x'],[8,'r18'],[1,'f']]
  const receipt=await complete(line)
  const original=structuredClone(receipt)
  const base=handEvents(receipt)
  assert.deepEqual(receipt,original)
  assert.deepEqual(base[1].counts.foldCbet,[1,1])
  for(let offset=1;offset<9;offset++){
    const rotated=await hand(line,{},offset)
    base.forEach((row,s)=>assert.deepEqual(rotated[(s+offset)%9],row))
  }
  for(const x of [receipt,...receipt.actions])Object.defineProperty(x,'hole',{
    enumerable:true,get(){throw Error('private cards read')}})
  assert.deepEqual(handEvents(receipt),base)
  assert.throws(()=>handEvents({...original,live:[1,8]}))
  assert.throws(()=>handEvents({...original,actions:original.actions.slice(0,-1)}))
  assert.throws(()=>handEvents({...original,actions:[...original.actions,{seat:9}]}))
  console.log('PASS Bayesian public opportunities, AF, direct responses, all-ins, privacy, nine rotations')
}finally{
  referee.close()
}
