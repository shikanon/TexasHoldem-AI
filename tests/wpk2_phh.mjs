import assert from 'node:assert/strict'
import {assess,summarize} from '../tools/wpk9_phh/fit.mjs'
import {parseModel,predict} from '../tools/wpk9_imitation/frequencies.mjs'
import {read} from '../tools/wpk9/config.mjs'

const raw=read('versions/wpk9-v2/phh/counts.json')
const {model,summary}=summarize(raw)
assert.deepEqual(model,read('versions/wpk9-v2/phh/model.json'))
assert.deepEqual(summary,read('versions/wpk9-v2/phh/summary.json'))
const table=parseModel(model)
const p=predict(table,{position:'UTG',street:0,pot:12,call:8,to_call:8,live:9,can_raise:true})
const fitted=assess({'3/0/3/2/3':[1,0,0,0,0,0,0]},table)
assert.equal(fitted.n,1)
assert.equal(fitted.conditional.nll,-Math.log(p.probs[0]))
assert.ok(Math.abs(fitted.conditional.brier-p.probs.reduce((s,a,i)=>s+(Number(i===0)-a)**2,0))<1e-10)
const reserved=structuredClone(raw)
reserved.groups.ftp25.counts['3/0/3/2/3'][0]+=500
assert.deepEqual(summarize(reserved).model,model)
const swapped=structuredClone(raw)
swapped.groups.ps2_early.hands++
assert.throws(()=>summarize(swapped),/time split/)
for(const item of Object.values(summary.groups))if(item.validation)
  assert.ok(item.validation.conditional.nll<item.validation.prior.nll)
console.log('PASS public-only sparring model, later days and unseen source')
