// No Ark account or network access required. Use the native referee and the
// Trainer, a loopback bridge, and a simulated provider in a disposable folder.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import child from 'node:child_process'
import {root,read,sha,hashFile} from '../tools/wpk9/config.mjs'
import {review} from '../tools/wpk9/report.mjs'
import {endpoint,models,requestBody,transport} from '../tools/wpk9_ark/provider.mjs'
import {listen,meter} from '../tools/wpk9_ark/bridge.mjs'
import {trial,options,sourceFiles} from '../tools/wpk9_ark/index.mjs'
import {arkStats} from '../tools/wpk9_ark/summary.mjs'

const trainer=resolve(process.argv[2]??join(root,'../TexasHoldem-Trainer'))
const here=mkdtempSync(join(tmpdir(),'wpk9-ark-'))
const folder=name=>{const dir=join(here,name);mkdirSync(dir);return dir}
const key='test-only-ark-key-1234567',oldSession='test-only-session'
const model=models.deepseek
const limits=options({blocks:2,hands:2,rotations:2,maxCalls:200,maxTotalTokens:100000})
const mockReply={content:'{"id":"fold"}',prompt_tokens:101,completion_tokens:7}
const url='https://example.invalid/not-a-destination'
const menu=['fold','call','raise_24']
const body={
  model,stream:false,max_tokens:64,
  messages:[{role:'system',content:'Choose a move.'},{role:'user',content:JSON.stringify({
    seat:3,position:'UTG+1',button:8,sb:3,bb:6,ante:3,mode:'flop_only',stack:Array(9).fill(600),
    actions:[[2,'f']],hole:'AsAc',board:'',pot:36,call:6,raise_to:[12,597],legal:menu})}],
  response_format:{type:'json_schema',json_schema:{name:'move',strict:true,
    schema:{type:'object',properties:{id:{type:'string',enum:menu}},required:['id'],additionalProperties:false}}}
}
const lines=file=>readFileSync(file,'utf8').trim().split('\n').map(row=>JSON.parse(row))
const journal=dir=>join(dir,'ark-calls.jsonl')

// Standalone test process. Only the referee and local CFR players may run.
const original={fetch:globalThis.fetch,spawn:child.spawn,execFileSync:child.execFileSync}
let fakeCurl
process.env.ARK_API_KEY=key
process.env.WPK9_ARK_SESSION=oldSession
process.env.NO_PROXY='127.0.0.1'
globalThis.fetch=(target,init)=>{
  const u=new URL(target)
  assert.equal(u.origin,'http://127.0.0.1:'+u.port)
  assert.equal(init?.redirect,'error')
  return original.fetch(target,init)
}
child.execFileSync=()=>assert.fail('no credential lookup or sync subprocess allowed')
child.spawn=(file,args,opts)=>{
  if(file==='/usr/bin/curl'){
    assert.ok(fakeCurl,'unexpected provider invocation')
    return fakeCurl(args,opts)
  }
  assert.ok(['build/wepoker9','.local/wpk9_external/cfr_narrow','.local/wpk9_external/cfr_wide']
    .some(p=>join(root,p)===resolve(file)),'unexpected child '+file)
  assert.equal(opts.env.ARK_API_KEY,undefined)
  return original.spawn(file,args,opts)
}
syncBuiltinESMExports()

