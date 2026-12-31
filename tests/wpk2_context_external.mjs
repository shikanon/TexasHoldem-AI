import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {hand,continues,validate} from '../tools/wpk9_context/external.mjs'

const prefix=[0,0,2,0,0,0,0,0,0,0,4,0,0,0,0,3,6,...Array(9).fill(99)]
const actions=[2,18,3,-1,4,-1,5,-1,6,-1,7,-1,8,-1,0,-1,1,-1]
const line=rows=>'ftp 6 18 '+rows.concat(actions).join(' ')
const x=hand(line(prefix)),next={...x,mask:16}
assert.equal(x.button,1)
assert.deepEqual(x.actions.map(a=>a.seat),[4,5,6,7,8,0,1,2,3])
assert.deepEqual(x.actions.map(a=>a.call),[6,18,18,18,18,18,18,15,12])
assert.deepEqual(x.actions.map(a=>a.live),[9,9,8,7,6,5,4,3,2])
assert.ok(continues(x,next,4))
assert.ok(!continues(x,next,3))
assert.ok(!continues(x,{...next,g:1},4))
assert.ok(!continues(x,hand('ftp 6 18 BAD'),4))
assert.ok(!continues(hand('ftp 6 18 BAD'),next,4))
assert.ok(!continues({...x,symbols:Array(9).fill(-1)},next,4))
const bad=prefix.slice()
bad[10]=0
assert.throws(()=>hand(line(bad)),/disagreement/)

// The small blind's short shove to 22 does not reopen the 18 opener.
// Three seats still contest the flop even though only two can act.
const betting=[2,18,3,-1,4,-1,5,-1,6,-1,7,-1,8,-1,0,22,1,0,2,0,
  -1,0,1,10,2,0,-1,0,1,0,2,67,1,-1,-1,0]
const sample=hand('ftp 6 18 1 0 0 3 3 2 10 2 5 0 0 0 0 0 0 3 6 22 '+
  Array(8).fill(99).concat(betting).join(' '))
assert.deepEqual(sample.streetLive,[3,3,2])
assert.equal(sample.actions[9].can_raise,false)
assert.equal(sample.actions[9].call,4)
assert.equal(sample.actions[10].pot,66)
assert.equal(sample.actions[10].live,3)
assert.equal(sample.actions.at(-1).can_raise,false)
assert.equal(sample.actions.at(-1).call,67)

const r=JSON.parse(readFileSync(new URL('../reports/wpk9-context-external.json',import.meta.url)))
validate(r)
assert.equal(r.plan.promotion,false)
assert.equal(r.total.hands,33322)
assert.equal(r.total.scores.first.all.n,296963)
assert.equal(r.total.scores.first.past10.n,40735)
assert.equal(r.total.scores.first.past25.n,1782)
assert.equal(r.total.scores.first.past10.tables,238)
const sum=xs=>xs.reduce((a,b)=>a+b,0)
for(const [scope,s] of Object.entries(r.total.scores)){
  assert.ok(s.past25.n<=s.past10.n&&s.past10.n<=s.all.n)
  if(scope!=='first')assert.ok((s.sameChannel10?.n??0)<=s.past10.n)
  for(const [window,w] of Object.entries(s))for(const groups of [r.sites,r.stakes]){
    const parts=Object.values(groups).map(g=>g.scores[scope][window]).filter(Boolean)
    assert.equal(sum(parts.map(g=>g.n)),w?.n??0)
    if(!w)continue
    assert.equal(sum(parts.map(g=>g.withHistory)),w.withHistory)
    for(const model of ['v1','v2'])for(const k of ['log','brier','raiseBrier','meanRaise']){
      const weighted=sum(parts.map(g=>g.n*g[model][k]))/w.n
      assert.ok(Math.abs(weighted-w[model][k])<1e-9)
    }
  }
  const unlinked=r.sites.ong.scores[scope].all
  assert.deepEqual(unlinked.v1,unlinked.v2)
  assert.equal(unlinked.withHistory,0)
}
assert.ok(r.total.scores.multi.all.n<=r.total.scores.post.all.n)
const wrong=structuredClone(r)
wrong.total.scores.first.all.n++
assert.throws(()=>validate(wrong))
console.log('PASS external replay, mask resets, skipped hands, position reference, all site and stake totals')
