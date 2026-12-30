// A shadow comparison on the baseline B trajectory. Never deliver a projected
// action here. Real projection contests are run separately by the arena.
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {normalize,read} from '../tools/wpk9/config.mjs'
import {play,runtime} from '../tools/wpk9/play.mjs'
import {createProjection} from '../tools/wpk9_projection/index.mjs'

const config=normalize(read('versions/wpk9-v1/config/pilot.json'))
const trainer=resolve(process.argv[2]??'../TexasHoldem-Trainer')
const blocks=Number(process.argv[3]??3)
assert(Number.isInteger(blocks) && blocks>0 && blocks<=config.blocks)
const rt=await runtime(config,trainer)
const original=rt.extras, projection=createProjection(original)
const totals={}
let current
rt.extras={...original,async decide(kind,q,legal,u) {
  const baseline=await original.decide(kind,q,legal,u)
  if (kind==='gtopen' && !q.board) {
    const shadow=await projection.resolve(q,legal,u,()=>legal.call?'f':'x')
    assert.equal(shadow.source==='direct',!!baseline)
    if (baseline) assert.equal(shadow.action,baseline.action)
    current.queries++
    current[shadow.source]++
    if (shadow.confidence) current.eligible++
    if (shadow.reason) {
      const counts=current.reasons
      counts[shadow.reason]=(counts[shadow.reason]??0)+1
    }
  }
  return baseline
}}
try {
  for (const id of ['current','prior']) {
    current=totals[id]={queries:0,direct:0,projection:0,rule:0,eligible:0,reasons:{}}
    for (let i=0;i<blocks;i++) for (let rot=0;rot<config.rotations;rot++) {
      await play(rt,config,trainer,i,0,'B',rot,id)
    }
    assert(current.queries>0 && current.queries===current.direct+current.projection+current.rule)
  }
  console.log(JSON.stringify({shadow:true,seed:config.seed,blocks,totals},null,2))
} finally {rt.close()}