async function testProvider(){
  assert.equal(endpoint,'https://ark.cn-beijing.volces.com/api/v3/chat/completions')
  for(const o of [{endpoint:url},{headers:{}},{keyEnv:'X'},{maxCalls:0},{maxTokens:0},
    {maxTotalTokens:999},{timeoutMs:60001},{mode:'summary'},{rotations:10}])assert.throws(()=>options(o))
  for(const alias of ['__proto__','toString','unknown'])await assert.rejects(
    trial(alias,join(here,'bad'),limits,trainer,undefined,()=>assert.fail()),/expected deepseek or kimi/)
  for(const b of [{model:models.kimi},{response_format:null},{messages:[]},
    {messages:[body.messages[0],{role:'user',content:'{"legal":["raise"]}'}]},
    {messages:[{role:'system',content:'x'.repeat(8192)},body.messages[1]]}]){
    assert.throws(()=>requestBody(model,{...body,...b},64))
  }
  // Simulate curl itself. Never start the executable, even for error paths.
  const data=requestBody(model,body,64)
  const injectedText='"\nurl = "'+url+'"\nheader = "X-Test: injection"\n\\测试'
  const payload={...data,messages:[{role:'system',content:injectedText},data.messages[1]]}
  const success={model,id:'hidden-identifier',choices:[{finish_reason:'stop',
    message:{content:mockReply.content,reasoning_content:'hidden-reasoning'}}],
    usage:{prompt_tokens:101,completion_tokens:7}}
  async function invoke(result,status=200,code=0){
    let stdin='',calls=0
    fakeCurl=(args,opts)=>{
      calls++
      assert.equal(args[0],'-q')
      assert.ok(!args.some(a=>['--location','-L','--insecure','-k'].includes(a)))
      assert.deepEqual(args.filter(x=>x.includes('://')),[endpoint])
      assert.ok(!JSON.stringify([args,opts.env]).includes(key))
      const p=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
      p.stdin.setEncoding('utf8').on('data',s=>{stdin+=s})
      p.stdin.on('end',()=>{
        p.stdout.end(JSON.stringify(result)+'\n'+status)
        p.emit('close',code)
      })
      return p
    }
    try{return await transport(key)(payload,2000,new AbortController().signal)}
    finally{
      fakeCurl=undefined
      assert.equal(calls,1)
      const parts=stdin.trim().split('\n')
      assert.equal(parts.length,2)
      assert.equal(parts[0],'header = '+JSON.stringify('Authorization: Bearer '+key))
      assert.deepEqual(JSON.parse(JSON.parse(parts[1].slice('data-binary = '.length))),payload)
    }
  }
  assert.deepEqual(await invoke(success),mockReply)
  await assert.rejects(invoke({...success,model:models.kimi}),/model_mismatch/)
  await assert.rejects(invoke({...success,usage:null}),/missing_usage/)
  await assert.rejects(invoke({...success,usage:{prompt_tokens:1,completion_tokens:65}}),/missing_usage/)
  await assert.rejects(invoke({error:{code:'private data '+key}},403),/^Error: http_403$/)
  await assert.rejects(invoke({error:{code:'ModelNotOpen'}},404),/ModelNotOpen/)
  await assert.rejects(invoke({error:{code:'ModelNotOpen'}},503),/http_503/)
  await assert.rejects(invoke(null,0,28),/timeout/)
  await assert.rejects(transport(key+'\r\nx-test: bad')(data,2000),/bad Ark request/)
}

function testMeter(){
  const data=requestBody(model,body,limits.maxTokens)
  const reserve=2*Buffer.byteLength(JSON.stringify(data))+512+limits.maxTokens
  const dir=folder('interrupted')
  const exact={...limits,maxTotalTokens:reserve}
  const a=meter(dir,exact)
  a.start(data) // Simulate a crash between sending and receiving a receipt.
  assert.deepEqual(lines(journal(dir)),[{id:1,request:sha(data),reserve}])
  const b=meter(dir,exact)
  assert.equal(b.summary().held,reserve)
  assert.equal(b.summary().pending,1)
  assert.throws(()=>b.start(data),/budget exceeded/)
  const c=meter(folder('single'),{...limits,maxCalls:1})
  const finish=c.start(data)
  finish({prompt_tokens:10,completion_tokens:2})
  assert.equal(c.summary().total,12)
  assert.equal(c.summary().held,0)
  assert.throws(()=>finish({prompt_tokens:10,completion_tokens:2}),/missing Ark reservation/)
  assert.throws(()=>c.start(data),/budget exceeded/)
}

