import assert from 'node:assert/strict'
import {phase,predict,score,validate} from '../tools/wpk9_selective/recovery.mjs'
import {onset} from '../tools/wpk9_selective/trial.mjs'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'
import {read,sha} from '../tools/wpk9/config.mjs'

for(let b=0;b<24;b++)for(const i of [1,2,5]){
  const at=onset(b,i)
  for(const [age,k] of [[-1,'before'],[0,'new'],[59,'new'],[60,'reset20'],[79,'reset20'],
    [80,'reset50'],[109,'reset50'],[110,'resetLate'],[144,'resetLate'],[145,'repeat'],
    [209,'repeat'],[210,'reset20'],[229,'reset20'],[230,'reset50'],[259,'reset50'],[260,'resetLate']])
    assert.equal(phase('Return',104862719,b,i,at+age),k)
  assert.equal(phase('Stable',104862719,b,i,at),'steady')
}
const q=snapshot({...rules[0],seat:2,button:8,stack:Array(9).fill(600),seed:444,
  actions:[],board:'',hole:'AcJd'})
const rows=q.stack.map(()=>({signal:0,quality:1})),held=q.stack.map(()=>0).with(3,1)
const p=predict(q,rows,held)
assert.equal(p.instant,null)
assert.equal(p.chosen,3)
assert.throws(()=>score({},{...p,instant:2},Array(9).fill('steady')))
const rec=read('reports/wpk9-selective-recovery.json'),trial=read('reports/wpk9-selective-match.json')
validate(rec,trial)
const x=structuredClone(rec)
x.rows[0].Return.later.byPhase.reset20.instantOnly+=1
x.panels.Return.later.byPhase.reset20.instantOnly+=1
x.rowsHash=sha(x.rows)
assert.throws(()=>validate(x,trial))
console.log('PASS V7 return boundaries, carry vs instantaneous signal, eligibility and audit arithmetic')
