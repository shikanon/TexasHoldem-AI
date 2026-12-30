import assert from 'node:assert/strict'
import {equityRule} from '../tools/wpk9_equity/index.mjs'

// Unit tests only. No match, solver, test-deck file or evaluation lineup.
const tight='equity_tight', loose='equity_loose'
const pre={seat:2,button:8,bb:6,hole:'AsAh',board:'',actions:[]}
const open={pot:36,bet:6,legal:{call:6,raise:true,min:12,max:597}}
const noEvaluation=()=>{throw Error('preflop must not simulate')}
for (const kind of [tight,loose]) {
  assert.match(equityRule(kind,pre,open,.5,noEvaluation),/^r/)
  assert.equal(equityRule(kind,{...pre,hole:'7c2s'},open,.5,noEvaluation),'f')
  assert.equal(equityRule(kind,pre,{...open,legal:{call:6,raise:false}},.2,noEvaluation),'c')
  assert.equal(equityRule(kind,pre,{...open,legal:{call:6,raise:true,min:10,max:10}},.9,noEvaluation),'r10')
}
assert.throws(()=>equityRule('other',pre,open,.5,noEvaluation),/invalid/)
assert.throws(()=>equityRule(tight,pre,open,1,noEvaluation),/invalid/)
assert.throws(()=>equityRule(tight,{...pre,hole:'AsAs'},open,.5,noEvaluation),/invalid/)
const ranks='23456789TJQKA'
const deck=Array.from(ranks,r=>Array.from('cdhs',s=>r+s)).flat()
function frequency(kind,seat) {
  let played=0
  for (const [i,a] of deck.entries()) for (const b of deck.slice(0,i)) {
    const actions=Array.from({length:seat-2},(_,j)=>[j+2,'f'])
    if (equityRule(kind,{...pre,seat,hole:a+b,actions},open,.5,noEvaluation)!=='f') played++
  }
  return played/1326
}
assert.ok(frequency(loose,2)>frequency(tight,2))
assert.ok(frequency(tight,8)>frequency(tight,2))

const prefix=[[2,'f'],[3,'f'],[4,'f'],[5,'f'],[6,'f'],[7,'f'],[8,'r18'],[0,'f'],[1,'c'],[1,'r30']]
const q={seat:8,button:8,bb:6,hole:'AsAh',board:'2c3d4h',actions:prefix,
  get seed(){throw Error('hidden seed')},get show(){throw Error('showdown')},
  get deck(){throw Error('future cards')},get players(){throw Error('identity')}}
const view={pot:96,bet:30,legal:{call:30,raise:true,min:60,max:579},
  get seats(){throw Error('other seats')},get hole(){throw Error('private array')},
  get board(){throw Error('unprojected board')}}
const cardsBefore=JSON.stringify(prefix)
function simulate(kind,q,live,u,numberOfWins) {
  const traces=[]
  function evaluate(cards) {
    const actor=traces.length%live
    const trial=Math.floor(traces.length/live)
    traces.push(cards)
    return actor===0?Number(trial<numberOfWins)*2:1
  }
  const action=equityRule(kind,q,view,u,evaluate)
  assert.equal(traces.length,48*live)
  const known=q.board.match(/../g)
  for (let t=0;t<48;t++) {
    const group=traces.slice(t*live,(t+1)*live)
    const runout=group[0].slice(2)
    assert.deepEqual(group[0].slice(0,2).sort(),q.hole.match(/../g).sort())
    assert.ok(known.every(c=>runout.includes(c)))
    const cards=[...runout]
    for (const row of group) {
      assert.equal(row.length,7)
      assert.deepEqual(row.slice(2),runout)
      cards.push(row[0],row[1])
    }
    assert.equal(new Set(cards).size,5+live*2)
    assert.ok(cards.every(c=>deck.includes(c)))
  }
  assert.ok(new Set(traces.map(c=>c.join(''))).size>10)
  return {action,traces}
}
const before=Math.random
try {
  Math.random=()=>{throw Error('global randomness')}
  const a=simulate(tight,q,2,.5,13)
  const b=simulate(loose,q,2,.5,13)
  assert.equal(a.action,'f')
  assert.equal(b.action,'c')
  assert.deepEqual(a.traces,b.traces)
  assert.deepEqual(a,simulate(tight,q,2,.99,13))
  const renamed={seat:0,button:0,bb:6,hole:'AhAs',board:'4h3d2c',
    actions:prefix.map(([s,m])=>[(s+1)%9,m])}
  assert.deepEqual(a,simulate(tight,renamed,2,.3,13))
  const multi={...pre,actions:[],board:'2c3d4h5s'}
  assert.match(simulate(loose,multi,9,.2,48).action,/^r/)
  assert.equal(simulate(tight,{...multi,board:'2c3d4h5s6h'},9,.2,0).action,'f')
} finally { Math.random=before }
assert.equal(JSON.stringify(prefix),cardsBefore)
const check={pot:66,bet:0,legal:{call:0,raise:true,min:6,max:579}}
assert.equal(equityRule(tight,q,check,.5,()=>42),'x')
assert.equal(equityRule(tight,q,view,.5,()=>42),'c')
const win=cards=>cards.slice(0,2).includes('As')?100:1
const lose=cards=>cards.slice(0,2).includes('As')?1:100
assert.equal(equityRule(loose,q,{...check,legal:{call:0,raise:true,min:6,max:8}},.9,win),'r8')
assert.equal(equityRule(loose,q,{...check,legal:{call:0,raise:false}},.9,win),'x')
assert.equal(equityRule(tight,q,view,.01,lose),'f')
assert.equal(equityRule(tight,q,check,.99,lose),'x')
assert.throws(()=>equityRule(tight,q,view,.5,()=>NaN),/invalid/)
assert.throws(()=>equityRule(tight,q,{...check,legal:{call:0,raise:true,min:10,max:5}},.5,win),/invalid/)
console.log('ok: isolated 48-trial equity, blind-safe sampling, combo widths, ties, all-in bounds')
