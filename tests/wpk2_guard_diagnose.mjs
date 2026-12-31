import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {root,read} from '../tools/wpk9/config.mjs'
import {member,record,release,validate} from '../tools/wpk9_guard/diagnose.mjs'
import {route} from '../tools/wpk9_guard/trial.mjs'

// Independent index: the first seat after hero is lineup slot b mod 8.
for(let b=0;b<40;b++){
  const hero=(b+2)%9
  assert.throws(()=>member(hero,b))
  for(let j=1;j<=8;j++)assert.equal(member((hero+j)%9,b),(b+j-1)%8)
}
const hidden=()=>assert.fail('private data or settlement leak')
const request={button:8,actions:[[2,'c']],get hole(){return hidden()},get net(){return hidden()}}
const move={seat:2,action:'c',street:0,call:6,pot:36,can_raise:true}
const receipt={actions:[{...move,get board(){return hidden()}}],get net(){return hidden()}}
assert.deepEqual(release(request,receipt,10),{sequence:10,button:8,actions:[move]})
assert.throws(()=>release(request,{actions:[{...move,action:'f'}]},11))
assert.throws(()=>release(request,{actions:[]},11))

const widths={all:500,pre:50,post:300,first20:20,next30:30,ramp:70,plateau:30,
  return20:20,return30:30,late:100}
const cell=()=>({n:0,nonzero:0,aboveHalf:0,assignedNew:0,signal:0,quality:0,postQuality:0})
const sample={signal:.5,quality:.25,postQuality:.125}
function score(label,seat){
  const i=member(seat,0)
  const cells=Array.from({length:8},()=>Object.fromEntries(Object.keys(widths).map(w=>[w,cell()])))
  for(let t=1;t<=500;t++)record(cells,label,0,t,seat,t===201?{...sample,signal:.75}:sample)
  const r=cells[i]
  for(const [k,width] of Object.entries(widths)){
    assert.equal(r[k].n,width)
    assert.equal(r[k].nonzero,width)
    assert.equal(r[k].quality,width/4)
    assert.equal(r[k].postQuality,width/8)
    const crossing=Number(['all','post','first20'].includes(k))
    assert.equal(r[k].aboveHalf,crossing)
    assert.equal(r[k].signal,width/2+crossing/4)
  }
  return r
}
assert.equal(score('Stable',3).post.assignedNew,0)
assert.equal(score('Abrupt',3).post.assignedNew,300)
assert.equal(score('Abrupt',4).post.assignedNew,0)
const returning=score('Return',4)
assert.equal(returning.post.assignedNew,150)
assert.equal(returning.return20.assignedNew,0)
const gradual=score('Gradual',3)
assert.equal(gradual.pre.assignedNew,0)
assert.equal(gradual.plateau.assignedNew,30)
assert.equal(gradual.post.assignedNew,Array.from({length:300},(_,n)=>route('Gradual',78113473,0,0,n+201))
  .filter(r=>r==='new').length)
const file=join(root,'reports/wpk9-guard-drift.json')
if(existsSync(file)){
  const report=read(file)
  validate(report)
  for(const mutate of [
    r=>{r.design.sources['tools/wpk9_guard/drift.mjs']='different'},
    r=>{r.panels.Return.return20.members[1].assignedNew++},
    r=>{r.panels.Stable.all.steady.n--},
    r=>{r.panels.Gradual.ramp.adjustedSignalGap.mean++},
    r=>{r.panels.Abrupt.post.changing.postQuality++}
  ]){
    const copy=structuredClone(report)
    mutate(copy)
    assert.throws(()=>validate(copy))
  }
}
console.log('PASS active-only projection, role rotation, assignments, window boundaries and isolation')
