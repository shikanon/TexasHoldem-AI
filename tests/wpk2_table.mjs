import {join,resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {bridge,createObserver} from '../tools/wpk9_table/agent.mjs'
import {loadRoom,NinePlayer} from '../tools/wpk9_v2/engine.mjs'

const dir=resolve(process.argv[2]??'versions/wpk9-v2/table')
const engine=bridge(loadRoom(0).file,dir)
const player=new NinePlayer(0)
const observation=()=>Array.from({length:9},()=>Array(24).fill(0))
const q=JSON.parse(readFileSync('versions/wpk9-v2/examples/public.jsonl','utf8').split('\n')[0])
const make=(button,actions,seat,hole='AsKh')=>({op:'table',button,actions,seat,hole,counts:observation(),
  stack:Array(9).fill(600)})
const first=make(8,[],2)
const versus=make(8,[[2,'r18']],3)
const translate=(x,d)=>({...x,button:(x.button+d)%9,seat:(x.seat+d)%9,
  actions:x.actions.map(([i,a])=>[(i+d)%9,a]),
  stack:x.stack.map((_,k)=>x.stack[(k+9-d)%9]),counts:x.counts.map((_,k)=>x.counts[(k+9-d)%9])})

async function ready(x){
  const r=await engine.request(x)
  assert.equal(r.use,true)
  assert.ok(r.prob.every(v=>v>=0&&v<=1))
  assert.ok(Math.abs(r.prob.reduce((a,b)=>a+b,0)-1)<1e-6)
  assert.ok(r.gain.every(Number.isFinite)&&r.spread.every(v=>v>=0))
  return r
}
try{
  for(const x of [first,versus]){
    const fresh=await ready(x)
    const {actions,button,seat,hole,stack}=x
    const view={...q,actions,button,seat,hole,stack,board:''}
    const base=await player.analyze(view)
    assert.ok(!base.experiment.adopted)
    assert.deepEqual(base.actions,fresh.actions)
    assert.deepEqual(base.prob,fresh.base)
    const seen=structuredClone(x)
    seen.counts[0]=Array.from({length:24},(_,i)=>i%2?13:22)
    seen.counts[4]=Array.from({length:24},(_,i)=>i%2?5:32)
    const report=await ready(seen)
    assert.notDeepEqual(report.gain,fresh.gain)
    assert.deepEqual((await ready({...seen,hole:'KcAd'})).prob,report.prob)
    for(let d=1;d<9;d++)assert.deepEqual((await ready(translate(seen,d))).prob,report.prob)
    const legal={call:base.call,raise:true,min:base.raise_to[0],max:base.raise_to[1]}
    const observer=createObserver(view.seat,0,engine)
    const decision=await observer.decide({q:view,legal,base,sequence:1,u:view.seed/2**31})
    assert.equal(decision.action,base.action)
    assert.equal(observer.stats().adjusted,1)
    assert.equal(observer.stats().fallbacks,0)
    observer.close()
  }
  for(const x of [
    make(8,[[2,'r96']],3),
    make(8,[[2,'r18'],[3,'f'],[4,'f'],[5,'f']],6),
    make(8,[[2,'r18'],[3,'r60']],4),
    make(8,[[2,'f'],[3,'f'],[4,'f'],[5,'f'],[6,'f'],[7,'f'],[8,'f']],0)
  ])assert.equal((await engine.request(x)).use,false)
  const own=observation(),invalid=observation()
  own[2][0]=1
  invalid[1][1]=100
  for(const extra of [{counts:own},{counts:invalid},{counts:[]},{seat:6},{board:'3d3s5h'},
                      {hole:'AdAd'},{hands:['2d2h']},{net:777}])
    await assert.rejects(engine.request({...first,...extra}))
}finally{player.close();engine.close()}
console.log('PASS table seats, suit labels, masks, public counts, neutral control and invalid inputs')
