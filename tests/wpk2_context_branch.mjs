// Unit checks by default. With "pilot ContextPilot1", exercise a short
// prefix and all three continuations on the separate 35-hand pilot only.
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {root,normalize,sha,freeze,name,read} from '../tools/wpk9/config.mjs'
import {blockPath,loadBlock} from '../tools/wpk9/run.mjs'
import {runtime} from '../tools/wpk9/play.mjs'
import {matched,derive,waitFor,buildBlock,compare,report} from '../tools/wpk9_context/branch.mjs'
import {prepare,candidates,trainer,by} from '../tools/wpk9_context/protocol.mjs'

const lab=join(root,'.local/wpk2')
mkdirSync(lab,{recursive:true})
const dir=mkdtempSync(join(lab,'BranchTest'))
const file=blockPath(dir,0),lock=join(dir,'.running')
try{
  const turn={method:'net',action:'c'}
  const hand={request:{stack:[600,600,600],button:0,actions:[[1,'c']]},adjustments:[0,0,0],
    net:[0,0,0],fee:0,turns:[turn]}
  const baseline={rot:0,cards:'same',history:[[0],[0]],ledger:[hand,structuredClone(hand)]}
  const copy=structuredClone(baseline)
  copy.ledger[0].turns[0].method='replay'
  copy.ledger[1].request.actions[0][1]='f'
  matched(baseline,copy,1)
  for(const breakIt of [
    r=>r.rot++,r=>r.cards='other',r=>r.history[0][0]++,r=>r.ledger[0].net[1]++,
    r=>r.ledger[0].request.actions[0][1]='f',r=>r.ledger[1].request.stack[2]--,
    r=>r.ledger[1].adjustments[1]++,r=>r.ledger[0].turns[0].method='net',
    r=>r.ledger[1].turns[0].method='replay',r=>r.ledger[1].turns[0].fallback='timeout'
  ]){
    const bad=structuredClone(copy)
    breakIt(bad)
    assert.throws(()=>matched(baseline,bad,1))
  }
  await assert.rejects(waitFor(dir,0,5),/no active producer/)
  writeFileSync(lock,String(process.pid),{flag:'wx'})
  await Promise.all([waitFor(dir,0,5),delay(15).then(()=>freeze(file,{}))])
  unlinkSync(lock);unlinkSync(file)
  console.log('PASS prefix, boundary, active-producer wait and post-cut checks')

  const [op,src='ContextPilot1',seed='FullExam1']=process.argv.slice(2)
  if(op){
    assert.ok(op==='pilot'&&name(src)&&name(seed))
    const snapshot=read(join(lab,seed,'seed.json'))
    const parent=prepare(snapshot,false,true),controls=prepare(snapshot)
    const matchedPlan=derive(parent,controls,snapshot)
    assert.equal(matchedPlan.config.jobs,3)
    assert.deepEqual(matchedPlan.config.lineups,['Abrupt'])
    assert.equal(matchedPlan.extension.eligibleForPromotion,false)
    const bad=structuredClone(parent)
    bad.config.seed++
    assert.throws(()=>derive(bad,controls,snapshot))
    const source=join(lab,src),pilot=prepare(snapshot,true,true)
    assert.equal(sha(pilot),sha(read(join(source,'plan.json'))))
    // Uses the pilot's public path, without a style change in these 35 hands.
    const config=normalize({...pilot.config,switch_at:20,lineups:['Abrupt'],
      arms:by(['active',...candidates],id=>pilot.config.arms[id])})
    const plan={...pilot,config},original=loadBlock(source,pilot,0)
    const rt=await runtime(config,trainer)
    try{
      const data=await buildBlock(rt,plan,original)
      compare(data,plan,original)
      freeze(file,{hash:sha(data),data})
      const result=await report(source,dir,plan,pilot)
      assert.equal(result.verified,140)
      assert.equal(result.handsPerArm,15)
      assert.equal(result.newContinuationHands,45)
      for(const id of candidates){
        assert.equal(result.scores.post.delta[id].lower,null)
        assert.ok(!Object.hasOwn(result.scores.post.delta[id],'simultaneous95'))
        assert.ok(result.scores.postTiming[id].decisions>0)
      }
      console.log('PASS matched pilot, three takeovers, replayed public receipts and secondary summary')
    }finally{rt.close()}
  }
}finally{
  for(const path of [file,lock])try{unlinkSync(path)}catch(e){if(e.code!=='ENOENT')throw e}
  rmdirSync(dir)
}
