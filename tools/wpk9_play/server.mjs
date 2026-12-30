import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {spawn} from 'node:child_process'
import {Practice} from './match.mjs'
import {limit} from './notebook.mjs'

const check=(v,msg)=>{if(!v)throw Error(msg)}
const host='127.0.0.1'
const ttl=60*60*1000
const files={'index.html':'text/html','style.css':'text/css','app.mjs':'text/javascript'}
async function decode(req,max=512){
  const parts=[]
  let n=0
  for await(const chunk of req){
    n+=chunk.length
    check(n<=max,'request too long')
    parts.push(chunk)
  }
  const raw=Buffer.concat(parts).toString('utf8')
  const object=JSON.parse(raw)
  check(JSON.stringify(object)===raw,'expected one compact command')
  return object
}
export async function serve(){
  const assets=new Map(Object.keys(files).map(k=>[k,readFileSync(join(import.meta.dirname,k))]))
  const prefix='/'+randomBytes(24).toString('hex')+'/'
  const game=new Practice()
  await game.startDefault()
  let port,watch,closing=false
  const close=()=>{
    if(closing)return
    closing=true
    clearTimeout(watch)
    game.close()
    server.close()
  }
  const renew=()=>{clearTimeout(watch);watch=setTimeout(close,ttl);watch.unref()}
  const server=createServer({maxHeaderSize:8192,requestTimeout:5000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('X-Frame-Options','DENY')
    const send=(code,obj,type='application/json')=>{
      res.writeHead(code,{'Content-Type':type+'; charset=utf-8'})
      res.end(Buffer.isBuffer(obj)?obj:JSON.stringify(obj))
    }
    const here=host+':'+port
    if(closing||req.headers.host!==here||req.socket.remoteAddress!==host||
      !req.url.startsWith(prefix)||req.headers['sec-fetch-site']==='cross-site')return send(404,{error:'missing'})
    const name=req.url.slice(prefix.length)||'index.html'
    if(req.method==='GET'&&assets.has(name)){
      renew()
      return send(200,assets.get(name),files[name])
    }
    if(req.headers['x-wpk9-practice']!=='1')return send(403,{error:'private'})
    try{
      if(req.method==='GET'&&name==='state'){
        renew()
        return send(200,game.read())
      }
      if(req.method==='GET'&&name==='notebook'){
        renew()
        return send(200,game.notebook())
      }
      if(req.method==='GET'&&/^history\/[1-9][0-9]{0,6}$/.test(name)){
        renew()
        return send(200,game.history(+name.slice(8)))
      }
      if(req.method!=='POST'||!['move','resume'].includes(name)||req.headers.origin!=='http://'+here||
        req.headers['content-type']!=='application/json')return send(403,{error:'private'})
      if(name==='resume'){
        const q=await decode(req,limit)
        renew()
        return send(200,await game.resume(q))
      }
      const q=await decode(req)
      renew()
      if(q.op==='stop'&&Object.keys(q).length===2&&q.revision===game.read().revision){
        send(200,{stopped:true})
        close()
        return
      }
      send(200,await game.accept(q))
    }catch{
      send(409,{error:'invalid_or_expired'})
    }
  })
  try{
    await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,host,ok)})
  }catch(e){game.close();throw e}
  port=server.address().port
  renew()
  return {url:'http://'+host+':'+port+prefix,close}
}
async function example(){
  const game=new Practice()
  try{
    const start=await game.startDefault()
    check(start.style===start.selection.style&&start.room===0&&start.depth===100,'practice default changed')
    const end=await game.accept({op:'watch',revision:start.revision})
    check(end.done&&!end.final.invalid&&!end.final.first&&end.final.actual.net[0]===end.final.shadow.net,
          'automatic replay failed')
    console.log('PASS practice replay',end.final.timing.decisions,'decisions',start.style,start.status)
  }finally{game.close()}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [arg]=process.argv.slice(2)
  if(arg==='--check')await example()
  else{
    check(!arg||arg==='--open','node tools/wpk9_play/server.mjs [--open | --check]')
    const {url,close}=await serve()
    console.log('九人同牌挑战 · 仅本机\n'+url+'\n按 Ctrl+C 结束，闲置 60 分钟自动关闭。')
    for(const s of ['SIGINT','SIGTERM'])process.once(s,close)
    if(arg==='--open'&&process.platform==='darwin'){
      const p=spawn('/usr/bin/open',[url],{stdio:'ignore'})
      p.on('error',()=>console.log('请手动打开上面的网址'))
      p.unref()
    }
  }
}
