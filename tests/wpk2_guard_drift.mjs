import assert from 'node:assert/strict'
import {DriftBook} from '../tools/wpk9_guard/drift.mjs'

// Public-decision fixtures. No card, payoff or examination input.
const pre=(action,seat=2)=>({street:0,seat,call:6,pot:36,can_raise:true,action})
const free={street:1,seat:2,call:0,pot:45,can_raise:true,action:'r18'}
const blank={signal:0,quality:0,postQuality:0}
const settle=(b,actions,next)=>b.observe({sequence:b.completed+1,button:8,actions},next)
const value=b=>b.snapshot()[2]
const book=new DriftBook({hero:0})
assert.deepEqual(book.snapshot(),Array(9).fill(blank))
settle(book,[pre('c')])
assert.deepEqual(value(book),blank)
for(let i=1;i<100;i++)settle(book,[pre('c'),pre('r15',0)])
assert.ok(value(book).quality>0)
assert.equal(value(book).postQuality,0)
assert.deepEqual(book.snapshot()[0],blank)
const before=book.snapshot()
const leaked=book.snapshot()
leaked[2].quality=10
assert.deepEqual(book.snapshot(),before)
assert.throws(()=>book.observe({sequence:100,button:8,actions:[]}))
assert.throws(()=>settle(book,[pre('c'),{...free,action:'f'}]))
assert.equal(book.completed,100)
assert.deepEqual(book.snapshot(),before)
settle(book,[])
settle(book,[{...free,action:'x',can_raise:false}])
assert.deepEqual(book.snapshot(),before)
assert.equal(book.completed,102)

const ids=Array.from({length:9},(_,i)=>'member-'+i)
const swap=ids.slice()
;[swap[2],swap[3]]=[swap[3],swap[2]]
const a=new DriftBook({hero:0,roster:ids})
for(let i=0;i<60;i++)settle(a,[pre('c'),free])
const observed=value(a)
assert.ok(observed.postQuality>0)
settle(a,[],swap)
assert.deepEqual(a.snapshot()[3],observed)
assert.deepEqual(value(a),blank)
const duplicate=ids.slice()
duplicate[3]=duplicate[2]
settle(a,[],duplicate)
assert.deepEqual(value(a),blank)
assert.deepEqual(a.snapshot()[3],blank)
settle(a,[pre('f'),pre('r24',3)],Array(9).fill(null))
assert.deepEqual(a.snapshot(),Array(9).fill(blank))
settle(a,[pre('r24')],ids)
assert.deepEqual(value(a),observed)

// One vote per hand per channel. Hidden fields throw if read, including
// on the last action of a hand and during the following observation.
const forbidden=()=>assert.fail('read private data')
const single=new DriftBook(),twice=new DriftBook()
for(let i=1;i<=40;i++){
  settle(single,[pre('c'),free])
  twice.observe({sequence:i,button:8,actions:[pre('c'),{...free,get hole(){return forbidden()}},
    {...free,street:2,action:'x'}],get board(){return forbidden()},get net(){return forbidden()}})
}
assert.deepEqual(single.snapshot(),twice.snapshot())
const isolated=new DriftBook()
for(let i=0;i<40;i++)settle(isolated,[free])
assert.equal(value(isolated).quality,0)
assert.ok(value(isolated).postQuality>0)

// Preflop regime evidence may age postflop confidence. It cannot improve
// that confidence, even as drift subsides, until a postflop action occurs.
const coupled=new DriftBook()
for(let i=1;i<=180;i++)settle(coupled,[pre('c'),free])
const initial=value(coupled).postQuality
for(let i=1;i<=60;i++){
  const old=value(coupled).postQuality
  settle(coupled,[pre('r24')])
  assert.ok(value(coupled).postQuality<=old)
}
const low=value(coupled)
assert.ok(low.postQuality<initial&&low.signal>.5)
for(let i=1;i<=60;i++)settle(coupled,[pre('r24'),free])
assert.ok(value(coupled).postQuality>low.postQuality)

// Matched synthetic streams. Only the test harness knows the transition
// time. A 0.5 diagnostic crossing is never used by the detector itself.
function evaluate(from,to,length=1){
  let sum=0,alerts=0,visits=0
  for(let i=0;i<48;i++){
    let seed=0x517cc1b7+104729*i
    const b=new DriftBook({hero:0})
    for(let t=1;t<=300;t++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0
      const rate=from+(to-from)*Math.max(0,Math.min(1,(t-200)/length))
      settle(b,[pre(seed/2**32<rate?'r24':'f')])
      if(t<=200)continue
      const s=value(b)
      assert.ok(Object.values(s).every(v=>Number.isFinite(v)&&v>=0&&v<=1))
      sum+=s.signal
      alerts+=Number(s.signal>.5)
      visits++
    }
  }
  return {opportunities:visits,mean:sum/visits,aboveHalf:alerts/visits}
}
const stats={
  stationary:evaluate(.5,.5),
  tighter:evaluate(.70,.10),
  looser:evaluate(.10,.70),
  gradual:evaluate(.10,.70,80),
  modest:evaluate(.22,.35)
}
assert.ok(stats.stationary.aboveHalf<.05)
for(const k of ['tighter','looser','gradual'])assert.ok(stats[k].mean>stats.stationary.mean+.05)
console.log('PASS V4 public drift, identity, cold start, sparse postflop and matched synthetic streams',stats)
