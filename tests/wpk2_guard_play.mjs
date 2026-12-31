import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'
const makePack=()=>({board:'AhKhQhJhTh',
  hands:['AcAd','2s2d','3c3s','4c4s','5s5d','6s6h','7s7d','8s8d','9s9c'],
  key:(seat,street,index)=>(seat<3||street?32000:2146000000)+290*seat+street*10+index})
const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  assert.equal(s.style,'static')
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(room=0)=>move('start',{style:'guard4',room,depth:100})
  await assert.rejects(start(1))
  s=await start()
  assert.equal(s.status,'research')
  assert.deepEqual(s.lineup,Array(9).fill('guard4'))
  assert.throws(()=>new Notebook(100,'guard4'))
  const fresh=s.profiles
  for(let n=0;n<3;n++){
    if(n)s=await move('next')
    assert.equal(s.observed,n)
    assert.equal(s.profiles[0],null)
    assert.ok(s.profiles.slice(1).every(p=>p.hands===n))
    while(!s.done){
      assert.doesNotMatch(JSON.stringify(s),/"guard4":\{|postQuality|modeAction|privateCards|probes|errors|original|samples/)
      s=n===1?await move('play',{action:s.legal.call?'c':'x'}):await move('watch')
    }
    assert.ok(!s.final.invalid&&!s.final.timing.fallbacks)
    assert.equal(s.observed,n+1)
    assert.equal(s.remembered,0)
    for(const r of s.final.reviews){
      const f=r.fusion,g=f.guard4
      assert.ok(g&&!g.error&&!g.attempted&&g.original===r.action)
      assert.equal(f.observed,n)
      assert.ok(!f.trust[0]&&!g.accepted&&!g.moved)
      assert.doesNotMatch(JSON.stringify(f),/seats|modeAction|counts|ranges|reason|roster|stack|seed|hole|board/)
    }
    assert.deepEqual(game.history(n+1).final.reviews,s.final.reviews)
  }
  s=await start()
  assert.deepEqual(s.profiles,fresh)
  assert.throws(()=>game.history(1))
  console.log('PASS V4 local table, fresh profile, review privacy, default and room isolation')
}finally{game.close()}
