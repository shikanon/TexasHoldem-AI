// Fast integration by default. --train also crosses the live practice
// trigger and prospective check. Specify --train trained or --train offline
// to run just that table through the 151-hand test.
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

const train=process.argv.includes('--train'),hands=train?151:8
const keys=['hands','interval','training','trained','accepted','rejected',
  'activeThrough','pendingThrough','lastMs','failures','rolledBack','late','prospective'].sort()
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
function inspect(s,n,style){
  assert.equal(s.style,style)
  assert.equal(s.status,'research')
  assert.deepEqual(s.lineup,Array(9).fill(style))
  assert.equal(s.observed,n)
  assert.equal(s.profiles[0],null)
  assert.ok(s.profiles.slice(1).every(p=>p.hands===n&&unit(p.trust)&&unit(p.change)))
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  const l=s.learning
  assert.deepEqual(Object.keys(l).sort(),keys)
  assert.equal(l.hands,n)
  assert.equal(l.interval,100)
  assert.equal(l.prospective,50)
  assert.equal(typeof l.training,'boolean')
  assert.equal(l.failures,0)
  assert.equal(l.rolledBack,0)
  assert.equal(l.late,0)
  for(const k of ['trained','accepted','rejected','activeThrough','pendingThrough'])
    assert.ok(Number.isSafeInteger(l[k])&&l[k]>=0)
  assert.ok(l.activeThrough<=n&&l.pendingThrough<=n)
  assert.ok(l.trained<=Math.floor(n/l.interval))
  if(n<l.interval){
    assert.ok(!l.training&&!l.accepted&&!l.rejected&&!l.activeThrough&&!l.pendingThrough)
    assert.equal(l.lastMs,null)
  }
}
function review({fusion:f,historyHands,prob},n,through,style){
  assert.equal(historyHands,n)
  assert.equal(f.observed,n)
  assert.equal(f.modelThrough,through)
  assert.ok(f.bayes&&f[style])
  assert.ok(!(style==='offline'?'trained' in f:'offline' in f))
  if(style==='trained')assert.deepEqual([f.riskScale,f.valueScale],[1,1])
  assert.doesNotMatch(JSON.stringify(f),/roster|member|session_id|user_id|hole|seed|board|stack|counts|frames|beta/i)
  assert.equal(f.trust.length,9)
  assert.equal(f.trust[0],0)
  assert.ok([...f.trust,f.confidence,f.weight,f.correction,f.riskScale,f.valueScale].every(unit))
  assert.ok(f.riskScale<=f.valueScale+1e-7)
  assert.ok(f.weight<=.93*f.confidence*f.riskScale+1e-7)
  if(f.considered){
    assert.ok(Number.isFinite(f.valueEdge)&&Number.isFinite(f.valueSpread)&&f.valueSpread>=0)
  }else assert.deepEqual([f.valueEdge,f.valueSpread],[null,null])
  for(const [j,p] of prob.entries())
    assert.ok(Math.abs(p-(1-f.weight)*f.reference[j]-f.weight*f.response[j])<1e-6)
}

const target=process.argv.slice(2).find(x=>x!=='--train')
if(target)assert.ok(['trained','offline'].includes(target))
for(const style of target?[target]:['trained','offline']){
  const game=new Practice()
  try{
    let s=await game.startDefault()
    assert.equal(s.style,s.selection.style)
    assert.notEqual(s.style,style)
    assert.ok(!('learning' in s))
    const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
    const start=(style,room=0)=>move('start',{room,depth:100,style})
    for(let i=1;i<6;i++)await assert.rejects(start(style,i))
    await assert.rejects(move('start',{style:'round',substitute:style,room:0,depth:100}))
    assert.throws(()=>new Notebook(100,style))
    s=await start('fusion')
    s=await move('play',{action:'f'})
    const notebook=game.notebook()
    s=await start(style)
    inspect(s,0,style)
    const initial=structuredClone(s.learning)
    await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook}))
    assert.deepEqual(game.read(),s)
    for(let i=0;i<hands;i++){
      if(i)s=await move('next')
      const through=s.learning.activeThrough
      while(!s.done){
        inspect(s,i,style)
        assert.equal(s.learning.activeThrough,through)
        assert.equal(s.final,undefined)
        s=i%3?await move('watch'):await move('play',{action:s.legal.call?'c':'x'})
      }
      inspect(s,i+1,style)
      assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
      if(s.final.auto)assert.equal(s.final.first,null)
      for(const r of s.final.reviews)review(r,i,through,style)
      assert.deepEqual(game.history(i+1).final.reviews,s.final.reviews)
      if(i+1===s.learning.interval){
        const deadline=performance.now()+10000
        while(s.learning.training&&performance.now()<deadline){
          await sleep(10)
          s=game.read()
        }
        inspect(s,i+1,style)
        assert.ok(!s.learning.training)
        assert.equal(s.learning.trained,1)
        assert.ok(Number.isFinite(s.learning.lastMs)&&s.learning.lastMs>0)
        assert.equal(s.learning.activeThrough,0)
        assert.equal(s.learning.accepted,0)
        console.log('PASS one asynchronous fit at hand',i+1,s.learning)
      }
      if(i+1===s.learning.interval+s.learning.prospective){
        const l=s.learning
        assert.equal(l.accepted+l.rejected,1)
        assert.equal(l.pendingThrough,0)
        assert.equal(l.activeThrough,l.accepted?l.interval:0)
        console.log('PASS prospective evaluation at hand',i+1,l)
      }
    }
    assert.throws(()=>game.notebook())
    s=await start(style)
    assert.deepEqual(s.learning,initial)
    assert.throws(()=>game.history(hands))
    s=await start('recalibrated')
    assert.ok(!('learning' in s))
    s=await move('watch')
    const f=s.final.reviews[0].fusion
    assert.ok(f.recalibrated&&!('offline' in f)&&!('valueScale' in f))
    s=await start('static')
    assert.ok(!('learning' in s)&&!('profiles' in s))
    console.log('PASS',style,'practice,',hands,'single updates, hand boundaries, value review and model isolation')
  }finally{game.close()}
}
