// The in-position bettor holds the nuts. A call of 22 gains 22 over checking
// back, but a call of 23 costs 77. No board or hole cards enter the database
// query that reads an opponent's tendencies.
import assert from 'node:assert/strict'
import { SessionStore } from '../tools/wepoker9_session.mjs'
import { Worker } from '../tools/wepoker9_worker.mjs'
const worker = new Worker()
const db = new SessionStore()
const session = {source:'test',session_id:'latest',hand_id:'1',
  players:Array.from({length:9},(_,seat)=>({seat,user_id:'sample-'+seat}))}
const common = {profile:'wpk9-each-1sb',mode:'fixed100',rounding:'floor',allocation:'proportional',
  sb:3,bb:6,stack:Array(9).fill(600),button:8,board:'AcAd2s5h9c',
  actions:[...[2,3,4,5,6,7].map(i=>[i,'f']),[8,'r12'],[0,'f'],[1,'c'],
           [1,'x'],[8,'x'],[1,'x'],[8,'x'],[1,'x']]}
const request = {...common,op:'decide',hole:'AsAh',seat:8,budget_ms:1000,iterations:8,seed:71}
try {
  const reply = await worker.request(request)
  const action = reply.action
  const at = (rows,n) => rows.find(row=>row.action==='r'+n)
  assert.equal(reply.river_scenarios.opponent,1)
  assert.deepEqual(at(reply.river_scenarios.rows,22).call,[22,22])
  assert.deepEqual(at(reply.river_scenarios.rows,23).call,[-77,-77])
  const score = (patch={})=>db.shadow({...session,request,reply,...patch})
  assert.equal(at(score(),22).opportunities,0)
  assert.deepEqual(score({players:session.players.with(1,{seat:1,user_id:null})}),[])
  const show = Array(9).fill(null).with(1,'KhKd').with(8,'AsAh')
  for (let i=0;i<40;i++) {
    const size=i%2 ? 23 : 22
    await db.commit(worker,{...session,session_id:'past'+i,sequence:1,hero:8,request:{...common,
      op:'settle',show,actions:[...common.actions,[8,'r'+size],[1,'c']]}})
  }
  assert.equal(at(score(),22).review,false)
  for (let i=40;i<120;i++) {
    const size=i%2 ? 23 : 22
    await db.commit(worker,{...session,session_id:'past'+i,sequence:1,hero:8,request:{...common,
      op:'settle',show,actions:[...common.actions,[8,'r'+size],[1,'c']]}})
  }
  const result=score()
  assert.equal(at(result,22).opportunities,60)
  assert.equal(at(result,22).review,true)
  assert.equal(at(result,23).review,false)
  assert.equal(at(result,24).opportunities,0)
  assert.ok(result.every(r=>!r.applied))
  assert.equal(reply.action,action)
  assert.equal(at(score({source:'other'}),22).opportunities,0)
  assert.deepEqual(score({session_id:'past0'}),[])
  assert.equal(at(score({players:session.players.with(1,{seat:1,user_id:'new'})}),22).opportunities,0)
  console.log('WPK9 shadow OK — exact thresholds, prior shrinkage, history scope, no action changes')
} finally {
  worker.close()
  db.close()
}
