import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'
import {practiceLineup} from '../tools/wpk9_focus/practice.mjs'

const makePack=()=>({board:'AhKhQhJhTh',
  hands:['AcAd','2s2d','3c3s','4c4s','5s5d','6s6h','7s7d','8s8d','9s9c'],
  key:(seat,street,index)=>(seat<3||street?32000:2146000000)+290*seat+street*10+index})
const hidden=/seats|roster|modeAction|postQuality|held|target|counts|ranges|reason|stack|seed|hole|board|session_id|user_id/i
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
function inspect(s,style,n){
  assert.equal(s.style,style)
  assert.equal(s.status,'research')
  assert.deepEqual(s.lineup,Array(9).fill(style))
  assert.equal(s.observed,n)
  assert.equal(s.profiles[0],null)
  assert.ok(s.profiles.slice(1).every(p=>p.hands===n&&unit(p.trust)&&unit(p.change)))
  assert.doesNotMatch(JSON.stringify(s.profiles),hidden)
  assert.ok(!s.learning&&!s.remembered&&!s.carried)
  if(s.done)return
  assert.equal(s.final,undefined)
  const text=JSON.stringify(s)
  assert.doesNotMatch(text,/"(response5|focus6|guard4)":|postQuality|modeAction|target|prob|signal|samples|privateCards|original|reviews/)
  for(const h of makePack().hands.slice(1))assert.ok(!text.includes(h))
}
function review(r,style,n){
  const f=r.fusion,g=f[style]
  assert.equal(f.observed,n)
  assert.ok(f.trust.every(unit)&&!f.trust[0]&&!f.guard4)
  assert.doesNotMatch(JSON.stringify(f),hidden)
  assert.ok(g&&!g.error&&!g.attempted&&!g.accepted&&!g.moved&&g.original===r.action)
  assert.ok(unit(g.signal)&&unit(g.quality)&&g.mix===0&&g.samples===0)
  assert.equal(g.priced,style==='focus6'?false:undefined)
  assert.ok(!('gain' in g)&&!('margin' in g))
  for(const [i,p] of r.prob.entries())
    assert.ok(unit(p)&&Math.abs(p-(1-f.weight)*f.reference[i]-f.weight*f.response[i])<1e-6)
}

assert.throws(()=>practiceLineup('guard4'))
const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  assert.equal(s.style,'static')
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{style,room,depth:100})
  for(const style of ['response5','focus6']){
    for(let room=1;room<6;room++)await assert.rejects(start(style,room))
    await assert.rejects(move('start',{style:'round',substitute:style,room:0,depth:100}))
    s=await start(style)
    inspect(s,style,0)
    assert.throws(()=>new Notebook(100,style))
    const fresh=s.profiles,seen=[]
    for(let n=0;n<3;n++){
      const prior=s.profiles
      if(n)s=await move('next')
      while(!s.done){
        inspect(s,style,n)
        assert.deepEqual(s.profiles,prior)
        s=n===1?await move('play',{action:s.legal.call?'c':'x'}):await move('watch')
      }
      inspect(s,style,n+1)
      assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
      if(s.final.auto)assert.equal(s.final.first,null)
      for(const r of s.final.reviews){review(r,style,n);seen.push(r.street)}
      assert.deepEqual(game.history(n+1).final.reviews,s.final.reviews)
    }
    assert.ok(seen.includes(0)&&seen.some(x=>x>0))
    assert.throws(()=>game.notebook())
    s=await start(style)
    assert.deepEqual(s.profiles,fresh)
    assert.throws(()=>game.history(1))
  }
  s=await start('static')
  assert.ok(!s.profiles&&!s.learning&&!s.observed)
  console.log('PASS optional V5/V6 practice, isolated observers, review privacy and switch reset')
}finally{game.close()}