async function testBridge(){
  const dir=folder('loopback'),budget=meter(dir,limits)
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const seen=[]
  const send=async(data,timeout,signal)=>{
    seen.push({data,timeout,signal,reservations:lines(journal(dir))})
    entered.resolve()
    await release.promise
    return {...mockReply,private:'never return this field'}
  }
  const bridge=await listen({model,limits,budget,send})
  async function request(server,{method='POST',auth=server.auth,path='/v1/chat/completions',data=body}={}){
    const r=await fetch('http://127.0.0.1:'+server.port+path,{
      method,redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{'content-type':'application/json',authorization:'Bearer '+auth,
        'x-forwarded-host':'example.invalid','x-forwarded-proto':'https','x-api-key':'never-forward'},
      body:method==='GET'?undefined:JSON.stringify(data)
    })
    return [r.status,await r.json()]
  }
  try{
    for(const invalid of [{method:'GET'},{auth:'wrong'},{path:'/v1/chat/completions?url='+url},
      {path:'//example.invalid/v1/chat/completions'}])assert.deepEqual(await request(bridge,invalid),[403,{}])
    assert.equal(budget.summary().calls,0)
    const first=request(bridge)
    await Promise.race([entered.promise,first.then(()=>assert.fail('provider never started'))])
    assert.equal(budget.summary().pending,1)
    assert.deepEqual(await request(bridge),[503,{}])
    release.resolve()
    const [status,result]=await first
    assert.equal(status,200)
    assert.equal(result.choices[0].message.content,mockReply.content)
    assert.ok(!JSON.stringify(result).includes('never return'))
    assert.equal(seen.length,1)
    assert.deepEqual(seen[0].data,requestBody(model,body,limits.maxTokens))
    assert.equal(seen[0].timeout,limits.timeoutMs)
    assert.equal(seen[0].signal.aborted,false)
    assert.equal(seen[0].reservations.length,1)
    assert.equal(seen[0].reservations[0].request,sha(seen[0].data))
    assert.equal(budget.summary().confirmed,1)
    assert.equal(bridge.failure(),null)
  }finally{release.resolve();await bridge.close()}

  for(const [id,reply,error] of [
    ['disconnect',()=>{throw Error('transport')},'transport'],
    ['timeout',()=>{throw Error('timeout')},'timeout'],
    ['redaction',()=>{throw Error('OpaqueCredential123')},'invalid_response'],
    ['missing',()=>({content:'{}'}),'invalid_response'],
    ['excess',()=>({...mockReply,completion_tokens:limits.maxTokens+1}),'invalid_response']
  ]){
    const sub=folder(id),local=meter(sub,limits)
    let calls=0
    const b=await listen({model,limits,budget:local,send:async()=>{calls++;return reply()}})
    try{
      assert.notEqual(b.auth,bridge.auth)
      assert.deepEqual(await request(b,{auth:bridge.auth}),[403,{}])
      assert.deepEqual(await request(b),[502,{}])
      assert.equal(b.failure(),error)
      assert.deepEqual(await request(b),[503,{}])
      assert.equal(calls,1)
      const [start,failed]=lines(journal(sub))
      assert.equal(failed.error,error)
      assert.equal(local.summary().held,start.reserve)
      assert.equal(local.summary().failed,1)
      assert.equal(local.summary().pending,0)
      assert.deepEqual(meter(sub,limits).summary(),local.summary())
    }finally{await b.close()}
  }
  for(const [id,cap,data] of [['low-budget',1000,body],['switch-model',100000,{...body,model:models.kimi}]]){
    const opts={...limits,maxTotalTokens:cap},local=meter(folder(id),opts)
    let calls=0
    const b=await listen({model,limits:opts,budget:local,send:async()=>{calls++;return mockReply}})
    try{
      assert.deepEqual(await request(b,{data}),[502,{}])
      assert.equal(calls,0)
      assert.equal(local.summary().calls,0)
    }finally{await b.close()}
  }
  for(const [id,changes,previous,n,expected] of [
    ['retry-still-down',{},0,2,'ModelNotOpen'],
    ['retry-too-late',{timeoutMs:1000},0,1,'ModelNotOpen'],
    ['retry-quota',{maxCalls:1},0,1,'WPK9: Ark budget exceeded'],
    ['retry-limit',{},3,1,'ModelNotOpen']
  ]){
    const sub=folder(id),opts={...limits,...changes},local=meter(sub,opts)
    for(let j=0;j<previous;j++)local.start(body)({error:'ModelNotOpen'})
    let calls=0
    const b=await listen({model,limits:opts,budget:local,send:async()=>{calls++;throw Error('ModelNotOpen')}})
    try{
      assert.deepEqual(await request(b),[502,{}])
      assert.equal(b.failure(),expected)
      assert.equal(calls,n)
      assert.equal(local.summary().failed,previous+n)
      assert.equal(local.summary().pending,0)
      assert.deepEqual(meter(sub,opts).summary(),local.summary())
    }finally{await b.close()}
  }
}

