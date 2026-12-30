import assert from 'node:assert/strict'
import {engines} from '../tools/wpk9_field/controller.mjs'
import {rules} from '../tools/wpk9_v2/engine.mjs'

const rt=engines()
const blank=()=>Array(24).fill(0)
const tight=[24,3,24,2,12,2,10,7,10,0,2,0,4,1,5,4,5,0,1,0,1,1,1,.1]
const loose=[24,19,24,18,12,9,10,1,10,7,18,12,13,11,15,2,15,8,19,10,19,3,19,12]
const rows=[]
for(let opponents=2;opponents<=5;opponents++){
  const seat=11-opponents
  rows.push({seat:seat%9,board:'',actions:[[2,'r18'],...Array.from({length:seat-3},(_,i)=>[(3+i)%9,'f'])]})
  const actions=[[2,'r18'],...[3,4,5,6,7,8].map((s,i)=>[s,i>=7-opponents?'c':'f']),[0,'f'],[1,'c']]
  rows.push({seat:2,board:'Js2h9d',actions:[...actions,[1,'x']]})
  const checked=actions.concat([[1,'x'],[2,'x']],actions.filter(([i,a])=>a==='c'&&i!==1).map(([i])=>[i,'x']))
  rows.push({seat:2,board:'Js2h9dQs',actions:[...checked,[1,'r50']]})
  const end=checked.concat(checked.slice(actions.length))
  rows.push({seat:2,board:'Js2h9dQs4c',actions:[...end,[1,'r50']]})
}
function input(r){
  return {op:'decide',...rules[0],seed:86154321,iterations:5408,budget_ms:1000,
    hole:'AcJd',stack:Array(9).fill(600),button:8,...r}
}
function counts(q){
  return q.stack.map((_,i)=>i===q.seat||q.actions.some(([s,a])=>s===i&&a==='f')?null:
    (i%2?[...loose]:[...tight]))
}
function send(q,c,w=850){
  return rt.field.request({...q,op:'field',weight:w,counts:c})
}
const reverse=v=>v.slice(-4).concat(v.slice(0,-4))
const bump=i=>(i+4)%9
const rotate=q=>({...q,seat:bump(q.seat),button:bump(q.button),
  stack:reverse(q.stack),actions:q.actions.map(([i,a])=>[bump(i),a])})
const tag=x=>[x.action,x.prob,x.field,x.effective,x.trials]
let sample=0,changed=0
try{
  for(const entry of rows){
    const q=input(entry),c=counts(q),base=await rt.primary.analyze(q)
    assert(base.experiment.adopted&&base.search&&!base.limited,JSON.stringify(q))
    const z=await send(q,c,0),a=await send(q,c)
    assert.deepEqual(tag(z),[base.action,base.prob,base.search.field_mass,
      base.search.effective_combos,base.search.trials])
    const masked=await send(q,c.map(x=>x===null?null:blank()))
    assert.deepEqual(tag(z),tag(masked))
    assert.deepEqual(tag(a),tag(await send(rotate(q),reverse(c))))
    assert.equal(a.known,c.filter(Boolean).length)
    assert(a.accepted&&!a.limited&&a.elapsed_ms<1000&&a.samples===base.iterations)
    assert.deepEqual(a.actions,base.actions)
    const b=await send({...q,hole:'JdAc'},c)
    assert.deepEqual(tag(b),tag(a))
    const swapped=await send(q,c.map(x=>!x?x:x[1]===3?loose:tight))
    changed+=Number(JSON.stringify(a.prob)!==JSON.stringify(swapped.prob))
    sample++
  }
  const q=input(rows[1]),c=counts(q),reference=await send(q,c)
  const wrong=[{...q,other:'8d9s'},{...q,seed:-2},{...q,budget_ms:1001},
    {...q,hole:'Js2d'},{...q,mode:'fixed100'},{...q,seat:3}]
  for(const bad of wrong)await assert.rejects(send(bad,c))
  await assert.rejects(send(q,c.map((x,k)=>k===2?tight:x)))
  await assert.rejects(send(q,c.map(x=>x?[-1,...x.slice(1)]:x)))
  await assert.rejects(send(q,c.map(x=>x?[...x,0]:x)))
  await assert.rejects(send(q,c,1001))
  assert.deepEqual(tag(reference),tag(await send(q,c)))
  assert(changed>sample/2)
  console.log('PASS field',sample,'zero-conditioning parity, post-rotation and swap sensitivity',changed)
}finally{rt.close()}
