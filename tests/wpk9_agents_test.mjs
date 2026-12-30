import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createAgent,createBudget} from '../tools/wpk9_agents/index.mjs'
import {diagnose} from '../tools/wpk9_agents/diagnose.mjs'
import {Worker} from '../tools/wepoker9_worker.mjs'

const room={profile:'wpk9-each-1sb',sb:3,bb:6,button:8,mode:'flop_only',
  rounding:'floor',allocation:'proportional',stack:Array(9).fill(600)}
const folds=n=>Array.from({length:n},(_,i)=>[i+2,'f'])
const pre={...room,seat:0,hole:'Ad4c',board:'',actions:folds(7)}
const legal={call:3,raise:true,min:12,max:597}
const base={actions:['f','c','r15','r36'],prob:[.30,.30,.28,.12],action:'c',pot:36,call:3}
const btn={...pre,seat:8,actions:folds(6)}
const flop={...btn,hole:'Jd5c',board:'Ks8s2d',actions:[...folds(6),[8,'r18'],[0,'f'],[1,'c'],[1,'x']]}
const turn=(sequence=1)=>({q:pre,legal,base,seat:0,u:.29,sequence})
const btnTurn=(sequence=1)=>({...turn(sequence),seat:8,q:btn,legal:{...legal,call:6},base:{...base,call:6}})
const flopTurn=sequence=>({...turn(sequence),seat:8,q:flop,legal:{call:0,raise:true,min:6,max:579},
  base:{actions:['x','r22','r49'],prob:[.52,.30,.18],pot:66,call:0}})
const worker=new Worker()
async function receipt(actions,board='',other=0) {
  const show=Array(9).fill(null)
  if (board.length===10) {
    show[1]='Js5d'
    show[other]='9dAc'
  }
  const raw=await worker.request({...room,op:'settle',actions,show,board})
  return {button:8,bb:6,actions:raw.actions.map(e=>({...e,get private(){throw Error('hole')}})),
    live:raw.live,saw_flop:raw.saw_flop}
}
let fold,call,postFold,conflict,multi
try {
  const prefix=[...folds(7),[0,'r15']]
  fold=await receipt([...prefix,[1,'f']])
  call=await receipt([...prefix,[1,'c'],...Array(3).fill([[0,'x'],[1,'x']]).flat()],'Ks8s2d4hTc')
  postFold=await receipt([...flop.actions,[8,'r22'],[1,'f']],flop.board)
  conflict=await receipt([...folds(6),[8,'r15'],[0,'r45'],[1,'f'],[8,'f']])
  multi=await receipt([...folds(6),[8,'r15'],[0,'f'],[1,'f']])
} finally { worker.close() }