async function testTrial(){
  const dir=folder('paired'),prompts=[],progress=[]
  const local=f=>join(dir,f)
  const load=f=>read(local(f))
  let session
  async function send(data){
    session=process.env.WPK9_ARK_SESSION
    prompts.push(data)
    // A single structurally invalid move must be billed before its repair.
    const state=JSON.parse(data.messages[1].content)
    const id=state.legal.includes('check')?'check':'call'
    return {...mockReply,content:prompts.length===1?'{"id":"invalid"}':JSON.stringify({id})}
  }
  const result=await trial('deepseek',dir,limits,trainer,x=>progress.push(x.block),send)
  assert.deepEqual(progress,[1,2])
  assert.equal(result.hands,limits.blocks*limits.hands*limits.rotations*2)
  assert.equal(result.fallbacks,0)
  assert.equal(result.calls,prompts.length)
  assert.equal(result.confirmed,prompts.length)
  assert.equal(result.total,prompts.length*108)
  assert.equal(result.held,0)
  assert.equal(process.env.ARK_API_KEY,key)
  assert.equal(process.env.WPK9_ARK_SESSION,oldSession)
  assert.ok(session&&session!==oldSession)
  const meta=load('ark.json'),plan=load('plan.json'),usage=load('ark-usage.json')
  assert.equal(meta.endpoint,endpoint)
  assert.deepEqual(meta.source,sourceFiles())
  assert.equal(meta.simulation,true)
  assert.equal(usage.simulation,true)
  assert.equal(usage.manifest,sha(meta))
  assert.equal(usage.plan,sha(plan))
  assert.equal(usage.journal,hashFile(journal(dir)))
  assert.equal(review(dir).replayed,result.hands)
  const transfers=lines(journal(dir))
  assert.equal(transfers.length,prompts.length*2)
  const states=prompts.map((d,i)=>{
    assert.equal(d.model,model)
    assert.equal(d.stream,false)
    assert.equal(d.max_tokens,limits.maxTokens)
    assert.equal(d.thinking.type,'disabled')
    assert.deepEqual(d.messages.map(m=>m.role),['system','user'])
    assert.equal(transfers[2*i].request,sha(d))
    assert.equal(transfers[2*i+1].id,i+1)
    const s=JSON.parse(d.messages[1].content)
    const fields=['seat','position','button','sb','bb','ante','mode','stack','actions','hole','board','pot','call','legal']
    if('raise_to' in s)fields.push('raise_to')
    assert.deepEqual(Object.keys(s).sort(),fields.sort())
    assert.match(s.hole,/^(?:[2-9TJQKA][cdhs]){2}$/)
    assert.ok([0,6,8,10].includes(s.board.length))
    return s
  })
  assert.deepEqual(states[0],states[1])
  const seats=new Set(),blocks=new Set(),nets={current:0,prior:0}
  let repairs=0,ordinal=0
  for(let block=0;block<limits.blocks;block++){
    const panel=load('block-'+block+'.json').data.panels[0]
    const base=Number(Object.keys(panel.roster.byId).find(i=>panel.roster.byId[i]==='llm'))
    const decks=new Set(),arms=Object.keys(panel.results)
    // The referee rotates both arm order and seats. Pair every provider call
    // with its own audit event in invocation order, including repair calls.
    for(let j=0;j<limits.rotations;j++){
      for(let k=0;k<arms.length;k++){
        const arm=arms[(block+j+k)%arms.length],row=panel.results[arm][j]
        assert.equal(row.rot,(block+j)%9)
        const seat=(base+row.rot)%9
        seats.add(seat)
        decks.add(row.cards)
        assert.equal(row.stats.adapters[seat].kind,'llm')
        for(const h of row.ledger)nets[arm]+=h.net[seat]
        repairs+=row.stats.adapters[seat].repairs
        const start=ordinal
        for(const entry of row.audit??[]){
          assert.equal(entry.s,seat)
          if(entry.event.task!=='move')continue
          const request=row.ledger[entry.sequence-1].request
          const s=states[ordinal++]
          assert.equal(s.seat,seat)
          assert.equal(s.button,request.button)
          assert.ok(request.board.startsWith(s.board))
          if(request.show[seat])assert.equal(s.hole,request.show[seat])
          assert.deepEqual(s.actions,request.actions.slice(0,s.actions.length))
          assert.equal(request.actions[s.actions.length][0],seat)
          assert.deepEqual(s.stack,request.stack)
        }
        assert.equal(ordinal-start,row.stats.adapters[seat].calls)
      }
    }
    assert.equal(decks.size,1)
    blocks.add([...decks][0])
  }
  assert.equal(blocks.size,limits.blocks)
  assert.ok(seats.size>1)
  assert.equal(repairs,1)
  assert.equal(ordinal,prompts.length)
  const stats=arkStats(dir)
  assert.equal(stats.moves+repairs,ordinal)
  for(const [arm,chips] of Object.entries(nets))assert.equal(stats.arms[arm].modelChips,chips)
  const files=readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()).map(x=>local(x.name))
  for(const file of files){
    const text=readFileSync(file,'utf8')
    for(const sensitive of [key,session,oldSession,prompts[0].messages[0].content,'{"id":"invalid"}']){
      assert.ok(!text.includes(sensitive),'sensitive material in '+file)
    }
  }
  const before=files.map(hashFile)
  let repeated=0
  const again=(opts=limits,alias='deepseek')=>trial(alias,dir,opts,trainer,
    ()=>assert.fail('repeated previously sealed block'),async()=>{repeated++;return mockReply})
  assert.deepEqual(await again(),result)
  await assert.rejects(again({...limits,seed:99}))
  await assert.rejects(again(limits,'kimi'))
  assert.equal(repeated,0)
  assert.deepEqual(files.map(hashFile),before)
  function change(file,alter){
    const path=local(file),bytes=readFileSync(path)
    try{
      writeFileSync(path,alter(bytes.toString('utf8')))
      assert.throws(()=>review(dir,undefined,false))
    }finally{writeFileSync(path,bytes)}
  }
  change('ark.json',s=>JSON.stringify({...JSON.parse(s),simulation:false}))
  change('ark-usage.json',s=>JSON.stringify({...JSON.parse(s),confirmed:0}))
  change('ark-calls.jsonl',s=>s.replace(transfers[0].request,'0'.repeat(64)))
  change('ark-calls.jsonl',s=>s.trimEnd().split('\n').slice(0,-1).join('\n')+'\n')
  change('block-0.json',s=>{const r=JSON.parse(s);r.data.panels[0].results.current[0].chips++;return JSON.stringify(r)})
  // A plausible new digest must not conceal a move absent from the ledger.
  change('block-0.json',s=>{
    const {data}=JSON.parse(s)
    const rows=Object.values(data.panels[0].results).flat()
    const {event}=rows.flatMap(r=>r.audit??[]).find(x=>x.event.task==='decision')
    event.action=event.action==='f'?'c':'f'
    return JSON.stringify({data,hash:sha(data)})
  })
  assert.equal(review(dir).replayed,result.hands)
  return result
}

