// Unit checks need no match cache. The default command additionally checks
// the two public reports after the native ledger pass.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {read,root,sha,sum} from '../tools/wpk9/config.mjs'
import {blockMean,critical} from '../tools/wepoker9_rating.mjs'
import {checkReuse,common,validate} from '../tools/wpk9_selective/branch.mjs'

const unit=process.argv[2]==='unit'
assert.equal(process.argv.length,unit?3:2)
const labels=['Abrupt','Gradual','Return'],candidates=['v5','v7']
const positions=Array.from({length:24},(_,i)=>i)
const byLabel=f=>Object.fromEntries(labels.map(l=>[l,f(l)]))
const prefix={cards:'same',rot:0,history:[[0],[1],[2]],ledger:[0,1,2].map(i=>({
  request:{actions:[[3,'x'],[2,'c']],stack:[100,99],button:i},net:[0,-1],
  fee:1,adjustments:[0,0],turns:[{method:'policy',action:'c'}]
}))}
for(const [index,expected] of [[0,false],[1,false],[2,true]]){
  const v=structuredClone(prefix)
  v.ledger[index].request.actions[1][1]='f'
  assert.equal(common(prefix,v,2),expected)
}
for(const mutate of [x=>x.cards='other',x=>x.rot++,x=>x.ledger[1].net[0]++,
  x=>x.ledger[1].fee++,x=>x.ledger[1].adjustments[1]++,x=>x.history[0][0]++,
  x=>x.ledger[2].request.button++,x=>x.ledger[2].request.stack[0]++,x=>x.ledger[2].adjustments[0]++]){
  const v=structuredClone(prefix)
  mutate(v)
  assert.throws(()=>common(prefix,v,2))
}
const reuse={reused:66,rerun:6,byPanel:byLabel(()=>({
  reused:22,rerun:2,reusedBlocks:positions.slice(2),rerunBlocks:[0,1],
  firstHands:[1,200,201,...Array(21).fill(0)],beforeMoved:[1,3,...Array(22).fill(0)]
}))}
const panels=byLabel(()=>({distinct:3,same:21,sharedHands:21*500+399,stages:{before:{moved:4}}}))
const source={result:{selective:panels,response:panels}}
for(const id of candidates){
  checkReuse(reuse,source,id)
  for(const corrupt of [x=>x.rerun--,x=>x.byPanel.Return.reusedBlocks[0]=1,
    x=>x.byPanel.Abrupt.beforeMoved[1]++,x=>x.byPanel.Gradual.firstHands.reverse(),
    x=>x.byPanel.Gradual.rerunBlocks.pop(),x=>x.byPanel.Abrupt.firstHands[1]++]){
    const v=structuredClone(reuse)
    corrupt(v)
    assert.throws(()=>checkReuse(v,source,id))
  }
}
console.log('PASS matched-start deal, balance and 200/201 reuse boundaries')

if(!unit){
  const load=kind=>read(join(root,'reports/wpk9-selective-'+kind+'.json'))
  const main=load('match'),branch=load('branch')
  validate(branch,main)
  assert.equal(branch.verified,24*3*3*500)
  assert.equal(branch.scores.post.arms.v7.hands,21600)
  assert.deepEqual(branch.plan.inputs,main.plan.inputs)
  assert.deepEqual(branch.plan.config.lineups,labels)
  assert.equal(branch.plan.extension.eligibleForPromotion,false)
  assert.equal(branch.plan.extension.parent,main.result.planHash)
  const near=(x,y)=>assert.ok(x===y||Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<1e-8)
  for(const label of [null,...labels]){
    const g=label?branch.scores.panels[label]:branch.scores
    const v=label?branch.v7MinusV5.panels[label]:branch.v7MinusV5
    for(const k of ['all','multi','post','postMulti','early','mid','late']){
      const s=g[k]??g.windows[k],r=v[k]
      assert.equal(r.wins+r.losses+r.ties,24)
      assert.equal(r.diffs.length,24)
      assert.ok(!Object.hasOwn(r,'simultaneous95'))
      near(r.mean,s.arms.v7.bb100-s.arms.v5.bb100)
      const n=s.arms.active.hands/24
      const chips=positions.map(i=>{
        const d=id=>Math.round(s.delta[id].diffs[i]*6*n/100)
        return d('v7')-d('v5')
      })
      const delta=chips.map(c=>c*100/(6*n))
      assert.equal(sum(chips),s.arms.v7.chips-s.arms.v5.chips)
      delta.forEach((v,i)=>near(v,r.diffs[i]))
      const interval=blockMean(delta,critical(23,.025))
      for(const field of Object.keys(interval))near(interval[field],r[field])
    }
  }
  // Re-sign altered payloads too. A valid hash alone cannot demonstrate
  // cancellation or correct reuse of the original control continuations.
  for(const mutate of [v=>v.reuse.v5.rerun++,v=>v.suffix.v7.decisions++,
    v=>v.scores.panels.Return.all.arms.active.chips++,
    v=>v.v7MinusV5.post.diffs[0]++,v=>v.scores.postTiming.active.decisions++,
    v=>v.plan.config.seed++,v=>v.digests[0]=v.digests[1]]){
    const {evidenceHash,...v}=structuredClone(branch)
    mutate(v)
    assert.throws(()=>validate({...v,evidenceHash:sha(v)},main))
  }
  console.log('PASS public 3-arm matched ledger totals, continuation counts and paired V7 vs V5 intervals')
}
