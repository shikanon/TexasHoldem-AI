import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {serve} from '../tools/wpk9_play/server.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'
import {currentMode} from '../tools/wpk9_fusion/runtime.mjs'

const shape=o=>JSON.stringify(o)
function fix(x){
  const {digest,...data}=x
  return {...data,digest:createHash('sha256').update(shape(data)).digest('hex')}
}
const book=new Notebook(100)
const game=new Practice()
const path={button:6,stack:Array(9).fill(600),actions:[0,1,2,3,4,5,6,7].map(i=>[i,'f'])}
let saved
try{
  const start=await game.startDefault()
  assert.throws(()=>game.notebook())
  let s=await game.accept({op:'start',revision:start.revision,style:'fusion',room:0,depth:100})
  assert.equal(s.remembered,0)
  let manual=0
  const keep=[]
  for(let j=0;j<26;j++){
    if(j)s=await game.accept({revision:s.revision,op:'next'})
    if(!s.done&&j%5===0)s=await game.accept({revision:s.revision,op:'watch'})
    while(!s.done){
      assert.equal(s.remembered,manual)
      s=await game.accept({revision:s.revision,op:'play',action:s.legal.call?'c':'x'})
    }
    assert(!s.final.invalid)
    if(!s.final.auto&&s.final.reviews.length){
      manual++
      keep.push([s.button,s.initial,s.events.map(t=>[t.seat,t.action])])
    }
    assert.equal(s.remembered,manual)
    assert.equal(s.observed,j+1)
  }
  saved=game.notebook()
  assert.deepEqual(saved.rows,keep)
  assert.equal(saved.policy,currentMode())
  assert(!/hole|board|won|seed|shoe|\bnet\b|showdown|gain|private|user|trust|solution|paid|name|timeout/i.test(shape(saved)))
  const first=saved.rows[0][0]
  saved.rows[0][0]=99
  assert.equal(game.notebook().rows[0][0],first)
  saved=game.notebook()
  const play=(notebook,revision=s.revision)=>game.resume({op:'resume',revision,notebook})
  const bad=[
    {...saved,model:'old'}, {...saved,policy:'other'}, {...saved,digest:'old'},
    {...saved,rows:[]},fix({...saved,private:'data'}),fix({...saved,room:2}),
    fix({...saved,rows:[...keep,[0,path.stack,[[0,'f']]]]}),
    fix({...saved,rows:[...keep,[6,path.stack,[[0,'x']]]]}),
    fix({...saved,rows:[...keep,[6,path.stack,[[0,'f']]]]}),
    fix({...saved,rows:[...keep,[6,path.stack,path.actions,'AsAd']]}),
    fix({...saved,rows:[[6,path.stack,path.actions.map(x=>[x[0],'r-34'])]]})
  ]
  await assert.rejects(play(saved,s.revision-1))
  for(const invalid of bad){
    await assert.rejects(play(invalid))
    assert.deepEqual(game.read(),s)
    assert.deepEqual(game.notebook(),saved)
  }
  const pending=play(saved)
  await assert.rejects(play(saved))
  s=await pending
  assert.equal(s.status,'research')
  assert.equal(s.carried,manual)
  assert.equal(s.remembered,manual)
  assert.equal(s.observed,manual)
  assert.equal(s.summary.played,0)
  assert.equal(s.hand,1)
  assert(s.initial.every(x=>x===600))
  assert.equal(s.last.length,0)
  assert.throws(()=>game.history(1))
  const firstBack=await game.accept({op:'watch',revision:s.revision})
  assert(!firstBack.final.invalid&&!firstBack.final.first)
  for(const r of firstBack.final.reviews){
    assert.equal(r.historyHands,manual)
    assert.equal(r.fusion.observed,manual)
    assert.equal(r.fusion.trust[0],0)
    assert.equal(r.fusion.seats[0].age,0)
    assert.equal(r.fusion.trust.length,9)
    assert(r.fusion.trust.some(x=>x>0))
  }
  assert.deepEqual(game.notebook(),saved)
  s=await game.accept({revision:firstBack.revision,op:'start',style:'static',depth:25,room:0})
  assert.equal(s.observed,0)
  assert.equal(s.remembered,0)
  assert.equal(s.carried,0)
  assert.throws(()=>game.notebook())
  for(let j=0;j<1028;j++)book.append(path)
  assert.equal(book.length,1024)
  const many=book.dump(),t=performance.now()
  s=await play(many)
  const restoring=performance.now()-t
  const end=await game.accept({op:'watch',revision:s.revision})
  assert.equal(end.final.reviews[0].fusion.observed,1024)
  assert(!end.final.invalid)
  assert.equal(end.remembered,1024)
  assert(end.final.timing.longest<3000)
  const late=await game.accept({op:'start',style:'balance',revision:end.revision,depth:100,room:0})
  assert.deepEqual(late.lineup,Array(9).fill('balance'))
  const played=await game.accept({op:'play',action:'f',revision:late.revision})
  assert(played.done&&!played.final.invalid&&played.remembered===1)
  const backed=game.notebook()
  assert.equal(backed.policy,'balance1-'+currentMode())
  await assert.rejects(play({...backed,policy:currentMode()},played.revision))
  const back=await play(backed,played.revision)
  assert.equal(back.style,'balance')
  assert.equal(back.carried,1)
  assert.equal(back.status,'research')
  assert.deepEqual(game.notebook(),backed)
  console.log('PASS balance practice play, history isolation and reload')
  console.log('PASS practice carry-over',manual,'manual hands, 12 invalid imports, 1024 hands reloaded in',
    restoring.toFixed(0),'ms, longest decision',end.final.timing.longest.toFixed(1),'ms')
}finally{game.close()}

const {url,close}=await serve()
try{
  const headers={'X-WPK9-Practice':'1','Content-Type':'application/json',Origin:new URL(url).origin}
  const get=path=>fetch(url+path,{headers})
  const start=await get('state').then(r=>r.json())
  const body=shape({op:'resume',revision:start.revision,notebook:saved})
  const post=(data,h=headers)=>fetch(url+'resume',{method:'POST',headers:h,body:data})
  assert.equal((await get('notebook')).status,409)
  assert.equal((await fetch(url+'notebook')).status,403)
  assert.equal((await post(body,{...headers,Origin:'http://localhost'})).status,403)
  assert.equal((await post(shape({op:'resume',revision:start.revision,notebook:'x'.repeat(2097152)}))).status,409)
  assert.equal((await post(body)).status,200)
  assert.deepEqual(await get('notebook').then(r=>r.json()),saved)
  assert.equal((await post(body)).status,409)
  console.log('PASS missing data, same origin, size bound, replay isolation and stale revision')
}finally{close()}
