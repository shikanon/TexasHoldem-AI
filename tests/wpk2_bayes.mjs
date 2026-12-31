// Use deterministic, legally settled hands for identity and long-run tests.
// Repetition here exercises the boundaries, not playing strength.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {Book,bindings,ceiling} from '../tools/wpk9_bayes/model.mjs'
import {bayesLineup} from '../tools/wpk9_bayes/controller.mjs'

const near=(a,b,t=1e-9)=>assert.ok(Math.abs(a-b)<t,`${a} versus ${b}`)
const ids=Array.from({length:9},(_,i)=>'synthetic-'+i)
const empty=Array(9).fill(null)
const swapped=ids.with(2,ids[4]).with(4,ids[2])
const duplicate=ids.with(4,ids[2])
const fold=(...list)=>list.map(i=>[i,'f'])
const worker=new Worker({binary:fileURLToPath(new URL('../build/wpk2_public',import.meta.url))})
const hand=actions=>worker.request({op:'complete',button:8,stack:Array(9).fill(600),actions})
let raise,pass,three,post
try{
  raise=await hand([[2,'r18'],...fold(3,4,5,6,7,8,0,1)])
  pass=await hand(fold(2,3,4,5,6,7,8,0))
  three=await hand([[2,'r18'],[3,'r54'],...fold(4,5,6,7,8,0,1,2)])
  post=await hand([...fold(2,3,4,5,6,7),[8,'r12'],[0,'c'],[1,'c'],
    [0,'x'],[1,'x'],[8,'r63'],[0,'c'],[1,'c'],
    [0,'x'],[1,'x'],[8,'x'],[0,'x'],[1,'x'],[8,'r253'],[0,'f'],[1,'c']])
}finally{worker.close()}
const view={seat:0,button:8,board:''}
const begin=(book,roster=ids)=>book.begin({hand:book.completed+1,roster})
const report=(table,seat)=>JSON.parse(JSON.stringify(table.profile(seat)))
const unknown=(table,seat)=>{
  const p=table.profile(seat)
  assert.equal(p.hands,0)
  assert.equal(p.trust,0)
  for(const m of Object.values(p.metrics)){
    near(m.mean,m.prior)
    assert.equal(m.n,0)
    assert.equal(m.weight,0)
  }
  assert.equal(table.project(view).trust[seat],0)
  assert.ok(!table.project(view).counts[seat].some(Boolean))
}
assert.deepEqual(bindings(1),empty)
assert.deepEqual(bindings(1,duplicate),ids.with(2,null).with(4,null))
for(const bad of [[],ids.with(2,''),ids.with(1,' s'),ids.with(3,12),ids.with(7,'a'.repeat(129))])
  assert.throws(()=>bindings(1,bad))
const book=new Book(),source=ids.slice()
const first=begin(book,source)
source[2]='other'
unknown(first,2)
near(first.profile(2).metrics.vpip.low,.097508057)
near(first.profile(2).metrics.vpip.high,.466205939)
assert.throws(()=>{first.profile(2).types.NIT=1})
assert.throws(()=>begin(book))
assert.throws(()=>first.commit({...raise,sequence:2}))
assert.throws(()=>first.commit({...raise,roster:source}))
assert.throws(()=>first.commit({...raise,actions:null}))
assert.equal(book.completed,0)
first.commit({...raise,sequence:1,roster:ids})
assert.throws(()=>first.commit(raise))
const second=begin(book,swapped)
assert.throws(()=>first.profile(2))
const moved=second.profile(4),other=second.profile(2)
assert.equal(moved.hands,1)
near(moved.metrics.vpip.mean,(20*moved.metrics.vpip.prior+1)/21)
near(other.metrics.vpip.mean,20*other.metrics.vpip.prior/21)
assert.ok(moved.types.Maniac>other.types.Maniac)
assert.equal(moved.trust,0)
second.commit(raise)
const third=begin(book,duplicate)
unknown(third,4)
unknown(third,2)
third.commit(raise)
const fourth=begin(book,ids.with(4,'replacement'))
unknown(fourth,4)
assert.equal(fourth.profile(2).hands,2)
near(fourth.profile(2).metrics.vpip.n,(1+.998)*.998)
fourth.commit(pass)
const fifth=begin(book,empty)
unknown(fifth,2)
fifth.commit(raise)
const sixth=begin(book)
assert.equal(sixth.profile(2).hands,3)
assert.equal(sixth.profile(4).hands,2)
assert.equal(sixth.profile(1).hands,4)
assert.doesNotMatch(JSON.stringify(sixth.project(view)),/synthetic|user_id|roster/)
sixth.commit(post)
const seventh=begin(book)
assert.equal(seventh.profile(8).metrics.af.n,1) // two bets, at most one hand
assert.equal(seventh.profile(1).metrics.af.n,1) // two calls
assert.ok(seventh.profile(8).metrics.af.mean>seventh.profile(1).metrics.af.mean)
assert.equal(seventh.profile(8).metrics.af.weight,0)

const bare=new Book(),extra=new Book()
begin(bare).commit(post)
begin(extra).commit({...post,hole:'fake',result:1,fee:99,board:'secret',
  actions:post.actions.map(e=>({...e,private:'not public'}))})
const a=begin(bare),b=begin(extra)
for(let i=0;i<9;i++)assert.deepEqual(report(a,i),report(b,i))

