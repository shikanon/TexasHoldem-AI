import assert from 'node:assert/strict'
import {conditional} from '../tools/wpk9_v2/checks.mjs'
import {blockMean,critical} from '../tools/wepoker9_rating.mjs'
const zeros=Array(320).fill(0),t=critical(319,.025)
const some=zeros.map((x,i)=>i%3)
const a=blockMean(zeros,t),b=blockMean(some,t)
assert.deepEqual(a,{mean:0,se:0,lower:null,upper:null})
conditional(a,zeros,t,true)
conditional(b,some,t)
for(const k of ['mean','se','lower','upper']){
  assert.throws(()=>conditional({...a,[k]:.1},zeros,t,true))
  assert.throws(()=>conditional({...b,[k]:null},some,t))
  assert.throws(()=>conditional({...b,[k]:b[k]+1e-8},some,t))
}
assert.throws(()=>conditional(a,some,t))
assert.throws(()=>conditional(b,some,t,true))
assert.throws(()=>conditional(a,[NaN,0],t,true))
assert.throws(()=>conditional(a,zeros.slice(0,1),t,true))
console.log('PASS zero variance and 16 corrupted interval checks')
