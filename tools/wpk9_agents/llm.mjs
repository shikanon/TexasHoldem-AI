import {createHash} from 'node:crypto'
import {allowed,check,chips,describe,sum} from './common.mjs'
import {createBudget} from './budget.mjs'

const roles = {
  neutral:'Maximize expected net chips.',
  tag:'Play tight aggressive. Enter selectively and raise strong hands.',
  lag:'Play loose aggressive. Enter more hands and apply pressure in position.',
  station:'Play loose passive. Call often, raise rarely and avoid bluffs.'
}
const instruction = 'Play one nine-seat no-limit holdem decision. Actions [seat,code] use f fold, c call, x check, rN raise to street total N. Stack is before antes. Fee fixed100 takes 100 at a settled pot of 100 or more, other modes take 3% capped at 3BB on every hand or only after flop. Return one legal id as JSON only.'
const schema=(properties)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const hash = text => createHash('sha256').update(text).digest('hex')
const cost = (i,o,ip,op)=>(i*ip+o*op)/1e6
const integer = n=>Number.isSafeInteger(n) && n>=0
const pattern = /^[a-zA-Z0-9_./:@+-]{1,160}$/
const rate = x=>Number.isFinite(x) && x>=0
const counted = (dict,k)=>dict[k]=(dict[k]??0)+1
const names = {f:'fold',c:'call',x:'check'}

function menuFor(state,free) {
  const {call,pot,raise_to}=state
  const moves=new Map((call?['f','c']:['x']).map(a=>[names[a],a]))
  if (raise_to) {
    const [min,max]=raise_to
    if (free) moves.set('raise','r')
    else {
      // Exact same menu in all discrete arms. Derive solely from the public
      // legal bounds and price, independently of the blueprint action set.
      const candidates=[min,...[.33,.67,1].map(f=>Math.round(call+f*(pot+call))),max]
      for (const n of candidates) if (n>=min && n<=max) moves.set('raise_'+n,'r'+n)
    }
  }
  return moves
}

