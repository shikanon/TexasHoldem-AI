import assert from 'node:assert/strict'
import {choose} from '../tools/wpk9_selective/choose.mjs'
import {selectiveEvidence,developmentSeat} from '../tools/wpk9_selective/layers.mjs'
import {focusEvidence} from '../tools/wpk9_focus/controller.mjs'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {read} from '../tools/wpk9/config.mjs'

const stats=(post,stable)=>({post,stable})
const board={v5:stats(111,40),v6:stats(15,3),roles:stats(50,11),screen:stats(61,20)}
assert.deepEqual(choose(board),{mode:'screen',eligible:true})
assert.equal(choose({...board,screen:stats(999,21)}).mode,'roles')
assert.equal(choose({...board,screen:stats(50,12)}).mode,'roles')
assert.equal(choose({...board,screen:stats(50,11)}).mode,'screen')
assert.equal(choose({...board,screen:stats(61,20),v5:stats(1,39)}).mode,'roles')
assert.deepEqual(choose({...board,v6:stats(61,0)}),{mode:'roles',eligible:false})
assert.throws(()=>choose({...board,screen:stats(.5,0)}))
assert.throws(()=>choose({...board,v6:stats(-1,0)}))
const stack=Array(9).fill(600)
const actions=[[2,'r18'],[3,'c'],[4,'f'],[5,'r60'],[6,'c'],[7,'f'],[8,'f'],[0,'f'],[1,'f']]
const q=snapshot({...rules[0],seat:2,button:8,stack,seed:1234,actions,board:'',hole:'AcJd'})
const {quantiles:p}=read('tools/wpk9_focus/model.json')
const rows=Array.from({length:9},()=>({quality:1}))
const weak=Array(9).fill(p[90]).with(2,1).with(7,1)
const ev=(h,m,r=rows)=>selectiveEvidence(q,r,h,m)
for(const mode of ['screen','roles']){
  assert.equal(ev(weak,mode).strength,0)
  assert.equal(ev(weak.with(3,1),mode,rows.with(3,{quality:0})).target,null)
  let last=0
  for(let i=90;i<=100;i++){
    const h=weak.with(5,p[i])
    const x=ev(h,mode)
    assert.ok(x.strength>=last&&x.strength<=1)
    if(mode==='roles')assert.deepEqual(x,focusEvidence(q,rows,h))
    last=x.strength
  }
}
const held=weak.with(3,1).with(5,p[98])
assert.equal(ev(held,'roles').target,5)
assert.equal(ev(held,'screen').target,3)
assert.equal(ev(held,'screen').strength,1)
assert.equal(ev(weak.with(6,1),'roles').strength,.75)
assert.throws(()=>developmentSeat(2,'new'))
assert.throws(()=>developmentSeat(9,'roles'))
console.log('PASS V7 development rule, non-pooling, monotonicity, live-seat eligibility and role isolation')
