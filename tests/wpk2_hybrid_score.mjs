// Read-only arithmetic checks. With a directory, also recalculate the
// saved scores from its digest-checked blocks. The match runner performs
// the independent settlement replay.
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {read} from '../tools/wpk9/config.mjs'
import {score,summarize} from '../tools/wpk9_hybrid/score.mjs'

const [command='verify',directory,...extra]=process.argv.slice(2)
assert.ok(command==='verify'&&!extra.length,'usage: node tests/wpk2_hybrid_score.mjs verify [DIR]')
const near=(x,y)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<1e-8,JSON.stringify([x,y]))
const cfg={phase:'pilot',hands:80,switch_at:20,blocks:3,rotations:2,room_ids:[0],
  budget_ms:2400,lineups:['Wave','Reverse','R','Swaps'],baseline:'active',
  arms:{candidate:{},active:{},identical:{}}}
const array=(n,f)=>Array.from({length:n},(_,i)=>f(i))
function fixtures(c,payoff){
  return array(c.blocks,index=>({index,panels:c.lineups.map(label=>{
    const results={}
    for(const id of Object.keys(c.arms))results[id]=array(c.rotations,j=>{
      const rot=(index+j)%9
      const trace={mixed:2,changed:1,weight:.75,correction:.5,raises:2,preRaises:2,pre:3,postRaises:0,post:1}
      return {rot,history:array(c.hands,h=>[id==='candidate'?payoff(label,index,j,h+1):0]),
        times:[10,2400000,2400001,3000000],search:{decisions:4,limited:1,fallbacks:0,timeouts:0},
        stats:{adapters:{[(2+rot)%9]:{trace}}}}
    })
    return {label,results}
  })}))
}

// Unequal phase lengths; the shift is applied at the 21st hand. A
// rotation offset must cancel before computing the paired interval.
const data=fixtures(cfg,(line,b,j,hand)=>{
  const offset=j?1:-1
  if(line==='R')return 6+offset
  if(line==='Reverse')return -6+offset
  if(line==='Wave')return offset
  if(hand<=20)return 6+offset
  return [6,-3,0][b]+offset+(hand<=40?6:hand<=70?-12:24)
})
const report=summarize(cfg,data)
const s=report.panels.Swaps,d=s.post.delta.candidate
assert.deepEqual(d.diffs,[100,-50,0])
assert.deepEqual([d.wins,d.losses,d.ties],[1,1,1])
assert.deepEqual(d.leaveOneOut,{min:-25,max:50,positive:2,negative:1,zero:0,sameDirection:false})
near(d.mean,50/3)
const se=Math.sqrt((10000+2500-2500/3)/6)
near(d.se,se)
near(d.lower,50/3-4.30265272975*se)
near(d.upper,50/3+4.30265272975*se)
assert.deepEqual(s.first20.delta.candidate.diffs,[200,50,100])
assert.deepEqual(s.first50.delta.candidate.diffs,[20,-130,-80])
near(s.before.arms.candidate.bb100,100)
near(s.all.arms.candidate.bb100,37.5)
near(report.post.arms.candidate.bb100,(50/3-100)/3)
near(report.all.arms.candidate.bb100,9.375)
assert.equal(report.all.arms.active.hands,24*80)
assert.equal(report.post.arms.candidate.hands,18*60)
assert.equal(report.post.delta.identical.ties,3)
assert.equal(report.post.delta.identical.lower,null)
assert.ok(report.panels.R.all.delta.candidate.leaveOneOut.sameDirection)
near(report.all.arms.candidate.worstSessionBB,-560/6)
const t=report.timing.candidate
assert.deepEqual([t.decisions,t.overBudget,t.atLeast3000Ms,t.p99Ms,t.maxMs],[96,48,24,3000,3000])
assert.deepEqual([t.mixed,t.changed,t.weight,t.correction,t.preRaises,t.pre,t.postRaises,t.post],
  [48,24,18,12,48,72,0,24])
near(t.meanWeight,.75/4)
near(t.meanCorrection,.5/4)
near(t.preRaiseRate,2/3)
near(t.postRaiseRate,0)
assert.throws(()=>summarize(cfg,data.slice(0,2)),/incomplete paired blocks/)
assert.throws(()=>summarize({...cfg,hands:81},data),/truncated session/)

// Long single-rotation sessions. 54 sessions give 2.7 observations in
// the worst five percent; a rounded cutoff would change this result.
const long={...cfg,phase:'holdout',hands:500,switch_at:200,rotations:1,blocks:54,
  arms:{active:{},candidate:{}}}
const source=fixtures(long,(_,b,j,h)=>h===201?-6*(54-b):0)
const tail=summarize(long,source).panels.Swaps
assert.equal(tail.before.arms.candidate.bb100,0)
assert.equal(tail.post.arms.active.hands,54*300)
near(tail.post.arms.candidate.bb100,-27.5/3)
near(tail.all.arms.candidate.bb100,-27.5/5)
near(tail.post.arms.candidate.es5LossBB,(54+53+.7*52)/2.7)
assert.equal(tail.post.delta.candidate.leaveOneOut.negative,54)
assert.equal(tail.post.delta.candidate.diffs.length,54)
if(directory){
  const dir=resolve(directory),plan=read(join(dir,'plan.json')),saved=read(join(dir,'result.json'))
  const expected=saved.scores??saved.score??saved.summary??saved
  const actual=score(dir,plan)
  for(const key of ['all','post','panels','timing'])
    assert.deepEqual(JSON.parse(JSON.stringify(actual[key])),expected[key],key+' scores differ')
  console.log('PASS recomputed hybrid scores for',plan.config.blocks,'saved deck blocks')
}
console.log('PASS hybrid timing, boundaries, paired contrasts, deleted blocks and fractional tail losses')
