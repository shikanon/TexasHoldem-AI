// Diagnostic only. It stresses one six-way public path, not poker skill.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {retry} from './cli.mjs'
import {memory,engineFusion,policies} from '../wpk9_fusion/controller.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {root,read,sha,hashFile,freeze} from '../wpk9/config.mjs'
import {assets} from '../wpk9_combined/controller.mjs'

const [mode,output]=process.argv.slice(2)
assert(['smoke','run','verify'].includes(mode))
const file=k=>join(root,'versions/wpk9-v2/retry',k)
const report=output??file('audit.json')
const q=read(file('six.jsonl')),source=read(join(root,'versions/wpk9-v2/session/session.json'))
const proof={format:'wpk2-retry-1',case:hashFile(file('six.jsonl')),records:source.records,
  panel:'B',block:50,rot:3,hand:42,action:21,blockSize:128,maxBatches:32,price:assets('full'),
  policy:currentMode(),code:Object.fromEntries(['tools/wpk9_retry/overlay.py','tools/wpk9_retry/cli.mjs',
    'tools/wpk9_retry/audit.mjs','tools/wpk9_v2/worker.cpp','tools/wpk9_fusion/worker.cpp',
    'include/wpk9_v2/resolve.hpp','include/wpk9_field/search.hpp'].map(k=>[k,hashFile(join(root,k))]))}
assert.equal(source.panels[0].arms.champion.search.limited,1)
assert.equal(q.actions.length,proof.action)
assert.equal(q.hole,'9cQc')
const deck=Array.from('cdhs').flatMap(s=>Array.from('23456789TJQKA',r=>r+s))
function* cases(){
  const left=deck.filter(c=>!q.board.includes(c))
  for(const [i,c] of left.entries())for(const d of left.slice(i+1))
    yield ['fixed',{...q,hole:c+d}]
  // No use of a future board or other players' cards as inputs.
  for(let i=0;i<512;i++){
    const v=deck.map(c=>[sha(['retry1',i,c]),c]).sort().map(x=>x[1])
    yield ['fresh',{...q,board:v.slice(0,4).join(''),hole:v.slice(4,6).join('')}]
  }
}

