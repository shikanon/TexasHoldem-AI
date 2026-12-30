// Ark's standard pay-per-token API only. Nothing in the experiment config
// controls the destination, credential source or transport executable.
import {execFileSync,spawn} from 'node:child_process'
import {check} from '../wpk9/config.mjs'

export const models=Object.freeze({
  deepseek:'deepseek-v4-1-flash-261214',
  kimi:'kimi-k3-2-flash-261221'
})
export const endpoint='https://ark.cn-beijing.volces.com/api/v3/chat/completions'
export function credential(){
  let key=process.env.ARK_API_KEY?.trim()
  if(!key&&process.platform==='darwin'){
    try{
      key=execFileSync('/usr/bin/security',['find-generic-password','-s','WPK9.Volcengine.ARK','-a','wpk9','-w'],
        {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:15000}).trim()
    }catch{}
  }
  check(typeof key==='string'&&/^[a-zA-Z0-9._~-]{12,512}$/.test(key),'set ARK_API_KEY or configure the WPK9 macOS Keychain item')
  return key
}

export function requestBody(model,body,tokens) {
  check(Object.values(models).includes(model)&&body.model===model,'unexpected model')
  check(body.messages?.length===2&&body.messages[0].role==='system'&&body.messages[1].role==='user'&&
    body.messages.every(m=>typeof m.content==='string'),'unexpected role')
  const {name,schema}=body.response_format?.json_schema??{}
  const input=JSON.parse(body.messages[1].content)
  check(name==='move'&&Array.isArray(input.legal)&&input.legal.length>0&&
    input.legal.every(a=>/^(call|fold|check|raise_\d+)$/.test(a))&&
    JSON.stringify(input.legal)===JSON.stringify(schema?.properties?.id?.enum),'unexpected move menu')
  const system=body.messages[0].content+' Use exactly this JSON shape {"id":"<one verbatim string from legal>"}. '+
    'raise_N means raise to N chips on this street. No other fields, explanations, or markdown.'
  const data={model,thinking:{type:'disabled'},stream:false,max_tokens:tokens,
    messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]}
  check(Buffer.byteLength(JSON.stringify(data))<=8192,'Ark prompt limit')
  return data
}

// Use system curl to respect this host's HTTPS proxy. Credentials and the
// synthetic decision go only through stdin, never argv, disk or diagnostics.
export function transport(key){
  return (data,timeoutMs,signal)=>new Promise((resolve,reject)=>{
    check(Object.values(models).includes(data.model)&&/^[a-zA-Z0-9._~-]{12,512}$/.test(key),'bad Ark request')
    const args=['-q','--silent','--proto','=https','--max-time',String(timeoutMs/1000),
      '--max-filesize','65536','--header','Content-Type: application/json',
      '--write-out','\n%{http_code}','--config','-',endpoint]
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
      /^(https?_proxy|no_proxy|all_proxy|SSL_CERT_FILE|SSL_CERT_DIR|HOME|PATH)$/i.test(k)))
    const proc=spawn('/usr/bin/curl',args,{stdio:['pipe','pipe','ignore'],env,signal})
    let raw=''
    proc.on('error',()=>reject(Error('transport')))
    proc.stdin.on('error',()=>reject(Error('transport')))
    proc.stdout.on('data',b=>{
      raw+=b.toString('latin1')
      if(raw.length>65540)proc.kill()
    })
    proc.on('close',code=>{
      if(code!==0)return reject(Error(code===28?'timeout':'transport'))
      try{
        const status=Number(raw.slice(-3))
        const result=JSON.parse(Buffer.from(raw.slice(0,-4),'latin1').toString('utf8'))
        if(status!==200){
          if(result.error?.code==='ModelNotOpen'&&status!==404)return reject(Error('http_'+status))
          const known=['ModelNotOpen','InvalidEndpointOrModel.NotFound','AuthenticationError',
            'InvalidParameter','AccountOverdue','InsufficientBalance','RateLimitExceeded']
          return reject(Error(known.includes(result.error?.code)?result.error.code:'http_'+status))
        }
        const choice=result.choices?.[0],usage=result.usage
        if(result.model!==data.model)return reject(Error('model_mismatch'))
        if(choice?.finish_reason!=='stop'||typeof choice.message?.content!=='string')return reject(Error('incomplete'))
        if(![usage?.prompt_tokens,usage?.completion_tokens].every(n=>Number.isSafeInteger(n)&&n>=0)||
          usage.completion_tokens>data.max_tokens)return reject(Error('missing_usage'))
        // Never expose hidden reasoning, IDs or provider-specific metadata.
        resolve({content:choice.message.content,prompt_tokens:usage.prompt_tokens,completion_tokens:usage.completion_tokens})
      }catch{reject(Error('bad_response'))}
    })
    proc.stdin.end('header = '+JSON.stringify('Authorization: Bearer '+key)+'\n'+
      'data-binary = '+JSON.stringify(JSON.stringify(data))+'\n')
  })
}
