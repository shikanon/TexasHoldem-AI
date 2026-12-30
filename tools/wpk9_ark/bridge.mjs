import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {readFileSync,appendFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {check,sha} from '../wpk9/config.mjs'
import {requestBody} from './provider.mjs'

// Token reservations are journaled before transmission. Missing receipts
// retain their entire reservation, even after an interrupted experiment.
export function meter(dir,limits){
  const file=join(dir,'ark-calls.jsonl')
  const pending=new Map()
  let calls=0,held=0,input=0,output=0,confirmed=0,failed=0
  const record=e=>{
    if(e.reserve!=null){
      check(e.id===calls+1&&calls<limits.maxCalls&&Number.isSafeInteger(e.reserve)&&e.reserve>0&&
        input+output+held+e.reserve<=limits.maxTotalTokens,'Ark budget exceeded')
      calls++
      held+=e.reserve
      pending.set(e.id,e.reserve)
    }else{
      const bound=pending.get(e.id)
      check(bound,'missing Ark reservation')
      if(e.error){pending.delete(e.id);failed++;return}
      check([e.prompt_tokens,e.completion_tokens].every(n=>Number.isSafeInteger(n)&&n>=0)&&
        e.completion_tokens<=limits.maxTokens&&e.prompt_tokens+e.completion_tokens<=bound,'invalid Ark usage')
      pending.delete(e.id)
      input+=e.prompt_tokens
      output+=e.completion_tokens
      confirmed++
      held-=bound
    }
  }
  const write=e=>{
    record(e)
    appendFileSync(file,JSON.stringify(e)+'\n',{mode:0o600,flush:true})
  }
  if(existsSync(file))for(const row of readFileSync(file,'utf8').trim().split('\n').filter(Boolean))record(JSON.parse(row))
  return {
    start(data){
      const id=calls+1
      const reserve=2*Buffer.byteLength(JSON.stringify(data))+512+limits.maxTokens
      write({id,reserve,request:sha(data)})
      return result=>write({id,...result})
    },
    summary:()=>({calls,confirmed,failed,pending:pending.size,held,input,output,total:input+output})
  }
}

// This ephemeral, authenticated loopback adapter accepts only our own
// discrete single-seat protocol. It cannot change models or forward URLs.
export async function listen({model,limits,port=0,budget,send}){
  let failure=null,busy=false
  const auth=randomUUID(),controller=new AbortController()
  const server=createServer(async(req,res)=>{
    const reply=(code,x)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(x))}
    if(req.method!=='POST'||req.url!=='/v1/chat/completions'||req.headers.authorization!=='Bearer '+auth)
      return reply(403,{})
    if(failure||busy)return reply(503,{})
    busy=true
    let settle
    try{
      let text=''
      req.setEncoding('utf8')
      for await(const chunk of req){
        text+=chunk
        check(text.length<=16000,'request too large')
      }
      const data=requestBody(model,JSON.parse(text),limits.maxTokens)
      settle=budget.start(data)
      const deadline=Date.now()+limits.timeoutMs
      let response
      try{
        response=await send(data,limits.timeoutMs,controller.signal)
      }catch(e){
        // Newly activated Ark replicas can disagree. Recheck only a
        // definite model-activation 404, never a possibly billed timeout.
        if(e.message!=='ModelNotOpen'||budget.summary().failed>=3||Date.now()+1500>=deadline)throw e
        settle({error:'ModelNotOpen'})
        settle=null
        await delay(500,undefined,{signal:controller.signal})
        check(Date.now()<deadline,'retry deadline expired')
        settle=budget.start(data)
        response=await send(data,Math.max(1,deadline-Date.now()),controller.signal)
      }
      const {prompt_tokens,completion_tokens,content}=response
      const usage={prompt_tokens,completion_tokens}
      settle({...usage,response:sha(content)})
      settle=null
      reply(200,{model,choices:[{message:{content}}],usage})
    }catch(e){
      const reason=/^(?:ModelNotOpen|InvalidEndpointOrModel\.NotFound|AuthenticationError|InvalidParameter|AccountOverdue|InsufficientBalance|RateLimitExceeded|http_\d{3}|model_mismatch|incomplete|missing_usage|transport|timeout|bad_response|WPK9: Ark budget exceeded)$/.test(e.message)?e.message:'invalid_response'
      failure=reason
      try{settle?.({error:reason})}catch{}
      reply(502,{})
    }finally{busy=false}
  })
  server.requestTimeout=10000
  server.listen({host:'127.0.0.1',port,exclusive:true})
  await once(server,'listening')
  return {auth,port:server.address().port,failure:()=>failure,
    close:async()=>{controller.abort();server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}}
}