function learn(agent,receipt,from,to) {
  for (let sequence=from;sequence<=to;sequence++) {
    const safe={...receipt,sequence,
      get show(){throw Error('showdown')}, get hole(){throw Error('hole')},
      get board(){throw Error('future')}, get net(){throw Error('payoff')},
      get players(){throw Error('roster')}}
    assert.equal(agent.observe(safe),true)
  }
}
const make=(seat=0,kind='adaptive')=>createAgent({seat,kind})
const a=make(), independent=make()
assert.throws(()=>make(9),/seat/)
assert.throws(()=>make(0,'unexpected'),/kind/)
assert.equal((await a.decide(turn())).reason,'insufficient')
assert.throws(()=>a.observe({...fold,sequence:2}),/missing/)
assert.throws(()=>a.observe({...fold,live:[0,1],sequence:1}),/live/)
learn(a,fold,1,23)
assert.equal(a.observe({...fold,sequence:23}),false)
assert.equal((await a.decide(turn(24))).reason,'insufficient')
assert.equal(independent.stats().hands,0)
assert.equal((await independent.decide(turn())).weight,0)
await assert.rejects(a.decide(turn(23)),/sequence/)
await assert.rejects(a.decide({...turn(24),seat:1}),/seat/)
await assert.rejects(a.decide({...turn(24),q:{...pre,seat:1}}),/observer/)
await assert.rejects(a.decide({...turn(24),q:{...pre,mode:'every_hand'}}),/room/)
await assert.rejects(a.decide({...turn(24),q:{...pre,hole:'AsAs'}}),/cards/)
await assert.rejects(a.decide({...turn(24),base:{...base,prob:[1,1,1,1]}}),/strategy/)
learn(a,fold,24,60)
const before=JSON.stringify(base)
const tuned=await a.decide(turn(61))
assert.equal(tuned.signal,'late_steal')
assert.equal(tuned.reason,'changed')
assert.equal(tuned.action,'c')
assert.ok(tuned.weight>0 && tuned.weight<=.05)
assert.ok(Math.abs(tuned.prob.reduce((v,p,i)=>v+Math.abs(p-base.prob[i]),0)/2-tuned.weight)<1e-8)
assert.equal((await a.decide({...turn(61),u:.99})).reason,'same_draw')
assert.equal(JSON.stringify(base),before)
const safe=await a.decide({...turn(61),q:{...pre,stack:room.stack.with(1,45)}})
assert.equal(safe.reason,'risk')
assert.equal((await a.decide({...turn(61),base:{...base,prob:[1,0,0,0]}})).reason,'no_alternative')
const snapshot=a.stats()
assert.ok(snapshot.prediction.personal.brier<snapshot.prediction.population.brier)
assert.equal(snapshot.prediction.personal.n,snapshot.calibration.reduce((n,b)=>n+b.n,0))
assert.equal(snapshot.profiles.some(p=>p.seat===0),false)
assert.ok(snapshot.periods['1-50'].personal.n>0 && snapshot.periods['51-100'].personal.n>0)
assert.equal(snapshot.periods['101+'].personal.n,0)
snapshot.profiles[0].vpip[1]=0
assert.equal(a.stats().profiles[0].vpip[1],60)
learn(a,call,61,70)
assert.ok(a.stats().drifts>=1)
assert.equal((await a.decide(turn(71))).reason,'insufficient')
learn(a,fold,71,120)
assert.ok(a.stats().periods['101+'].personal.n>0)
const wide=make(8), hu=make(8,'adaptive_hu'), diverse=make(8), post=make(8)
learn(wide,multi,1,60)
learn(hu,multi,1,60)
learn(diverse,conflict,1,60)
learn(post,postFold,1,60)
assert.equal((await wide.decide(btnTurn(61))).signal,'late_steal')
assert.equal((await hu.decide(btnTurn(61))).reason,'heads_up_only')
assert.equal((await diverse.decide(btnTurn(61))).reason,'conflict')
assert.equal((await post.decide(flopTurn(61))).signal,'small_bluff')
a.close()
await assert.rejects(a.decide(turn(121)),/closed/)
assert.throws(()=>a.observe({...fold,sequence:121}),/closed/)

const corpus=await diagnose()
assert.equal(corpus.cases.length,200)
assert.equal(corpus.budget.calls,0)
assert.equal(corpus.cases.filter(x=>x.name.includes('side')).length,20)
assert.equal(new Set(corpus.cases.map(x=>x.state.board.length)).size,4)

