import assert from 'node:assert/strict'
import {arrange,lineup} from '../tools/wpk9_generations/seat.mjs'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {available} from '../tools/wpk9_pool/controller.mjs'

for(const alias of lineup){
  assert.equal(arrange(alias)[0],alias)
  assert.equal(new Set(arrange(alias)).size,9)
  assert.deepEqual([...arrange(alias)].sort(),[...lineup].sort())
}
assert.throws(()=>arrange('river3'))
assert.throws(()=>arrange('counter'))
if(available()){
  const game=new Practice()
  try{
    let r=await game.startDefault()
    const table=(substitute,room=0)=>({op:'start',style:'generations',substitute,
      room,depth:100,revision:r.revision})
    await assert.rejects(game.accept(table('plain')))
    await assert.rejects(game.accept(table('river1',2)))
    for(const substitute of lineup){
      r=await game.accept(table(substitute))
      assert.equal(r.style,'generations')
      assert.equal(r.status,'research')
      assert.deepEqual(r.lineup,arrange(substitute))
      assert.equal(r.remembered,0)
      r=await game.accept({op:'watch',revision:r.revision})
      assert(r.done&&r.observed===1&&!r.final.invalid)
      assert(r.final.timing.decisions>=8)
    }
  }finally{game.close()}
}
console.log('PASS nine distinct strategies, same seat permutations in practice')

