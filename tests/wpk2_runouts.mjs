import assert from 'node:assert/strict'
import {evaluate} from '../tools/wpk9_v2/runouts.mjs'

const holes='2c2dKcKdAcAd3c3d4c4d5c5d6c6d7c7d8c8d'
const loss=holes+'9sTsJsQs2h'
const split=holes+'AsKsQsJsTs'
function locked(street,room,pack=loss,net=-600,side=false){
  const amt=room<3?597:594
  const actions=[[2,'r'+(street?18:amt)]]
  const chips=Array(9).fill(600)
  if(side)chips[3]=300
  for(const a of [3,4,5,6,7,8,0])actions.push([a,side&&a===3?'c':'f'])
  actions.push([1,'c'])
  for(let i=1;i<street;i++)actions.push([1,'x'],[2,'x'])
  if(street){
    actions.push([1,'r'+(amt-18)],[2,'c'])
    if(side)actions.push([3,'c'])
  }
  return [room,2,8,chips,actions,pack,net,room%3===2?100:18]
}
const entries=[locked(0,0),locked(1,0),locked(2,0),locked(3,0),
  locked(0,2),locked(1,3,split,13),locked(1,2,loss,-600,true),
  locked(0,0,split,3)]
const [pre,flop,turn,river,cliff,odd,side,tie]=evaluate(entries,true)
assert.equal(pre[1],278256)
assert.equal(flop[1],465)
assert.equal(turn[1],30)
assert.equal(river,null)
assert.equal(odd[3],13)
assert.equal(odd[1],465)
assert.equal(side[3],-600)
assert.equal(tie[3],3)
// Same preflop expected return even though one realized board ties and the
// other loses. The realized cards are put back into the completion pool.
assert.equal(pre[2],tie[2])
assert.equal(pre[3],-600)
assert.equal(pre[4],-600)
assert.equal(pre[5],606)
assert(pre[2]>0&&pre[2]>cliff[2])
assert(turn[4]<turn[5])
console.log('PASS exhaustive locked showdowns, all three streets, side pots, split order, fees and realized-board independence')
