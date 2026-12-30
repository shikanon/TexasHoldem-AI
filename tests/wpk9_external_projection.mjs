import assert from 'node:assert/strict'
import {createExternal} from '../tools/wpk9_external/index.mjs'
import {createProjection} from '../tools/wpk9_projection/index.mjs'

const e=createExternal(), p=createProjection(e)
const q={op:'decide',profile:'wpk9-each-1sb',sb:3,bb:6,button:8,stack:Array(9).fill(600),
  actions:[],board:'',mode:'flop_only',rounding:'floor',allocation:'proportional',
  seat:2,hole:'AhAd',budget_ms:900,iterations:1,seed:11,continuation:'blueprint'}
const legal={call:6,raise:true,min:12,max:597}
const face=(amount)=>({call:amount,raise:true,min:2*amount-6,max:597})
const facing={...q,actions:[[2,'r34']],seat:3}
const copy=JSON.stringify(facing)
const short={...q,stack:[60,...q.stack.slice(1)]}

try {
  const a=await p.resolve(q,legal,.5,()=>assert.fail('unexpected fallback'))
  assert.equal(a.source,'direct')
  assert(!a.projection && !a.stack_projection)
  assert.equal(a.action,'r18')
  const b=await p.resolve(facing,face(34),.5,()=>assert.fail('unexpected fallback'))
  assert.equal(b.source,'projection')
  assert(b.projection && !b.stack_projection)
  assert.equal(b.action,'r102')
  assert.equal(b.infoset,'0r18.')
  assert.equal(b.actual_path,'0r34.')
  assert.deepEqual(b.actions,['f','c','r102'])
  assert.deepEqual(b.prob,(await p.decide({...facing,actions:[[2,'r18']]},face(18),.5)).prob)
  assert.deepEqual(b,await p.resolve({...facing,hole:'AdAh',oppCards:'AcAs',futureBoard:'4c4h4s'},face(34),.5))
  assert.equal(JSON.stringify(facing),copy)
  assert((await p.decide(short,legal,.5)).stack_projection)
  assert((await p.decide(short,legal,.5)).confidence<1)
  assert.equal(await p.decide({...short,seat:3,actions:[[2,'c']]},legal,.5),null)
  assert.equal(await p.decide({...facing,actions:[[2,'r37']]},face(37),.5),null)
  assert.equal(await p.decide({...facing,stack:[600,600,150,...q.stack.slice(3)]},face(34),.5),null)
  assert.equal(await p.decide({...facing,seat:4},face(34),.5),null)
  assert.equal(await p.decide(facing,{...face(34),max:70},.5),null)
  assert.equal(await p.decide({...q,mode:'fixed100'},legal,.5),null)
  assert.equal(await p.decide({...q,board:'2c3h4d'},legal,.5),null)
  await assert.rejects(p.resolve(facing,face(34),.999,()=> 'r2'))
  const strict=createExternal({strictStacks:true})
  try { assert.equal(await createProjection(strict).decide(short,legal,.5),null) } finally {strict.close()}
  const visits={projection:0,rule:0}, draws=[]
  for(let i=0;i<500;i++) {
    const r=await p.resolve(facing,face(34),(i+.5)/500,v=>{draws.push(v);return 'f'})
    visits[r.source]++
    if (r.source==='rule') assert.equal(r.fallback,'gtopen_confidence_gate')
  }
  assert(Math.abs(visits.projection-b.confidence*500)<1)
  assert(draws.every(v=>v>=0 && v<1) && Math.min(...draws)<.01 && Math.max(...draws)>.99)
  console.log('PASS direct, projected and rule sources, sizes, seats, legal limits, depth, conditional uniforms',visits)
} finally {e.close()}
