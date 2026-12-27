// Privileged test rig. Only the browser receives the Trainer viewer's projection.
// The solver process receives neither this server's URL nor a browser handle.
import {createServer} from 'node:http'
import {randomBytes,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join,resolve,extname} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {createTable} from './room/index.mjs'

const ui=fileURLToPath(new URL('./ui/',import.meta.url))
export const trainerDefault=process.env.TRAINER_DIR??resolve(process.env.HOME,'Documents/TexasHoldem-Trainer')
export const fileHash=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
export function trainerHash(dir) {
  return createHash('sha256').update(['package-lock.json','src/play/engine.ts','src/play/decision.ts',
    'src/play/tournament.ts','src/friends/Room.tsx','src/friends/model.ts','src/friends/friends.css',
    'src/shared.tsx','src/parts.tsx','src/base.css','src/shell.css','src/poker.ts',
    'server/friends/room.ts','server/friends/hand.ts'].map(f=>fileHash(join(dir,f))).join('|')).digest('hex')
}

async function bundle(dir) {
  const modules=join(dir,'node_modules')
  const {build}=await import(pathToFileURL(join(modules,'vite/dist/node/index.js')))
  const {default:react}=await import(pathToFileURL(join(modules,'@vitejs/plugin-react/dist/index.js')))
  const result=await build({
    root:ui,configFile:false,envFile:false,publicDir:false,base:'./',logLevel:'error',
    plugins:[react()],build:{write:false,minify:false,reportCompressedSize:false},
    resolve:{alias:{'@trainer':join(dir,'src'),react:join(modules,'react'),'react-dom':join(modules,'react-dom')}}
  })
  const assets=new Map()
  for(const o of result.output) assets.set(o.fileName,o.code??o.source)
  if(!assets.has('index.html'))throw Error('No UI build')
  return assets
}
const types={'.js':'text/javascript','.html':'text/html; charset=UTF-8','.css':'text/css'}
export async function host(cfg) {
  const dir=resolve(cfg.trainerDir??trainerDefault)
  const assets=await bundle(dir)
  const hash=trainerHash(dir)
  if(cfg.driver==='macos')assets.set('index.html',String(assets.get('index.html')).replace('<html ','<html data-mac="true" '))
  if(cfg.theme==='four')assets.set('index.html',String(assets.get('index.html')).replace('<html ','<html data-four="true" '))
  const table=await createTable({...cfg,trainerDir:dir})
  const clients=new Set()
  const prefix='/training/'+randomBytes(16).toString('hex')+'/'
  let origin,closed=false,paint=0,acked=-1,packet=null,pending=null,stopped=false,playing=false
  const errors=[]
  function update(){
    const r=table.view()
    // No truth, deck, hidden cards or next player policy on the page.
    packet='data: '+JSON.stringify({r,paint:++paint,mode:cfg.mode??'native'})+'\n\n'
    for(const c of clients)c.write(packet)
  }
  function stop(reason){
    stopped=true
    errors.push(reason)
    if(pending)pending.fail(Error(reason))
  }
  const server=createServer(async(req,res)=>{
    const reply=(status,body='')=>{res.writeHead(status);res.end(body)}
    const {url,headers,method}=req
    if(closed||headers.host!==origin.slice(7)||!url.startsWith(prefix)) return reply(403)
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Referrer-Policy','no-referrer')
    const name=url.slice(prefix.length).split('?')[0]||'index.html'
    if(method==='GET'){
      if(name==='events'){
        if(clients.size || stopped)return reply(409)
        res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'})
        clients.add(res)
        res.on('close',()=>{clients.delete(res);if(!closed)stop('viewer disconnected')})
        if(packet)res.write(packet)
        return
      }
      if(!assets.has(name))return reply(404)
      res.setHeader('Content-Type',types[extname(name)]??'application/octet-stream')
      return reply(200,assets.get(name))
    }
    if(method!=='POST'||headers.origin!==origin||stopped)return reply(403)
    try {
      let data=''
      for await (const chunk of req){data+=chunk;if(data.length>512)throw Error('oversized post')}
      if(name==='stop'){stop('UI revoked');return reply(204)}
      if(name==='paint'){
        const i=Number(data)
        if(Number.isInteger(i)&&i===paint){
          acked=i
          if(pending&&acked>=pending.target)pending.done()
        }
        return reply(204)
      }
      if(name!=='play'||playing||headers['content-type']!=='application/json')return reply(403)
      playing=true
      try{await table.play(JSON.parse(data)); update()}finally{playing=false}
      return reply(204)
    } catch(e){stop(e.message);return reply(409)}
  })
  try{
    await new Promise((yes,no)=>server.once('error',no).listen(0,'127.0.0.1',yes))
  }catch(e){table.close();throw e}
  origin='http://127.0.0.1:'+server.address().port
  function waitForPaint(target=paint,ms=3000){
    if(stopped)throw Error('room halted: '+errors[0])
    if(acked>=target)return Promise.resolve()
    if(pending)throw Error('already waiting')
    return new Promise((done,fail)=>{
      const timer=setTimeout(()=>stop('frame acknowledgement timeout'),ms)
      function finish(cb,arg){clearTimeout(timer);pending=null;cb(arg)}
      pending={target,done:()=>finish(done),fail:e=>finish(fail,e)}
    })
  }
  return {
    url:origin+prefix+'#/friends',hash,
    get stopped(){return stopped},get paint(){return paint},get reason(){return errors[0]},
    async start(){if(stopped)throw Error(errors[0]);await table.start();update()},
    async bot(){if(stopped)throw Error(errors[0]);await table.bot();update()},
    waitForPaint,
    truth:()=>table.truth(),receipt:()=>table.receipt(),
    close(){
      closed=true;stopped=true
      pending?.fail(Error('closed'))
      for (const res of clients)res.end()
      server.closeAllConnections()
      server.close()
      table.close()
    }
  }
}
