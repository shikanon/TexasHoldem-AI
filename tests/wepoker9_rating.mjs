import assert from 'node:assert/strict'
import { rate } from '../tools/wepoker9_rating.mjs'

const args={hands:100,rotations:1,baseline:'v03'}
const panel=(n,score)=>Array.from({length:n},(_,block)=>({block,scores:score(block)}))
const near=(a,b,t=1e-8)=>assert.ok(Number.isFinite(a) && Math.abs(a-b)<=t,String(a)+' vs '+String(b))

// One-sided t critical values for several panel sizes.
for (const [n,q] of [[2,6.3137515147],[3,2.9199855804],[4,2.3533634348],[11,1.8124611228],
                    [31,1.6972608866],[100,1.6603911560],[1000,1.6463803454]]) {
  const result=rate(panel(n,i=>({v03:[i],v04:[i+1]})),args)
  near(result.critical_t,q)
  assert.equal(result.ratings.v04.paired.lower,null) // constant difference
  assert.equal(result.ratings.v04.significant_gain,null)
}
const row=panel(1,()=>({v03:[-6],research:[12]}))
const one=rate(row,{...args,hands:10})
assert.deepEqual(one.ranking,['research','v03'])
assert.equal(one.ratings.research.absolute.mean,20)
assert.equal(one.ratings.research.paired.mean,30)
assert.equal(one.ratings.research.paired.se,null)
assert.equal(one.ratings.research.es5,null)
assert.equal(one.ratings.research.tail_regression,null)
assert.equal(one.promoted,null)

// Repeating the same window nine ways cannot raise statistical significance.
const paired=panel(11,i=>({v03:[i*600],x:[i*600+i*6],loser:[-60]}))
const standard=rate(paired,args)
const corrected=rate(paired,{...args,comparisons:2})
near(corrected.critical_t,2.228138852)
near(standard.ratings.x.paired.mean,5)
near(standard.ratings.x.paired.se,1)
assert.ok(corrected.ratings.x.paired.lower<standard.ratings.x.paired.lower)
assert.equal(standard.ratings.x.significant_gain,true)
assert.equal(standard.ratings.x.es5,null)
assert.equal(standard.ratings.loser.significant_gain,false)
assert.equal(standard.promoted,null)
const nine=rate(panel(11,i=>Object.fromEntries(Object.entries(paired[i].scores).map(
  ([k,[v]])=>[k,Array(9).fill(v)]))),{...args,rotations:9})
assert.equal(nine.blocks,11)
assert.equal(nine.hands_per_policy,9900)
assert.deepEqual(nine.ratings.x.paired,standard.ratings.x.paired)

// Independent naive ES oracle, with exactly 1/20 of the empirical mass.
// Deliberately use different worst blocks for each version.
function naive(rows,id) {
  const a=rows.flatMap(r=>r.scores[id]).sort((a,b)=>a-b)
  let left=a.length, loss=0
  for (const v of a) {
    if (!left) break
    const weight=Math.min(20,left)
    loss-=weight*v
    left-=weight
  }
  return loss/a.length/6
}
for (const n of [20,21,40,43,80,113]) for (const rotations of [1,2,5,9]) {
  const values=(i,key)=>Array.from({length:rotations},(_,j)=>((i*193+j*271+key)%1103)-600)
  const rows=panel(n,i=>({v03:values(i,0),x:values(i,400)}))
  const result=rate(rows,{...args,rotations})
  const r=result.ratings.x
  const diff=a=>naive(a,'x')-naive(a,'v03')
  near(r.es5,naive(rows,'x'))
  near(r.paired_es5.mean,diff(rows))
  if (n>=40) {
    const deleted=rows.map((_,i)=>diff(rows.filter((_,k)=>i!==k)))
    const mean=deleted.reduce((a,b)=>a+b,0)/n
    near(r.paired_es5.se,Math.sqrt(deleted.reduce((s,v)=>s+(v-mean)**2,0)*(n-1)/n))
  } else assert.equal(r.paired_es5.se,null)
  assert.equal(rate(rows,{...args,rotations,hands:99}).ratings.x.es5,null)
}
const opposite=rate(panel(20,i=>({v03:[i===3?-600:0],x:[i===6?-600:0]})),args)
assert.equal(opposite.ratings.x.es5,100)
assert.equal(opposite.ratings.x.paired_es5.mean,0)
const tail=rate(panel(200,i=>({v03:[i*6],risk:[i*7-600],safer:[i*7+600]})),args)
assert.equal(tail.ratings.risk.tail_regression,true)
assert.equal(tail.ratings.safer.tail_regression,false)

for (const input of [[],[...row,...row], [...row,{block:2,scores:{v03:[0]}}],
  panel(1,()=>({v03:[NaN]})),panel(1,()=>({v03:[0,1]})),panel(1,()=>({v03:Array(1)})),
  panel(1,()=>({v03:[.5]})),panel(1,()=>({x:[1]}))]) assert.throws(()=>rate(input,args))
for (const change of [{alpha:0},{alpha:1},{comparisons:-1},{hands:101},{rotations:0}])
  assert.throws(()=>rate(row,{...args,...change}))
console.log('WPK9 ratings OK — paired blocks, t limits, rankings and clustered ES5')
