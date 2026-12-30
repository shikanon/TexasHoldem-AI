import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {NinePlayer,roomOf,rules,snapshot,parseSnapshot} from '../tools/wpk9_v2/engine.mjs'

const [pre,flop,turn,river,jam,cliff]=readFileSync('versions/wpk9-v2/examples/public.jsonl','utf8')
  .trim().split('\n').map(x=>JSON.parse(x))
const legal={call:6,raise:true,min:12,max:597}
const json=JSON.stringify(pre)
assert.deepEqual(parseSnapshot(json),snapshot(pre))
assert.throws(()=>parseSnapshot(json.replace('{','{"\\u0073eed":4,')),/duplicate/)
assert.throws(()=>parseSnapshot(json.replace('{','{"other":{},')),/nested/)
assert.throws(()=>parseSnapshot(' '.repeat(262145)),/length/)
assert.throws(()=>parseSnapshot('null'))
assert.throws(()=>snapshot({...pre,opponent_cards:['KdQd']}))
assert.throws(()=>snapshot({...pre,seed:-1}))
assert.throws(()=>snapshot({...pre,actions:[[2,'r-2']]}))
assert.throws(()=>roomOf({...pre,bb:3}))
assert.throws(()=>new NinePlayer(6))
assert.throws(()=>new NinePlayer(0,{timeoutMs:3001}))
for(let id=0;id<6;id++){
  const player=new NinePlayer(id)
  try {
    const posts={...legal,max:id>=3?594:597}
    const data={...pre,...rules[id]}
    const r=await player.decide(data,posts)
    assert.equal(r.panel,id)
    assert.equal(r.fallback,undefined)
    assert.equal(player.spec.id,id)
    assert.equal(r.actor,pre.seat)
    assert.equal(r.insurance,'excluded')
    assert.equal(r.action,(await player.analyze(data)).action)
    assert.equal((await player.decide(data,{...posts,pot:1})).fallback,'stale reply')
    assert.equal((await player.decide(data,{...posts,pot:id>=3?63:36})).action,r.action)
    assert.equal((await player.decide({...data,...rules[(id+1)%6]},posts)).action,'f')
    assert.equal((await player.decide(data,{...posts,call:2})).action,'f')
    assert.equal((await player.decide(data,{...posts,call:0})).action,'x')
    assert.equal((await player.decide(data,{...posts,max:13})).fallback,'illegal response')
    assert.equal((await player.decide(data,posts)).action,r.action)
    await assert.rejects(player.decide(data,{call:-1}))
    const post=await player.analyze({...flop,...rules[id]})
    assert.equal(post.actor,flop.seat)
    assert.equal(post.call,42)
    assert.equal(post.panel,id)
    if(id===0) {
      for(const q of [turn,river,jam]){
        const a=await player.analyze(q)
        assert(a.actions.includes(a.action))
        assert.equal(a.limited,false)
      }
    }
    if(id===2){
      const a=await player.analyze(cliff)
      assert.deepEqual(a.actions,['f'])
    }
    const pending=player.analyze(data)
    const busy=await player.decide(data,posts)
    assert.equal(busy.fallback,'worker busy')
    assert.equal(busy.action,'f')
    await pending
  }finally{player.close()}
  assert.equal((await player.decide({...pre,...rules[id]},legal)).fallback,'worker closed')
}
const slow=new NinePlayer(0,{timeoutMs:1})
try{
  const result=await slow.decide(flop,{call:42,raise:true,min:84,max:579})
  assert.equal(result.action,'f')
  assert.equal(result.fallback,'timeout')
}finally{slow.close()}
console.log('PASS six local profiles, scope, stale prices, process restart, single flight and timeout')
