import assert from 'node:assert/strict'
import {rules} from '../tools/wpk9_v2/engine.mjs'
import {predict,score} from '../tools/wpk9_focus/shadow.mjs'
const q={...rules[0],board:'',seat:2,stack:Array(9).fill(600),
  actions:[[2,'r18'],[3,'c'],[4,'f'],[5,'r60'],[6,'c'],[7,'f'],[8,'f'],[0,'f'],[1,'f']],
  get net(){assert.fail('net')},get show(){assert.fail('future showdown')},get hole(){assert.fail('hole')}}
const rows=q.stack.map(()=>({quality:1})),held=[0,0,1,.99,1,.9,.3,0,0]
const p=predict(q,rows,held)
assert.equal(p.positive,true)
assert.equal(p.top,3)
assert.equal(p.target,5)
assert.equal(p.role,'priceSetter')
assert.equal(p.live[2],false)
assert.equal(p.live[4],false)
assert.equal(predict(q,rows,Array(9).fill(0)).positive,false)
const ordinary=predict(q,rows,Array(9).fill(.03))
assert.equal(ordinary.positive,true)
assert.equal(ordinary.target,null)
const c={n:0,v5:0,liveChange:0,alert:0,correct:0,rawCorrect:0,different:0,
  priceSetter:0,caller:0,pending:0}
score(c,ordinary,Array(9).fill(false))
score(c,p,Array(9).fill(false).with(5,true))
assert.deepEqual(c,{n:2,v5:2,liveChange:1,alert:1,correct:1,rawCorrect:0,different:1,
  priceSetter:1,caller:0,pending:0})
assert.equal(predict(q,rows,held.with(5,0)).role,'caller')
assert.equal(predict(q,rows,held.with(5,0).with(6,0)).role,'pending')
console.log('PASS V6 held-out action-prefix isolation, public role comparator and truth counts')
