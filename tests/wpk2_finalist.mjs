import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {keys,winner,choose,grade,file,design,nominee,config} from '../tools/wpk9_finalist/design.mjs'
import {read} from '../tools/wpk9/config.mjs'

const items=['river1','river2','memory1','memory2']
for(let i=0;i<2**4;i++){
  const grades=Object.fromEntries(items.map((k,j)=>[k,{quality:j,clean:!!(i>>j&1)}]))
  const expected=(items.filter(k=>grades[k].clean).at(-1)??'memory2')
  assert.equal(winner(grades).id,expected)
  assert.equal(winner(grades).clean,!!i)
}
const entry=winner(Object.fromEntries(items.map(k=>[k,{quality:2,clean:true}])))
assert.equal(entry.id,'river1')
assert.equal(entry.style,'guarded')
for(let n=0;n<3**4;n++){
  const d=Object.fromEntries(keys.map((k,j)=>[k,{result:['pass','reject','insufficient'][Math.floor(n/3**j)%3],
    valid:true,positive:true}]))
  assert.equal(choose(entry,d).promote,n===0)
  assert.equal(choose({...entry,clean:false},d).promote,false)
  for(const k of keys)for(const field of ['valid','positive']){
    const r=structuredClone(d);r[k][field]=false
    assert.equal(choose(entry,r).promote,false)
  }
}
assert.throws(()=>choose(entry,{}))
assert.throws(()=>winner({}))
const clean=()=>({decision:{result:'pass'},panels:Array.from({length:3},()=>({arms:{champion:{
  search:{fallbacks:0,timeouts:0,limited:0},profiles:{observation:{signals:{disabled:0,balance:{failed:0}}}},
  latencyMs:{max:143},complete:true,absolute:{lower:1}}}}))})
assert.deepEqual(grade(clean()),{result:'pass',valid:true,positive:true})
for(const set of [x=>x.search.limited++,x=>x.search.timeouts++,x=>x.search.fallbacks++,
  x=>x.profiles.observation.signals.balance.failed++,x=>x.profiles.observation.signals.disabled++,
  x=>x.complete=false,x=>x.latencyMs.max=3000]){
  const r=clean();set(r.panels[1].arms.champion);assert.equal(grade(r).valid,false)
}
for(const val of [0,-1,null]){
  const r=clean();r.panels[2].arms.champion.absolute.lower=val
  assert.equal(grade(r).positive,false)
}
if(existsSync(file('design')))assert.deepEqual(design(),read(file('design')))
for(const id of items)for(const k of keys){
  const c=config(k,id)
  assert(c.phase==='holdout'&&c.baseline===k&&c.blocks===320&&c.jobs===1&&c.hands===100&&c.bootstrap===100000)
  assert.equal(c.lineups.join(),'B,Fresh,Challenge')
}
if(existsSync(file('protocol')))assert.deepEqual(nominee(),read(file('protocol')).choice)
console.log('PASS finalist scoring, 81 sets of outcomes, reject all timing and protection failures')

import {finish,selection} from '../tools/wpk9_play/graduation.mjs'
const fields=(fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
const stamp='a'.repeat(64)
const proof={format:'wpk9-finalist-release-1',records:fields(()=>({records:stamp,sha256:stamp,adjusted:stamp}))}
for(const id of items){
  const style=id.startsWith('river')?'guarded':'population'
  const payload={format:'wpk9-finalist-match-1',family:72,
    choice:{id,style,clean:true},matches:fields(k=>config(k,id))}
  const base={accepted:['fusion'],style:'fusion'}
  const success=choose(payload.choice,fields(()=>({result:'pass',valid:true,positive:true})))
  assert.deepEqual(finish(base,payload,{...proof,choice:success}).accepted,[style,'fusion'])
  for(const key of keys)for(const value of [{result:'reject'},{result:'insufficient'},{positive:false},{valid:false}]){
    const result=structuredClone(success)
    Object.assign(result.results[key],value)
    assert.throws(()=>finish(base,payload,{...proof,choice:result}))
    result.promote=false
    assert.equal(finish(base,payload,{...proof,choice:result}).style,'fusion')
    assert.equal(finish({accepted:[],style:'static'},payload,{...proof,choice:result}).style,'static')
  }
}
if(existsSync(file('release')))assert.deepEqual(selection().third,read(file('release')).choice)
console.log('PASS graduation decisions and fallback for all four finalist identities')
