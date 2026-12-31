import assert from 'node:assert/strict'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'
import {selectiveLineup} from '../tools/wpk9_selective/practice.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {rules,snapshot} from '../tools/wpk9_v2/engine.mjs'

const style='selective7'
const makePack=()=>({board:'AhKhQhJhTh',
  hands:['AcAd','2s2d','3c3s','4c4s','5s5d','6s6h','7s7d','8s8d','9s9c'],
  key:(seat,street,index)=>(seat<3||street?32000:2146000000)+290*seat+street*10+index})
const hidden=/seats|roster|modeAction|postQuality|held|target|counts|ranges|reason|stack|seed|hole|board|session_id|user_id|privateCards/i
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const game=new Practice({makePack})
try{
  let s=await game.startDefault()
  const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
  const start=(style,room=0)=>move('start',{style,room,depth:100})
  assert.equal(s.style,'static')
  for(let room=1;room<6;room++)await assert.rejects(start(style,room))
  for(const variant of ['roles','screen'])await assert.rejects(start(variant))
  await assert.rejects(move('start',{style:'round',substitute:style,room:0,depth:100}))
  s=await start(style)
  assert.equal(s.status,'research')
  assert.deepEqual(s.lineup,Array(9).fill(style))
  assert.throws(()=>new Notebook(100,style))
  const fresh=s.profiles,seen=[]
  for(let n=0;n<3;n++){
    const prior=s.profiles
    if(n)s=await move('next')
    while(!s.done){
      assert.equal(s.observed,n)
      assert.deepEqual(s.profiles,prior)
      assert.doesNotMatch(JSON.stringify(s.profiles),hidden)
      const text=JSON.stringify(s)
      assert.doesNotMatch(text,/"(selective7|focus6|response5|guard4)":|strength|target|prob|signal|samples|privateCards|original|reviews/)
      for(const h of makePack().hands.slice(1))assert.ok(!text.includes(h))
      s=n===1?await move('play',{action:s.legal.call?'c':'x'}):await move('watch')
    }
    assert.ok(!s.final.invalid&&!s.final.timing.fallbacks&&!s.final.timing.limited)
    if(s.final.auto)assert.equal(s.final.first,null)
    assert.equal(s.observed,n+1)
    assert.equal(s.profiles[0],null)
    assert.ok(s.profiles.slice(1).every(p=>p.hands===n+1&&p.speeds))
    assert.ok(!s.remembered&&!s.carried&&!s.learning)
    for(const r of s.final.reviews){
      const f=r.fusion,g=f[style]
      assert.equal(f.observed,n)
      assert.ok(!f.trust[0]&&!f.guard4&&!f.focus6&&!f.response5)
      assert.doesNotMatch(JSON.stringify(f),hidden)
      assert.ok(g&&!g.error&&!g.attempted&&!g.accepted&&!g.moved&&g.original===r.action)
      assert.ok(unit(g.signal)&&unit(g.quality)&&g.mix===0&&g.samples===0)
      assert.equal(g.priced,false)
      if(r.street)assert.ok(!('strength' in g))
      assert.ok(!('gain' in g)&&!('margin' in g))
      seen.push(r.street)
    }
    assert.deepEqual(game.history(n+1).final.reviews,s.final.reviews)
  }
  assert.ok(seen.includes(0)&&seen.some(x=>x>0))
  assert.throws(()=>game.notebook())
  s=await start(style)
  assert.deepEqual(s.profiles,fresh)
  assert.throws(()=>game.history(1))
  s=await start('static')
  assert.ok(!s.profiles&&!s.learning&&!s.observed)
}finally{game.close()}

// Replaying only settled synthetic lines makes a sharp change observable
// without requiring a long practice match. Querying never learns a hand.
const table=selectiveLineup(),reader=new Worker({binary:'build/wpk2_public'})
try{
  const stack=Array(9).fill(600)
  const open=[[2,'r18'],...[3,4,5,6,7].map(i=>[i,'f'])]
  const quiet=[...open,[8,'c'],[0,'f'],[1,'c'],[1,'x'],[2,'x'],[8,'x'],[1,'r24'],[2,'f'],[8,'f']]
  const fast=[...open,[8,'r60'],[0,'f'],[1,'c'],[2,'c'],[1,'x'],[2,'x'],[8,'r90'],[1,'f'],[2,'f']]
  const lines=[]
  for(const actions of [quiet,fast])lines.push(await reader.request({op:'complete',button:8,stack,actions}))
  for(let sequence=1;sequence<=94;sequence++)table.complete({...lines[+(sequence>88)],sequence})
  assert.throws(()=>table.complete({...lines[1],sequence:94}))
  assert.throws(()=>table.profiles(1))
  const q=snapshot({...rules[0],seat:2,button:8,stack,seed:3388444,actions:[],board:'',hole:'5h5c'})
  const r=await table.players[2].analyze(q),g=r.fusion.selective7
  assert.ok(g.attempted&&g.accepted&&!g.priced&&!g.error&&g.mix>0&&g.mix<=.65)
  assert.ok(g.samples===0&&unit(g.strength)&&g.mix<=g.strength&&g.moved===(r.action!==g.original))
  const {weight,reference,response}=r.fusion
  for(const [i,p] of r.prob.entries())
    assert.ok(unit(p)&&Math.abs(p-(1-weight)*reference[i]-weight*response[i])<1e-6)
  assert.ok(table.players.every(p=>p.stats().hands===94))
  assert.equal(table.profiles(0)[8].hands,94)
  console.log('PASS V7 practice, preflop activation, room restrictions, sealed reviews and isolated history')
}finally{table.close();reader.close()}
