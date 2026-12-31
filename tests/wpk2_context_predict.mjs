import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {ContextModel,keys} from '../tools/wpk9_context/predict.mjs'
const json=JSON.parse(readFileSync(new URL('../tools/wpk9_context/fit.json',import.meta.url)))
assert.equal(json.hands,32552)
assert.equal(json.first,290154)
assert.deepEqual(json.stages,[300374,47034,21565,11855])
assert.equal(json.validation,164325)
assert.equal(json.strength,json.candidates.reduce((a,b)=>a.loss<b.loss?a:b).strength)
const sum=x=>x.reduce((a,b)=>a+b,0)
for(const [key,counts] of Object.entries(json.rows)){
  assert.ok(counts.length===3&&counts.every(n=>Number.isInteger(n)&&n>=0))
  if(key[0]==='1')assert.equal(counts[1],0)
  if(key[0]==='2')assert.equal(counts[2],0)
  if(key.length===8)continue
  const children=Array.from({length:10},(_,i)=>json.rows[key+i]??[0,0,0])
  for(let k=0;k<3;k++)assert.equal(counts[k],sum(children.map(c=>c[k])))
}
assert.equal(sum([1,2,3].map(k=>sum(json.rows[k]))),sum(json.stages))

const spot={seat:2,button:8,street:0,raises:0,calls:0,call:6,pot:36,live:9,can_raise:true}
const receipt=(sequence,action)=>({sequence,button:8,actions:[{...spot,action}]})
const learner=new ContextModel({hero:0}),start=learner.predict(spot)
assert.deepEqual(start.personal,start.shared)
assert.equal(start.trust,0)
assert.notDeepEqual(learner.predict({...spot,seat:7}).shared,learner.predict({...spot,seat:7,calls:2}).shared)
assert.notDeepEqual(learner.predict({...spot,seat:7,raises:1}).shared,learner.predict({...spot,seat:7}).shared)
assert.notDeepEqual(keys({...spot,acted:true}),keys(spot))
// Repeating a decision query (e.g. a search branch) never teaches a player.
for(let k=0;k<100;k++)assert.deepEqual(learner.predict(spot),start)
for(let k=1;k<=50;k++)learner.observe(receipt(k,'f'))
const tight=learner.predict(spot)
assert.ok(tight.trust>0&&tight.personal[2]<start.personal[2])
assert.equal(learner.predict({...spot,acted:true}).n,0)
assert.equal(learner.predict({...spot,street:1}).n,0)
assert.equal(learner.predict({...spot,seat:3}).n,0)
for(let k=51;k<=54;k++)learner.observe(receipt(k,'r18'))
const shift=learner.predict(spot)
assert.ok(shift.trust<tight.trust&&shift.personal[2]>tight.shared[2])
assert.deepEqual(shift.shared,start.shared)
for(const street of [0,1,2,3])for(const can_raise of [true,false])for(const call of [0,6])
  for(const live of [2,3,8])for(const raises of [0,1,3]){
    const x=learner.predict({...spot,street,live,raises,can_raise,call})
    for(const v of [x.shared,x.personal]){
      assert.ok(Math.abs(sum(v)-1)<1e-10&&v.every(p=>p>=0&&p<=1))
      if(!can_raise)assert.equal(v[2],0)
      if(!call)assert.equal(v[1],0)
    }
  }
// Trust follows a known identity, falls back to the population on a
// missing or duplicated identity, and cannot leak via the old seat.
const ids=Array.from({length:9},(_,i)=>'player-'+i),swap=ids.slice()
;[swap[2],swap[3]]=[ids[3],ids[2]]
const byId=new ContextModel({hero:null,roster:ids})
byId.observe(receipt(1,'r18'),swap)
assert.equal(byId.predict(spot).n,0)
assert.equal(byId.predict({...spot,seat:3}).n,1)
const dup=ids.slice()
dup[3]=ids[2]
byId.observe(receipt(2,'f'),dup)
assert.equal(byId.predict(spot).n,0)
assert.equal(byId.predict({...spot,seat:3}).n,0)
byId.observe(receipt(3,'c'),Array(9).fill(null))
assert.equal(byId.predict(spot).n,0)
byId.observe(receipt(4,'c'),ids)
assert.equal(byId.predict(spot).n,1)
assert.throws(()=>byId.observe(receipt(4,'c')))
assert.throws(()=>byId.observe(receipt(5,'x')))
assert.equal(byId.completed,4)
const all=new ContextModel({hero:null}),scored=[]
const hidden=()=>{throw Error('forbidden observation')}
const a={...spot,action:'c',get hole(){return hidden()}}
const b={...spot,street:1,call:0,pot:48,action:'x'}
all.observe({sequence:1,button:8,actions:[a,b,{...b,street:2,action:'r20'}],
  get net(){return hidden()},get show(){return hidden()}},undefined,f=>scored.push(f))
assert.deepEqual(scored.map(x=>x.y),[1,0,2])
assert.ok(scored.every(x=>x.n===0))
assert.equal(all.predict(b).n,1)
assert.equal(all.predict({...b,call:6}).n,0)
assert.equal(all.predict(spot).n,1)
const withheld=new ContextModel({hero:2})
withheld.observe(receipt(1,'r18'),undefined,()=>assert.fail('hero in scores'))
assert.equal(withheld.predict(spot).n,0)
assert.throws(()=>all.observe(receipt(2,'r18'),undefined,()=>{throw Error('abort')}))
assert.equal(all.completed,1)
assert.equal(all.predict(spot).n,1)
all.observe({sequence:2,button:0,actions:[]},undefined,()=>assert.fail('forced hand scored'))
assert.equal(all.completed,2)
assert.equal(all.predict(spot).n,1)
console.log('PASS PHH model, prefix, posterior reset, legal masks, rotation, unknown identity and prequential isolation')
