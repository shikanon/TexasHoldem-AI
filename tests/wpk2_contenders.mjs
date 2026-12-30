import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {arrange,contender} from '../tools/wpk9_play/contenders.mjs'
import {lane,names} from '../tools/wpk9_round/table.mjs'
import {seatAgent} from '../tools/wpk9_combined/controller.mjs'
import {snapshot} from '../tools/wpk9_v2/engine.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {resolve} from 'node:path'

const reference=lane()
const referee=new Worker({binary:resolve('build/wpk2_referee')})
let checked=0
try{
  const probes=readFileSync('versions/wpk9-v2/examples/public.jsonl','utf8').trim().split('\n')
    .map(x=>snapshot(JSON.parse(x))).filter(q=>q.mode==='flop_only'&&q.profile==='wpk9-each-1sb')
  for(const k of names){
    const a=reference.pool[k],b=contender(k)
    try{
      assert.deepEqual(new Set(arrange(k)),new Set(names))
      for(const q of probes){
        const {button,stack,actions}=q
        const {legal}=await referee.request({room:0,button,stack,actions,op:'turn'})
        const decision=w=>w.fixed?w.decide(q,legal):seatAgent(q.seat,w).analyze(q,legal)
        const x=await decision(a),y=await decision(b)
        assert.ok(!x.fallback&&!x.limited&&!y.fallback&&!y.limited)
        for(const key of ['actor','action','prob','actions','route','method','known','iterations'])
          assert.deepEqual(x[key],y[key])
        checked++
      }
    }finally{b.close()}
  }
}finally{reference.close();referee.close()}
const g=new Practice()
let rev=0,n=0
try{
  const start=(substitute,room=0,style='round')=>g.accept({revision:rev,op:'start',style,substitute,room,depth:100})
  for(const x of ['bad','../../private',null,{},false])await assert.rejects(start(x))
  await assert.rejects(start('plain',1))
  await assert.rejects(start('plain',0,'mixed'))
  for(const k of names){
    for(let h=0;h<(k==='jointFull'?15:1);h++){
      const s=h?await g.accept({revision:rev,op:'next'}):await start(k)
      assert.equal(s.model,k)
      assert.deepEqual(s.lineup,arrange(k))
      assert.equal(s.lineup[0],k)
      assert.equal(s.observed,h)
      assert.equal(s.final,undefined)
      assert(!s.events.some(e=>e.hole||e.route||e.prob))
      const end=await g.accept({op:'watch',revision:s.revision})
      assert(!end.final.invalid&&end.final.auto&&!end.final.first)
      assert.equal(end.observed,h+1)
      rev=end.revision
      n++
    }
  }
  assert(checked>=9&&n===23)
  console.log('PASS nine-model practice',checked,'decision comparisons,',n,'full duplicate hands')
}finally{g.close()}
