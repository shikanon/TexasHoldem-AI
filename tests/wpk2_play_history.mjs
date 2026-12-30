import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'

const app=new Practice()
let revision=0,total=0,manual=0
try{
  const open=(style,room=0)=>app.accept({op:'start',revision,room,depth:100,style})
  await assert.rejects(open('full'))
  await assert.rejects(open('mixed',1))
  await assert.rejects(open(null))
  for(const k of ['mixed','heads','field','static']){
    let s=await open(k)
    const adaptive=k!=='static'
    assert.equal(s.hand,1)
    assert.equal(s.observed,0)
    assert.equal(s.style,k)
    assert.equal(s.lineup.length,9)
    if(k==='mixed'){
      assert.deepEqual(s.lineup.slice(1,4),['plain','heads',s.lineup[0]])
      assert.ok(['field','full'].includes(s.lineup[0]))
    }
    for(let i=0;i<(adaptive?14:1);i++){
      if(i)s=await app.accept({op:'next',revision:s.revision})
      assert.equal(s.hand,i+1)
      if(!s.done)assert.equal(s.observed,adaptive?i:0)
      const watch=i%3===0
      if(!s.done&&watch)s=await app.accept({op:'watch',revision:s.revision})
      while(!s.done){
        assert.equal(s.actor,0)
        assert.equal(s.final,undefined)
        assert.ok(s.events.every(t=>!t.prob&&!t.hole&&!t.route))
        const action=s.legal.call?'c':'x'
        s=await app.accept({op:'play',action,revision:s.revision})
        manual++
      }
      assert.equal(s.observed,adaptive?i+1:0)
      assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
      if(s.final.auto)assert.equal(s.final.first,null)
      for(const r of s.final.reviews){
        if(adaptive){
          assert.equal(r.historyHands,i)
          if(i<10)assert(!['multi','heads'].includes(r.route))
          if(k==='heads')assert(!['multi','table'].includes(r.route))
        }else assert.equal(r.route,undefined)
      }
      total++
    }
    revision=s.revision
  }
  assert.equal(total,43)
  assert.ok(manual>0)
  console.log('PASS practice history',total,'hands',manual,'decisions',revision,'commands')
}finally{app.close()}