async function readSmall(response) {
  const chunks=[]
  let n=0
  for await (const chunk of response.body) {
    n+=chunk.byteLength
    if (n>65536) throw Error('oversize')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function language(options) {
  const {kind,endpoint,model,role='neutral',freeSizing=false,timeoutMs=2800,maxTokens=128,
    temperature=0,budget=createBudget(),audit,summarize=false,useSummary=false,
    structured=true,keyEnv}=options
  check(Object.hasOwn(roles,role) && [freeSizing,summarize,structured,useSummary].every(x=>typeof x==='boolean') &&
    (!summarize || kind==='llm_memory') && (!useSummary || summarize),'invalid role or memory')
  check(integer(timeoutMs) && timeoutMs>=1 && timeoutMs<=120000 &&
    integer(maxTokens) && maxTokens>=1 && maxTokens<=1024 && rate(temperature) && temperature<=2,
    'invalid sampling configuration')
  check(!audit || typeof audit==='function','invalid audit')
  let local=true, url, env
  if (endpoint) {
    try { url=new URL(endpoint) } catch { throw Error('WPK9 agents: invalid endpoint') }
    local=['127.0.0.1','[::1]','localhost'].includes(url.hostname)
    check((url.protocol==='https:' || local && url.protocol==='http:') && !url.username && !url.password &&
      !url.search && !url.hash && url.pathname.endsWith('/chat/completions'),'invalid endpoint')
    check(typeof model==='string' && pattern.test(model),'invalid model alias')
    env=keyEnv??(local?undefined:'WPK9_LLM_KEY')
    check(!env || /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(env),'invalid key variable')
  }
  const ip=options.inputUsdPerM??(local?0:undefined)
  const op=options.outputUsdPerM??(local?0:undefined)
  check(rate(ip) && rate(op) && (local || ip>0 && op>0 && options.budget),'remote budget and prices required')
  const stats={role,model:url?model:null,local,freeSizing,temperature,maxTokens,timeoutMs,structured,
    summarize,useSummary,prompt_version:'wpk9.v1',calls:0,summary_calls:0,decisions:0,repairs:0,
    fallbacks:0,reasons:{},actions:{},timeouts:0,raw_invalid:0,raw_moves:0,executed_invalid:0,
    prompt_tokens:0,completion_tokens:0,usage_missing:0,accounted_usd:0,audit_errors:0}
  const times=[], requestTimes=[]
  let active
  function emit(event) {
    try { audit?.(event) } catch { stats.audit_errors++ }
  }

  async function request(task,input,system,format,deadline,sequence,repair=false) {
    if (!url || env && !process.env[env]) return {error:'unconfigured'}
    const remaining=Math.ceil(deadline-performance.now())
    if (remaining<=0) return {error:'timeout'}
    const prompt=system+(repair?' Correct the format. Return only the requested JSON object.':'')
    const body={model,temperature,max_tokens:maxTokens,stream:false,
      messages:[{role:'system',content:prompt},{role:'user',content:JSON.stringify(input)}]}
    if (structured) body.response_format={type:'json_schema',json_schema:{name:task,strict:true,schema:format}}
    const payload=JSON.stringify(body), size=Buffer.byteLength(payload)
    if (size>65536) return {error:'too_large'}
    // Reserve a conservative byte bound and template overhead. Never release
    // a reservation for missing usage, even for a timeout or HTTP error.
    const finish=budget.reserve(cost(2*size+512,maxTokens,ip,op))
    if (!finish) return {error:'budget'}
    stats.calls++
    if (repair) stats.repairs++
    if (task==='summary') stats.summary_calls++
    const event={task,sequence,seat:input.seat,repair,request_hash:hash(payload),prompt_hash:hash(prompt),model}
    const headers={'content-type':'application/json'}
    if (env) headers.authorization='Bearer '+process.env[env]
    const start=performance.now()
    active=new AbortController()
    const timer=setTimeout(()=>active.abort(),remaining)
    let usage=null
    try {
      const response=await fetch(url,{method:'POST',body:payload,headers,signal:active.signal,redirect:'error'})
      if (!response.ok) {
        await response.body?.cancel()
        return {error:event.error='http_'+response.status}
      }
      const result=await readSmall(response)
      const counts=result?.usage
      if (integer(counts?.prompt_tokens) && integer(counts?.completion_tokens)) {
        stats.prompt_tokens+=event.prompt_tokens=counts.prompt_tokens
        stats.completion_tokens+=event.completion_tokens=counts.completion_tokens
        usage=cost(counts.prompt_tokens,counts.completion_tokens,ip,op)
      }
      if (performance.now()>deadline) return {error:event.error='timeout'}
      const content=result?.choices?.[0]?.message?.content
      if (task==='move') stats.raw_moves++
      try {
        if (typeof content!=='string') throw Error('invalid')
        event.response_hash=hash(content)
        return {value:JSON.parse(content)}
      } catch { return {error:event.error='format'} }
    } catch { return {error:event.error=active.signal.aborted?'timeout':'transport'} }
    finally {
      clearTimeout(timer)
      active=undefined
      if (usage===null) stats.usage_missing++
      stats.accounted_usd+=event.accounted_usd=finish(usage)
      requestTimes.push(event.elapsed_ms=performance.now()-start)
      emit(event)
    }
  }

  async function decide({state,base,legal,sequence,memory}) {
    const start=performance.now(), deadline=start+timeoutMs
    const menu=menuFor(state,freeSizing)
    const input={...state,legal:[...menu.keys()]}
    let system=instruction+' '+roles[role]
    if (kind==='llm_prior' && allowed(base.action,legal)) input.reference=base.action
    stats.decisions++
    const finish=(a,reason)=>{
      const action=reason?(legal.call?'f':'x'):a
      if (!allowed(action,legal)) throw Error('invalid executable move')
      if (reason) {
        stats.fallbacks++
        if (reason==='timeout') stats.timeouts++
        counted(stats.reasons,reason)
      }
      counted(stats.actions,action[0])
      const ms=performance.now()-start
      times.push(ms)
      emit({task:'decision',sequence,seat:state.seat,action,fallback:reason??null,elapsed_ms:ms})
      return {action,...(reason?{fallback:reason}:{})}
    }
    if (kind==='llm_memory') {
      input.history=memory.summary()
      if (summarize && input.history.length) {
        // Typed summaries only. This extra task never sees any hand or board.
        const target=input.history[(sequence-1)%input.history.length]
        const range={type:'integer',minimum:0,maximum:100}
        const answer=await request('summary',{seat:state.seat,target},
          'Predict the next facing-bet response of this holdem seat. Give fold, call and raise weights 0..100 as JSON.',
          schema({fold:range,call:range,raise:range}),deadline,sequence)
        const v=answer.value, p=[v?.fold,v?.call,v?.raise]
        if (p.every(x=>integer(x) && x<=100) && sum(p)>0) {
          memory.forecast(target.seat,p.map(x=>x/sum(p)))
          emit({task:'forecast',sequence,seat:state.seat,target:target.seat,weights:p})
        }
        if (useSummary) input.forecasts=memory.forecasts()
      }
    }
    const free=menu.has('raise')
    if (free) system+=' Include integer raise_to for raises and 0 otherwise.'
    const format=schema({id:{type:'string',enum:input.legal},...(free?{raise_to:{type:'integer'}}:{})})
    for (let i=0;i<2;i++) {
      const {error,value}=await request('move',input,system,format,deadline,sequence,i===1)
      if (error && error!=='format') return finish(null,error)
      const id=value?.id, amount=value?.raise_to
      const action=id==='raise' && free && chips(amount)?'r'+amount:menu.get(id)
      const valid=menu.has(id) && Object.keys(value).length===(free?2:1) &&
        (!free || (id==='raise'?chips(amount):amount===0)) && allowed(action,legal)
      if (!valid) stats.raw_invalid++
      else if (performance.now()<=deadline) return finish(action)
      else return finish(null,'timeout')
    }
    return finish(null,'invalid')
  }
  return {decide,close:()=>active?.abort(),stats:()=>({...stats,raw_invalid_rate:stats.raw_moves?
    stats.raw_invalid/stats.raw_moves:null,timeout_rate:stats.decisions?stats.timeouts/stats.decisions:null,
    decision_ms:describe(times),request_ms:describe(requestTimes)})}
}