const seen=[], audit=[]
const server=createServer(async(req,res)=>{
  const chunks=[]
  for await (const chunk of req) chunks.push(chunk)
  const body=JSON.parse(Buffer.concat(chunks))
  const state=JSON.parse(body.messages[1].content)
  seen.push({body,state})
  const mode=body.model
  if (mode==='timeout') await new Promise(resolve=>setTimeout(resolve,180))
  if (mode==='http') return res.writeHead(503).end('untrusted server message')
  if (mode==='redirect') return res.writeHead(302,{location:'/another'}).end()
  const valid=state.legal?.includes('check')?{id:'check'}:{id:'call'}
  let content=JSON.stringify(valid)
  if (mode==='raise') content='{"id":"raise","raise_to":22}'
  if (mode==='repair' && !body.messages[0].content.includes('Correct the format')) content='untrusted content'
  if (mode==='invalid') content='{"id":"raise","raise_to":99999}'
  if (mode==='extra') content='{"id":"call","unexpected":"untrusted content"}'
  if (state.target) content='{"fold":80,"call":15,"raise":5}'
  res.writeHead(200,{'content-type':'application/json'})
  res.end(JSON.stringify({choices:[{message:{content}}],
    usage:{prompt_tokens:300,completion_tokens:12},private:'untrusted server message'}))
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const endpoint='http://127.0.0.1:'+server.address().port+'/v1/chat/completions'
const llm=(model,options={})=>createAgent({seat:0,kind:'llm',endpoint,model,audit:e=>audit.push(e),...options})
try {
  const q={...pre,get seed(){throw Error('seed')},get show(){throw Error('opponents')},
    get players(){throw Error('roster')},get toJSON(){throw Error('unexpected serialization')}}
  q.actions=q.actions.map(a=>Object.assign([...a],{toJSON(){throw Error('pair')}}))
  q.stack=Object.assign([...pre.stack],{toJSON(){throw Error('stack')}})
  const privateBase={pot:36,call:3,get prob(){throw Error('policy')},get action(){throw Error('policy')}}
  const bot=llm('normal')
  assert.deepEqual(await bot.decide({...turn(),q,base:privateBase}),{action:'c'})
  const sent=seen.at(-1)
  assert.deepEqual(sent.state.actions,pre.actions)
  assert.equal(sent.state.hole,'Ad4c')
  assert.equal(sent.state.call,3)
  assert.equal(sent.state.reference,undefined)
  assert.equal(sent.state.history,undefined)
  assert.doesNotMatch(JSON.stringify(sent.body),/seed|prob|players|weights|showdown|user_id|synthetic-/)
  assert.equal(bot.stats().calls,1)
  assert.equal(bot.stats().prompt_tokens,300)
  assert.equal(bot.stats().completion_tokens,12)
  assert.equal(bot.stats().accounted_usd,0)
  assert.equal(bot.stats().executed_invalid,0)
  assert.ok(bot.stats().decision_ms.p95>0)
  assert.equal((await llm('normal',{kind:'llm_prior'}).decide(turn())).action,'c')
  assert.equal(seen.at(-1).state.reference,'c')
  const extra=llm('extra')
  assert.deepEqual(await extra.decide(turn()),{action:'f',fallback:'invalid'})
  assert.equal(extra.stats().calls,2)
  assert.equal(extra.stats().raw_invalid,2)
  const repair=llm('repair')
  assert.equal((await repair.decide(turn())).action,'c')
  assert.equal(repair.stats().repairs,1)
  assert.equal(repair.stats().raw_invalid_rate,.5)
  const free=llm('raise',{freeSizing:true})
  assert.equal((await free.decide(turn())).action,'r22')
  assert.deepEqual(await llm('invalid',{freeSizing:true}).decide(turn()),{action:'f',fallback:'invalid'})
  const invalid=llm('invalid',{seat:8})
  assert.deepEqual(await invalid.decide(flopTurn(1)),{action:'x',fallback:'invalid'})
  assert.equal((await llm('http').decide(turn())).fallback,'http_503')
  assert.equal((await llm('redirect').decide(turn())).fallback,'transport')
  const slow=llm('timeout',{timeoutMs:45})
  const pending=slow.decide(turn())
  assert.throws(()=>slow.observe({...fold,sequence:1}),/busy/)
  assert.deepEqual(await pending,{action:'f',fallback:'timeout'})
  assert.equal(slow.stats().timeouts,1)
  assert.equal(slow.stats().calls,1)
  assert.equal((await llm('normal',{endpoint:undefined}).decide(turn())).fallback,'unconfigured')
  assert.throws(()=>llm('x',{endpoint:'http://example.org/chat/completions'}),/endpoint/)
  assert.throws(()=>llm('x',{endpoint:'https://example.org/chat/completions'}),/budget/)
  assert.throws(()=>llm('x',{endpoint:endpoint+'?token=noleak'}),/endpoint/)
  const shared=createBudget({maxCalls:1,maxUsd:0})
  const pair=await Promise.all([llm('one',{budget:shared}).decide(turn()),
    llm('two',{budget:shared,seat:8}).decide(btnTurn())])
  assert.equal(pair.filter(r=>r.fallback==='budget').length,1)
  assert.equal(shared.stats().calls,1)
  const cash=createBudget({maxCalls:8,maxUsd:.02})
  const done=cash.reserve(.012)
  assert.equal(cash.reserve(.012),null)
  done(.002)
  assert.throws(()=>done(.002),/charge/)
  cash.reserve(.012)(null)
  assert.equal(cash.stats().unreportedUsage,1)
  assert.equal(cash.stats().accountedUsd,.014)
  const blocked=llm('normal',{budget:createBudget({maxCalls:1,maxUsd:0}),inputUsdPerM:2,outputUsdPerM:4})
  assert.equal((await blocked.decide(turn())).fallback,'budget')
  const memory=llm('normal',{kind:'llm_memory',summarize:true})
  learn(memory,fold,1,2)
  assert.equal((await memory.decide(turn(3))).action,'c')
  assert.equal(seen.at(-1).state.history.length,8)
  assert.equal(seen.at(-1).state.forecasts,undefined)
  assert.equal(seen.at(-2).state.hole,undefined)
  assert.equal(seen.at(-2).state.board,undefined)
  assert.equal(memory.stats().summary_calls,1)
  learn(memory,fold,3,3)
  assert.equal(memory.stats().summary_prediction.numeric.n,0)
  learn(memory,fold,4,4)
  assert.equal(memory.stats().summary_prediction.numeric.n,1)
  assert.equal(memory.stats().summary_prediction.with_summary.n,1)
  assert.doesNotMatch(JSON.stringify([audit,memory.stats()]),/Ad4c|Ks8s|untrusted|authorization|127\.0\.0\.1/)
} finally {
  server.closeAllConnections()
  server.close()
}
console.log('ok: public profiles, drift, isolation, 200 engine-validated states, LLM transport, fallbacks and budgets')
