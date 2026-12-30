// Cross-check the local challenge with the full lab settlement format,
// including short stacks, dead money, and split pots.
import assert from 'node:assert/strict'
import {Practice,dealer} from '../tools/wpk9_play/match.mjs'
import {serve} from '../tools/wpk9_play/server.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {rules} from '../tools/wpk9_v2/engine.mjs'

const practice=dealer(),audit=new Worker()
const seats=Array.from({length:9},(_,i)=>i)
const sum=x=>x.reduce((s,k)=>s+k,0)
try{
  for(let room=0;room<6;room++){
    const stack=Array(9).fill(600)
    stack[3]=300
    stack[4]=140
    const h={room,stack,button:8,actions:[[2,room<3?'r597':'r594'],[3,'c'],[4,'c'],
      ...[5,6,7,8,0].map(i=>[i,'f']),[1,'c']]}
    const show=[null,'KsKd','AsAd','3c3h','5c5d',null,null,null,null]
    for(const board of ['5s4h8c2hTc','AhKhQhJhTh']){
      const result=await practice.request({...h,op:'award',board,show})
      assert.equal(result.result.pots.length,3)
      const reference=await audit.request({op:'settle',...rules[room],stack,button:8,
        actions:h.actions,board,show})
      assert.deepEqual(result.result.net,reference.net)
      assert.deepEqual(result.returned,reference.returned)
      assert.equal(result.result.fee,reference.fee)
      assert.equal(sum(result.result.net),-reference.fee)
      if(board.endsWith('Th'))assert.deepEqual(result.result.pots.map(x=>x.winners.length),[4,3,2])
    }
    await assert.rejects(practice.request({...h,op:'award',show,board:'3c4d5d2sAs4s'}))
    await assert.rejects(practice.request({...h,op:'award',show,board:'AhAs2s2d3h'}))
    await assert.rejects(practice.request({...h,op:'turn',actions:[],hole:'AcAd'}))
    await assert.rejects(practice.request({...h,op:'turn',actions:[[3,'f']]}))
  }
}finally{practice.close()}

const game=new Practice()
const fixed=()=>({board:'AhKhQhJhTh',hands:['AcAd','2s2d','3c3s','4c4s','5s5d','6s6h','7s7d','8s8d','9s9c'],
  key:(a,street,index)=>12000+a*200+street*10+index})
const probe=new Practice({makePack:fixed})
try{
  const first=await probe.accept({revision:0,op:'start',room:0,depth:100})
  const raw=JSON.stringify(first)
  for(const s of [...fixed().hands.slice(1),fixed().board,'seed','show','reviews','prob','lastAction'])
    assert(!raw.includes(s))
  await assert.rejects(probe.accept({op:'play',action:'r11',revision:1}))
  await assert.rejects(probe.accept({op:'play',action:'r999',revision:1}))
  await assert.rejects(probe.accept({op:'play',action:'f',board:'JsKsTs',revision:1}))
  await assert.rejects(probe.accept({op:'watch',revision:0}))
  assert.throws(()=>probe.history(1))
  const end=probe.accept({op:'play',action:'f',revision:1})
  await assert.rejects(probe.accept({op:'watch',revision:1}))
  const v=await end
  assert.equal(v.final.first?.seat,0)
  assert(!v.final.invalid)
  assert.equal(v.final.actual.net[0],-3)
  assert.equal(v.final.reviews[0].played,'f')
  assert.equal(v.summary.different,1)
  await assert.rejects(probe.accept({op:'next',revision:1}))
  const h=probe.history(1)
  h.hole='2c2h'
  assert.notEqual(h.hole,probe.history(1).hole)
  const first6={op:'start',revision:0}
  let revisions=0,trials=0
  for(let room=0;room<6;room++){
    let s=await game.accept({...first6,revision:revisions,room,depth:[25,100,250][room%3]})
    for(let k=0;k<5;k++){
      if(k>0){
        const prev=s.final.actual.next
        s=await game.accept({op:'next',revision:s.revision})
        assert(s.initial.every((v,i)=>v===prev[i]+s.refill[i]))
      }
      assert.equal(s.hand,k+1)
      if(k%2&&!s.done)s=await game.accept({op:'watch',revision:s.revision})
      while(!s.done){
        assert.equal(s.actor,0)
        assert(!s.final)
        const a=s.legal
        const action=a.raise&&s.events.length<5&&k===2?'r'+a.max:a.call?'c':'x'
        s=await game.accept({op:'play',action,revision:s.revision})
      }
      const f=s.final
      assert(!f.invalid)
      if(f.auto)assert(!f.first&&f.shadow.net===f.actual.net[0])
      if(f.first)assert.equal(f.first.seat,0)
      assert.equal(f.reviews.length,s.events.filter(e=>!e.seat).length)
      const other=await audit.request({op:'settle',...rules[room],button:s.button,stack:s.initial,
        actions:s.events.map(e=>[e.seat,e.action]),board:s.board,show:f.actual.show})
      assert.deepEqual(f.actual.net,other.net)
      assert.deepEqual(f.actual.next,other.next_stack)
      for(const i of seats)if(!s.live.includes(i))assert.equal(f.actual.show[i],null)
      revisions=s.revision
      trials++
    }
  }
  console.log('PASS',trials,'hands and 12 side/split awards, duplicate lines, balances and closed-hand privacy')
}finally{probe.close();game.close();audit.close()}

const server=await serve()
try{
  const {url}=server
  const host=new URL(url)
  assert.equal(host.hostname,'127.0.0.1')
  assert.equal((await fetch(host.origin)).status,404)
  const front=await fetch(url)
  assert.equal(front.status,200)
  assert.equal((await fetch(url+'state')).status,403)
  const headers={'X-WPK9-Practice':'1'}
  const s=await fetch(url+'state',{headers}).then(r=>r.json())
  assert.equal(s.hand,1)
  assert.equal(s.actor,0)
  const post=(q,origin=host.origin)=>fetch(url+'move',{method:'POST',
    headers:{...headers,Origin:origin,'content-type':'application/json'},body:JSON.stringify(q)})
  const q={op:'play',revision:s.revision,action:'f'}
  assert.equal((await post(q,'http://localhost')).status,403)
  assert.equal((await post({...q,cards:'2s2d'})).status,409)
  assert.equal((await post({...q,op:'inject'})).status,409)
  const v=await post(q).then(r=>r.json())
  assert(v.done)
  assert.equal((await post(q)).status,409)
  assert.equal((await fetch(url+'history/1',{headers})).status,200)
  assert.equal((await fetch(url+'history/2',{headers})).status,409)
  assert.equal((await post({op:'stop',revision:v.revision})).status,200)
  console.log('PASS loopback, isolated game, stale input and origin checks')
}finally{server.close()}
