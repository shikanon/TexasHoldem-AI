// Offline, opt-in Qwen opponent. This program owns only its child process.
// The experiment has one local inference slot and no provider credentials.
import {createServer} from 'node:net'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream,mkdirSync,openSync,closeSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {root,read,check,freeze,hashFile} from '../wpk9/config.mjs'

const [name,assets='.local/wpk9-llm']=process.argv.slice(2)
check(name,'local_llm.mjs RUN_DIR [MODEL_DIR]')
const dir=resolve(name),store=resolve(assets)
const conf=join(root,'versions/wpk9-v2/config/qwen.json')
const c=read(conf)
const port=18979,host='127.0.0.1',address='http://'+host+':'+port
check(c.llm.endpoint===address+'/v1/chat/completions'&&c.llm.maxUsd===0&&!c.llm.keyEnv&&
  c.llm.maxCalls<=17000&&c.phase==='pilot'&&c.jobs===1,'unexpected LLM settings')
const file=join(store,'qwen2.5-0.5b-instruct-q4_k_m.gguf')
const server=join(store,'llama-b13792/llama-server')
const digest=createHash('sha256')
for await(const chunk of createReadStream(file))digest.update(chunk)
const model=digest.digest('hex')
check(model==='74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db','unexpected Qwen weights')
const binary=hashFile(server)
check(binary==='b98ac18a32c1f421253cdf26b304884469a9f40f585d1bab8579544ca3a3108f','unexpected llama-server')
await new Promise((ok,fail)=>{
  const s=createServer()
  s.once('error',fail)
  s.listen(port,host,()=>s.close(err=>err?fail(err):ok()))
})
mkdirSync(dir,{recursive:true})
const flags=['-a','qwen-local','--host',host,'--port',String(port),'-c','4096','-np','1','-t','4','--no-webui','--offline']
const env={...Object.fromEntries(['HOME','PATH','TMPDIR','LANG','TRAINER_DIR'].map(k=>[k,process.env[k]])),
  NO_PROXY:'localhost,127.0.0.1'}
const profile={model,binary,flags,config:hashFile(conf),transport:'loopback'}
freeze(join(dir,'corpus.json'),profile)
const fd=openSync(join(dir,'server.log'),'a',0o600)
const child=spawn(server,['-m',file,...flags],{cwd:root,env,stdio:['ignore',fd,fd]})
closeSync(fd)
let ended=false,started=false
const closed=new Promise(ok=>{
  function close(){ended=true;ok()}
  child.once('exit',close)
  child.once('error',close)
})
try{
  for(let i=0;i<120&&!ended;i++){
    try{
      const r=await fetch(address+'/v1/models',{signal:AbortSignal.timeout(1000)})
      if(r.ok&&(await r.json()).data.some(x=>x.id===c.llm.model)){
        started=true
        break
      }
    }catch{}
    await delay(500)
  }
  check(started&&!ended,'local model failed to start')
  const lab=spawn(process.execPath,['tools/wpk9.mjs','run',dir,conf],{cwd:root,env,stdio:'inherit'})
  const code=await new Promise((ok,fail)=>{
    lab.once('error',fail)
    lab.once('exit',ok)
    closed.then(()=>{if(lab.exitCode===null&&!lab.signalCode)lab.kill('SIGTERM')})
  })
  check(code===0&&!ended,'local inference interrupted')
}finally{
  if(!ended)child.kill('SIGTERM')
  const timer=setTimeout(()=>{if(!ended)child.kill('SIGKILL')},5000)
  await closed
  clearTimeout(timer)
}
console.log('PASS local-only server stopped',read(join(dir,'usage.json')))

