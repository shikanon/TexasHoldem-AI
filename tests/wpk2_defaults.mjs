import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {choose} from '../tools/wpk9_play/defaults.mjs'
import {selection} from '../tools/wpk9_play/graduation.mjs'
import {advance,tests,validateDesign} from '../tools/wpk9_fusion/select.mjs'
import {Practice} from '../tools/wpk9_play/match.mjs'

const plan=JSON.parse(readFileSync(new URL('../versions/wpk9-v2/config/practice.json',import.meta.url)))
const raw=readFileSync(new URL('../tools/wpk9_play/defaults.mjs',import.meta.url))
assert.equal(createHash('sha256').update(raw).digest('hex'),plan.source)
const options=['pass','reject','insufficient']
const keys=['main','room0','session','plain','heads']
const results=new Set()
for(let n=0;n<3**5;n++){
  const d=Object.fromEntries(keys.map((k,i)=>[k,options[Math.floor(n/3**i)%3]]))
  const got=choose(d)
  const base=d.main==='pass'&&d.room0==='pass'
  const heads=base&&d.session==='pass'
  const field=base&&d.heads==='pass'&&d.plain==='pass'
  const eligible=[field&&'field',heads&&'heads',base&&'static'].filter(Boolean)
  assert.deepEqual(got.accepted,eligible)
  assert.equal(got.style,field?'field':heads?'heads':'static')
  assert.deepEqual(got.verdicts,d)
  if(!base)assert(!got.accepted.length)
  results.add(got.style)
  assert.throws(()=>choose({...d,winner:'field'}))
  assert.throws(()=>choose({...d,heads:true}))
  delete d.session
  assert.throws(()=>choose(d))
}
assert.equal(results.size,3)
validateDesign()
for(const accepted of [[],['static'],['heads','static'],['field','static'],['field','heads','static']]){
  const previous={style:accepted[0]??'static',accepted,verdicts:null}
  for(let n=0;n<3**5;n++){
    const d=Object.fromEntries(Object.keys(tests).map((k,i)=>[k,{result:options[Math.floor(n/3**i)%3],clean:true}]))
    const expected=['normal','current','plain',...(accepted.includes('heads')?['heads']:[]),
      ...(accepted.includes('field')?['combined']:[])].every(k=>d[k].result==='pass')
    const next=advance(previous,d)
    assert.equal(next.style,expected?'fusion':previous.style)
    assert.equal(next.challenge.promote,expected)
    d.heads.clean=false
    assert.equal(advance(previous,d).style,previous.style)
  }
}
const current=selection()
const game=new Practice()
try{
  let state=await game.startDefault()
  assert.equal(state.style,current.style)
  assert.equal(state.depth,100)
  assert.equal(state.room,0)
  assert.deepEqual(state.selection,current)
  assert.equal(state.status,current.accepted.length?'validated_offline':'research')
  assert.equal(new Set(state.lineup).size,1)
  assert(({static:['plain'],heads:['heads'],field:['field','full'],fusion:['fusion'],
    guarded:['guarded'],population:['population']})[state.style].includes(state.lineup[0]))
  await assert.rejects(game.startDefault())
  for(const style of ['static','heads','field','mixed','round','fusion']){
    for(const depth of [25,100,250]){
      state=await game.accept({revision:state.revision,op:'start',room:0,depth,style})
      assert.equal(state.style,style)
      assert.equal(state.hand,1)
      assert.equal(state.status,depth===100&&current.accepted.includes(style)?'validated_offline':'research')
      assert.deepEqual(state.selection,current)
    }
  }
}finally{game.close()}
console.log('PASS 243 selections, 1215 challenges, initial lineup, 18 overrides, default',current.style)