async function history(){
  const r=memory()
  try{
    let state
    // Deliberately varied observation counts, never the identities of the original bots.
    for(let first=0;first<72;first+=24){
      const events=Array.from({length:24},(_,i)=>Array.from({length:9},(_,k)=>{
        if(k===q.seat)return null
        const x=Array(24).fill(0)
        x[0]=x[2]=1
        x[1]=Number((i+first+k)%12<=k)
        x[3]=Number(x[1]&&k%2===0)
        return x
      }))
      state=await r.request({op:'update',first,seat:q.seat,events})
    }
    assert.equal(state.completed,72)
    assert(state.strength.some(x=>x>0))
    return {completed:state.completed,counts:state.counts,trust:state.strength,
      op:'fusion',policy:policies.indexOf(currentMode())}
  }finally{r.close()}
}
const metrics=()=>({n:0,rejected:0,fixed:0,same:0,changed:0,remaining:0,ms:[],rows:[]})
const stable=({elapsed_ms,...r})=>r
async function compare(arms,q,v){
  const a=await arms[0].request(q)
  const b=await arms[1].request(q)
  assert.deepEqual(a.actions,b.actions)
  assert(b.actions.includes(b.action)&&Math.abs(b.prob.reduce((s,x)=>s+x,0)-1)<1e-6)
  assert(b.elapsed_ms>0&&b.elapsed_ms<q.budget_ms)
  if(!a.limited){
    assert.deepEqual(stable(a),stable(b))
    v.same++
  }else{
    v.rejected++
    if(!b.limited)v.fixed++
    if(b.action!==a.action)v.changed++
  }
  v.remaining+=Number(b.limited)
  v.n++
  v.ms.push(b.elapsed_ms)
  v.rows.push([q.board,q.hole,sha(stable(a)),sha(stable(b)),+a.limited,+b.limited,+(a.action!==b.action)])
  return [a,b]
}
function check(w){
  assert.deepEqual(w.proof,proof)
  const groups={fixed:[],fresh:[]}
  for(const [g,input] of cases())groups[g].push(input)
  for(const [group,observed] of Object.entries(w.summary)){
    assert(['fixed','fresh'].includes(group))
    for(const id of ['static','fusion']){
      const v=observed[id]
      assert.equal(v.n,group==='fixed'?1128:512)
      assert.equal(v.n,v.same+v.rejected)
      assert.equal(v.rejected,v.fixed+v.remaining)
      assert(v.changed<=v.rejected&&v.max<2400&&v.p95>0&&v.p95<=v.max)
      assert(/^[0-9a-f]{64}$/.test(v.digest))
      const rows=w.results[group][id]
      assert.equal(sha(rows),v.digest)
      const expected=groups[group]
      assert.equal(rows.length,expected.length)
      let rejected=0,remaining=0,changed=0
      for(const [i,[board,hole,a,b,x,y,z]] of rows.entries()){
        assert.equal(board,expected[i].board)
        assert.equal(hole,expected[i].hole)
        assert(/^[0-9a-f]{64}$/.test(a)&&/^[0-9a-f]{64}$/.test(b))
        assert([x,y,z].every(t=>t===0||t===1))
        if(!x)assert(!y&&!z&&a===b)
        rejected+=x
        remaining+=y
        changed+=z
      }
      assert.deepEqual([rejected,remaining,changed],[v.rejected,v.remaining,v.changed])
    }
  }
  assert.deepEqual(Object.keys(w.summary),['fixed','fresh'])
  const [a,b]=w.example
  assert(a.limited&&!b.limited&&a.iterations===39&&b.iterations===448)
  assert.equal(a.search.trials,1556)
  assert.equal(b.search.trials,16744)
  assert.equal(a.action,'r1252')
  assert.equal(b.action,'r993')
  assert.deepEqual(a.ev_chips,b.ev_chips)
}
if(mode==='verify'){
  const data=read(report)
  check(data)
  console.log('PASS sampler records and paired comparisons',data.summary)
}else{
  const h=await history()
  const simple=[retry('original'),retry('static')]
  const adapted=[engineFusion(),retry()]
  try{
    const example=(await compare(simple,q,metrics())).map(stable)
    const pair=await compare(adapted,{...q,...h},metrics())
    assert(example[0].limited&&!example[1].limited)
    assert(pair[0].limited&&!pair[1].limited&&pair[1].fusion.considered)
    assert.equal(pair[1].iterations,896)
    assert.deepEqual(pair[1].fusion.reference,example[1].prob)
    const short={...q,iterations:15}
    assert((await simple[1].request(short)).limited)
    assert((await adapted[1].request({...short,...h})).limited)
    await assert.rejects(adapted[1].request({...q,...h,opponents:['KdKc']}))
    await assert.rejects(adapted[1].request({...q,...h,hole:'QsQc'}))
    const summary={},results={}
    let i=0
    for(const [g,input] of cases()){
      if(mode==='smoke'&&i===4)break
      const a=summary[g]??={static:metrics(),fusion:metrics()}
      await compare(simple,input,a.static)
      await compare(adapted,{...input,...h},a.fusion)
      if(++i%50===0)console.log(new Date().toISOString(),'retry',i+'/1640')
    }
    for(const [g,row] of Object.entries(summary)){
      results[g]={}
      for(const [k,v] of Object.entries(row)){
        v.ms.sort((a,b)=>a-b)
        v.p95=v.ms[Math.ceil(.95*v.n)-1]
        v.max=v.ms.at(-1)
        v.digest=sha(v.rows)
        results[g][k]=v.rows
        delete v.ms
        delete v.rows
      }
    }
    if(mode==='run'){
      const data={proof,example,summary,results}
      check(data)
      freeze(report,data)
    }
    console.log('PASS sampler',mode,summary)
  }finally{for(const w of [...adapted,...simple])w.close()}
}