assert.deepEqual([0,30,100,200,500,2000,4000].map(ceiling),[0,0,.15,.35,.65,.85,.85])
const stable=new Book()
let peak=0
for(let n=0;n<=2100;n++){
  const table=begin(stable)
  const p=table.profile(2)
  assert.equal(p.age,n)
  assert.ok(p.trust>=0&&p.trust<=ceiling(n))
  near(Object.values(p.types).reduce((x,y)=>x+y,0),1)
  if(n<=30)assert.equal(p.trust,0)
  if([50,99,199,499,1000,2100].includes(n)){
    assert.ok(p.trust>peak)
    peak=p.trust
    const {counts,trust}=table.project(view)
    assert.ok(trust[2]>0&&trust[2]<=p.trust)
    assert.equal(trust[0],0)
    assert.ok(!counts[0].some(Boolean))
    assert.ok(counts[2][0]>0&&counts[2][0]<=41)
    assert.equal(counts[2][22],0)
    assert.equal(table.project({...view,seat:2,button:5,board:'AcKs3h'}).trust[2],0)
  }
  if(n===2100)near(p.metrics.vpip.n,(1-.998**n)/.002)
  table.commit(n===2100?three:raise)
}
const rare=begin(stable)
assert.equal(rare.profile(2).metrics.fold3bet.n,1)
assert.equal(rare.profile(2).metrics.fold3bet.weight,0)
assert.ok(rare.profile(2).trust>.75)
rare.commit(pass)
let alarm=false,reset=false
for(let i=0;i<24;i++){
  const t=begin(stable),p=t.profile(2)
  if(p.warning){alarm=true;assert.equal(t.project(view).trust[2],0)}
  if(p.resets){
    assert.ok(alarm)
    assert.equal(p.age,0)
    assert.equal(p.trust,0)
    assert.ok(p.hands>2100&&p.metrics.vpip.n<=24)
    reset=true
  }
  t.commit(pass)
  if(reset)break
}
assert.ok(reset)
for(let i=0;i<30;i++){
  const t=begin(stable)
  assert.equal(t.profile(2).trust,0)
  t.commit(pass)
}
for(let i=0;i<100;i++)begin(stable,empty).commit(raise)
const returned=begin(stable)
assert.ok(returned.profile(2).hands>2100)
assert.equal(returned.profile(2).age,0)
assert.equal(returned.profile(2).trust,0)

// Same aliases alternate positions. One player opens on the button and
// folds in the cutoff. Another calls on the flop but folds only in the SB
// on the river. Keep the observation stream legal for both seat maps.
const contextual=new Book(),alternate=ids.with(8,ids[7]).with(7,ids[8]).with(0,ids[1]).with(1,ids[0])
for(let n=0;n<=2000;n++){
  const t=begin(contextual,n%2?alternate:ids)
  if([498,500,1998,2000].includes(n)){
    const rate=(seat,button,board,feature)=>{
      const xy=t.project({seat:2,button,board}).counts[seat],i=feature*2
      assert.ok(xy[i]>0)
      return xy[i+1]/xy[i]
    }
    const river='AcKh5s3c4d'
    const openGap=rate(8,8,'',0)-rate(8,0,'',0)
    const streetGap=rate(0,8,river,7)-rate(0,8,'AcKh5s',7)
    const blindGap=rate(0,8,river,7)-rate(0,7,river,7)
    if(n<500){near(openGap,0);near(streetGap,0)}
    else assert.ok(openGap>.7&&streetGap>.1)
    if(n<2000)near(blindGap,0)
    else assert.ok(blindGap>.7)
  }
  t.commit(post)
}

// Native controller: a missing next roster never falls back to the physical
// seat ledger, even when a previous occupant left a very strong signal.
const game=bayesLineup({roster:ids})
try{
  for(let i=1;i<=80;i++)game.complete({...raise,sequence:i},i===80?swapped:ids)
  assert.ok(game.profiles(0)[4].metrics.vpip.mean>.7)
  assert.equal(game.profiles(0)[0],null)
  const q=JSON.parse(readFileSync(new URL('../versions/wpk9-v2/examples/session.jsonl',import.meta.url),'utf8').trim().split('\n').at(-1))
  delete q.hand
  const agent=game.players[q.seat]
  const warm=await agent.analyze(q)
  assert.ok(warm.fusion.trust[4]>0)
  assert.equal(warm.fusion.trust[q.seat],0)
  assert.throws(()=>game.complete({...raise,sequence:81,roster:ids},ids))
  assert.throws(()=>game.complete({...raise,sequence:81},[]))
  game.complete({...raise,sequence:81,roster:swapped})
  assert.ok(game.profiles(0).slice(1).every(p=>!p.hands))
  const cold=await agent.analyze(q)
  assert.ok(!cold.fusion.trust.some(Boolean))
  assert.equal(cold.fusion.weight,0)
  assert.deepEqual(cold.prob,cold.fusion.reference)
  game.complete({...pass,sequence:82},ids)
  assert.equal(game.profiles(0)[4].hands,81)
  assert.throws(()=>game.complete({...pass,sequence:82},ids))
}finally{game.close()}
assert.throws(()=>game.profiles(2))
console.log('PASS identity changes, credible intervals, rare actions, 2100+ hands, resets and native fallback')