async function testRetry(){
  const dir=folder('retry-verified')
  const opts={...limits,blocks:1,rotations:1,hands:2}
  const attempts=[]
  const send=async (data,ms)=>{
    attempts.push({data,ms})
    if(attempts.length===1||attempts.length===3)throw Error('ModelNotOpen')
    const state=JSON.parse(data.messages[1].content)
    return {...mockReply,content:JSON.stringify({id:state.legal.includes('fold')?'fold':'check'})}
  }
  const result=await trial('kimi',dir,opts,trainer,undefined,send)
  const events=lines(journal(dir))
  assert.equal(result.calls,attempts.length)
  assert.equal(result.failed,2)
  assert.equal(result.confirmed,result.calls-2)
  assert.equal(result.fallbacks,0)
  assert.equal(result.held,events[0].reserve+events[4].reserve)
  for(const i of [0,2]){
    assert.equal(events[i*2+1].error,'ModelNotOpen')
    assert.deepEqual(attempts[i].data,attempts[i+1].data)
    assert.ok(attempts[i+1].ms<attempts[i].ms)
  }
  assert.equal(arkStats(dir).requests,result.confirmed)
  assert.deepEqual(await trial('kimi',dir,opts,trainer,undefined,send),result)
  assert.equal(attempts.length,result.calls)
}

async function testIncomplete(){
  for(const disconnect of [false,true]){
    const dir=folder(disconnect?'failed-trial':'budget-trial')
    const opts={...limits,blocks:1,hands:2,rotations:1,maxCalls:disconnect?10:1}
    const calls=[]
    const send=async data=>{
      calls.push(data)
      if(disconnect)throw Error('transport')
      return {...mockReply,content:'{"id":"call"}'}
    }
    await assert.rejects(trial('kimi',dir,opts,trainer,undefined,send),
      disconnect?/Ark provider failure transport/:/incomplete model coverage/)
    assert.deepEqual(calls.map(d=>d.model),[models.kimi])
    const usage=meter(dir,opts).summary()
    assert.equal(usage.confirmed,disconnect?0:1)
    assert.equal(usage.failed,disconnect?1:0)
    assert.equal(usage.held,disconnect?lines(journal(dir))[0].reserve:0)
    assert.equal(process.env.ARK_API_KEY,key)
    assert.equal(process.env.WPK9_ARK_SESSION,oldSession)
  }
}

try{
  await testProvider()
  testMeter()
  await testBridge()
  const result=await testTrial()
  await testRetry()
  await testIncomplete()
  console.log('PASS Ark offline trial, rotation, replay, request isolation, budget, transport, tamper checks',
    {hands:result.hands,simulatedCalls:result.calls})
}finally{
  globalThis.fetch=original.fetch
  child.spawn=original.spawn
  child.execFileSync=original.execFileSync
  syncBuiltinESMExports()
  rmSync(here,{recursive:true,force:true})
}
