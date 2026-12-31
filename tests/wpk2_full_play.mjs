// Run with --train to cross a full fit and the prospective boundary.
// Every practice instance is isolated from the user's training store.
import assert from 'node:assert/strict'
import {mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {Practice} from '../tools/wpk9_play/match.mjs'

const keys=['hands','interval','training','trained','accepted','rejected','activeThrough',
  'pendingThrough','lastMs','failures','rolledBack','late','prospective','opportunities',
  'trainingThrough','trainedThrough','trainedRows','validationHands','queuedThrough','modelType'].sort()
const fullDirectory=mkdtempSync(join(tmpdir(),'wpk-full-practice-'))
const open=()=>new Practice({fullDirectory})
let game,s,total=0,opportunities=0
const move=(op,args={})=>game.accept({op,revision:s.revision,...args})
const start=(style='fulltrain',room=0)=>move('start',{room,depth:100,style})
function inspect(local){
  assert.equal(s.style,'fulltrain')
  assert.equal(s.status,'research')
  assert.deepEqual(s.lineup,Array(9).fill('fulltrain'))
  assert.equal(s.observed,local)
  assert.equal(s.profiles[0],null)
  assert.ok(s.profiles.slice(1).every(p=>p.hands===local))
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  const l=s.learning
  assert.deepEqual(Object.keys(l).sort(),keys)
  assert.equal(l.hands,total)
  assert.equal(l.opportunities,opportunities)
  assert.equal(l.interval,100)
  assert.equal(l.prospective,50)
  assert.equal(l.failures,0)
  assert.equal(typeof l.modelType,'string')
  assert.ok(l.validationHands>=0&&l.validationHands<l.prospective)
  assert.ok(l.activeThrough<=total&&l.trainedThrough<=total)
  if(total<100){
    assert.ok(!l.training&&!l.trained&&!l.pendingThrough&&!l.activeThrough&&!l.queuedThrough)
    assert.equal(l.modelType,'online')
  }
  assert.ok(!JSON.stringify(s).includes(fullDirectory))
}
async function play(local){
  if(local)s=await move('next')
  const through=s.learning.activeThrough
  while(!s.done){
    inspect(local)
    s=total%3?await move('watch'):await move('play',{action:s.legal.call?'c':'x'})
  }
  total++
  assert.ok(!s.final.invalid&&!s.final.timing.fallbacks)
  if(s.final.auto)assert.equal(s.final.first,null)
  // Count first-action opportunities from the settled real line alone.
  opportunities+=new Set(s.events.filter(e=>e.street===0).map(e=>e.seat)).size
  inspect(local+1)
  for(const {fusion:f,historyHands} of s.final.reviews){
    assert.ok(f.bayes&&f.fulltrain&&!f.trained&&!f.offline)
    assert.equal(f.observed,local)
    assert.equal(historyHands,local)
    assert.equal(f.modelThrough,through)
    assert.deepEqual([f.riskScale,f.valueScale],[1,1])
    assert.doesNotMatch(JSON.stringify(f),/roster|member|user_id|directory|frames|beta|seed|counts/i)
  }
  assert.deepEqual(game.history(local+1).final.reviews,s.final.reviews)
}
async function reopen(){
  game?.close()
  game=open()
  s=await game.startDefault()
  assert.equal(s.style,s.selection.style)
  assert.ok(!s.learning)
  s=await start()
  inspect(0)
  assert.throws(()=>game.history(1))
}
try{
  game=open()
  s=await game.startDefault()
  for(let i=1;i<6;i++)await assert.rejects(start('fulltrain',i))
  await assert.rejects(move('start',{room:0,depth:100,style:'fulltrain',fullDirectory}))
  await assert.rejects(move('start',{room:0,depth:100,style:'round',substitute:'fulltrain'}))
  s=await start('trained')
  assert.ok(!('opportunities' in s.learning))
  s=await move('watch')
  assert.deepEqual(readdirSync(fullDirectory),[])
  s=await start()
  inspect(0)
  await play(0)
  await play(1)
  assert.throws(()=>game.notebook())
  s=await start()
  inspect(0)
  await play(0)
  s=await start('static')
  assert.ok(!s.learning&&!s.profiles)
  assert.ok(readdirSync(fullDirectory).length)
  await reopen()
  const train=process.argv.includes('--train')
  for(let i=0;i<(train?148:3);i++){
    await play(i)
    if(total===100){
      const deadline=performance.now()+30000
      while(s.learning.training&&performance.now()<deadline){
        await sleep(20)
        s=game.read()
      }
      inspect(i+1)
      assert.equal(s.learning.trained,1)
      assert.equal(s.learning.trainedThrough,100)
      assert.equal(s.learning.trainedRows,opportunities)
      assert.equal(s.learning.activeThrough,0)
      assert.equal(s.learning.validationHands,0)
      assert.ok(Number.isFinite(s.learning.lastMs)&&s.learning.lastMs>0)
      console.log('PASS full asynchronous fit',s.learning.lastMs,'ms')
    }
    if(total===150){
      const l=s.learning
      assert.equal(l.accepted+l.rejected,1)
      assert.equal(l.pendingThrough,0)
      assert.equal(l.activeThrough,l.accepted?100:0)
    }
  }
  const active=s.learning.activeThrough
  await reopen()
  assert.equal(s.learning.activeThrough,active)
  await play(0)
  console.log('PASS full practice',total,'hands,',opportunities,'opportunities, local profiles and persisted training')
}finally{
  game?.close()
  rmSync(fullDirectory,{recursive:true,force:true})
}
