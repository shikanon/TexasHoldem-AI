// A fixed deal and per-actor draws exercise a postflop multiway decision
// after observing the first hand. These fixtures are never training data.
import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

const makePack=()=>({board:'AhKhQhJhTh',
  hands:['AcAd','2s2d','3c3s','4c4s','5s5d','6s6h','7s7d','8s8d','9s9c'],
  key:(seat,street,index)=>(seat<3||street?32000:2146000000)+290*seat+street*10+index})
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const hidden=/roster|user_id|member|session_id|hole|board|seed|stack|counts|forecast|probes|ranges/i
function inspect(s,style,n){
  assert.equal(s.style,style)
  assert.deepEqual(s.lineup,Array(9).fill(style))
  assert.equal(s.status,'research')
  assert.equal(s.observed,n)
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.ok(!('learning' in s))
  assert.equal(s.profiles.length,9)
  assert.equal(s.profiles[0],null)
  assert.doesNotMatch(JSON.stringify(s.profiles),hidden)
  assert.ok(s.profiles.slice(1).every(p=>p.hands===n&&p.speeds&&unit(p.change)&&unit(p.trust)))
  if(!s.done){
    assert.equal(s.final,undefined)
    assert.doesNotMatch(JSON.stringify(s),/contextVersion|prob|replies|worlds|reraises|penalty|forecast|reviews/)
    for(const h of makePack().hands.slice(1))assert.ok(!JSON.stringify(s).includes(h))
  }
}
function review({historyHands,prob,fusion:f,street,route},version,prior){
  assert.equal(historyHands,prior)
  assert.equal(f.observed,prior)
  assert.equal(f.bayes,true)
  assert.equal(f.contextVersion,version)
  assert.doesNotMatch(JSON.stringify(f),hidden)
  assert.ok(unit(f.correction)&&unit(f.weight)&&unit(f.confidence)&&f.trust.every(unit)&&!f.trust[0])
  assert.ok([f.context,f.worlds,f.replies,f.reraises].every(n=>Number.isSafeInteger(n)&&n>=0))
  assert.ok(f.personal>=0&&f.personal<=f.context&&f.reraises<=f.replies&&Number.isFinite(f.penalty)&&f.penalty>=0)
  if(!prior)assert.equal(f.context,0)
  if(version===1)assert.equal(f.personal,0)
  if(version!==3||!street||route!=='multi')assert.deepEqual([f.worlds,f.replies,f.reraises,f.penalty],[0,0,0,0])
  for(const [i,p] of prob.entries())
    assert.ok(unit(p)&&Math.abs(p-((1-f.weight)*f.reference[i]+f.weight*f.response[i]))<1e-6)
}

const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  assert.equal(s.style,s.selection.style)
  assert.ok(!s.style.startsWith('context'))
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{style,room,depth:100})
  await assert.rejects(start('context4'))
  s=await start('fusion')
  s=await move('play',{action:'f'})
  const notebook=game.notebook()
  for(const version of [1,2,3]){
    const style='context'+version
    for(let room=1;room<6;room++)await assert.rejects(start(style,room))
    await assert.rejects(move('start',{style:'round',substitute:style,room:0,depth:100}))
    s=await start(style)
    inspect(s,style,0)
    assert.throws(()=>new Notebook(100,style))
    await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook}))
    assert.deepEqual(game.read(),s)
    const empty=s.profiles
    const seen=[]
    for(let i=0;i<3;i++){
      const before=s.profiles
      if(i)s=await move('next')
      while(!s.done){
        inspect(s,style,i)
        assert.deepEqual(s.profiles,before)
        s=i===1?await move('play',{action:s.legal.call?'c':'x'}):await move('watch')
      }
      inspect(s,style,i+1)
      assert.ok(!s.final.invalid&&!s.final.timing.limited&&!s.final.timing.fallbacks)
      if(s.final.auto)assert.equal(s.final.first,null)
      for(const r of s.final.reviews){
        review(r,version,i)
        seen.push(r.fusion)
      }
      assert.deepEqual(game.history(i+1).final.reviews,s.final.reviews)
    }
    assert.ok(seen.some(f=>f.context>0))
    if(version>1)assert.ok(seen.some(f=>f.personal>0))
    if(version===3)assert.ok(seen.some(f=>f.worlds>0&&f.replies>0&&f.penalty>0))
    assert.throws(()=>game.notebook())
    s=await start(style)
    assert.deepEqual(s.profiles,empty)
    assert.throws(()=>game.history(1))
  }
  s=await start('static')
  assert.ok(!s.profiles&&!s.learning)
  console.log('PASS optional V1/V2/V3 tables, settled review privacy, dynamic shifts, multiway search, fresh restarts')
}finally{game.close()}
