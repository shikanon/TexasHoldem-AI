// Local analysis of a single player's public snapshot. No dealer, platform
// client, account credentials, remote model or opponent lifecycle.
import {readFileSync} from 'node:fs'
import {createHash, randomInt} from 'node:crypto'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline'
import {join,resolve} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const version=join(root,'versions/wpk9-v2')
const manifest=()=>JSON.parse(readFileSync(join(version,'release.json'),'utf8'))
const modes=['flop_only','every_hand','fixed100']
export const rules=Array.from({length:6},(_,id)=>Object.freeze({
  sb:3,bb:6,profile:id<3?'wpk9-each-1sb':'wpk9-each-1bb',mode:modes[id%3],
  rounding:'floor',allocation:'proportional'
}))
Object.freeze(rules)
const check=(condition,message)=>{if(!condition)throw Error(message)}

export function roomOf(q){
  check(q&&typeof q==='object'&&!Array.isArray(q),'invalid decision')
  const room=rules.findIndex(r=>Object.entries(r).every(([k,v])=>v===q[k]))
  check(room>=0,'unsupported nine-player room')
  return room
}
// The protocol has one flat object and arrays of scalars. Scan JSON strings
// before discarding key order so escaped spellings of repeats are caught.
export function parseSnapshot(line){
  check(typeof line==='string'&&Buffer.byteLength(line)<=262144,'invalid line length')
  const data=JSON.parse(line)
  const tokens=/"(?:[^"\\]|\\.)*"|[{}:]/gs
  const keys=new Set()
  let previous='',objects=0
  for(const [part] of line.matchAll(tokens)){
    if(part==='{')check(++objects===1,'unexpected nested object')
    if(part===':'){
      const key=JSON.parse(previous)
      check(!keys.has(key),'duplicate decision field')
      keys.add(key)
    }
    previous=part
  }
  return snapshot(data)
}
export function snapshot(input){
  const allowed=['op','seat','button','profile','sb','bb','stack','actions','mode','allocation',
    'rounding','continuation','budget_ms','seed','iterations','board','hole']
  check(input&&typeof input==='object'&&!Array.isArray(input)&&
    Object.keys(input).every(k=>allowed.includes(k)),'unrecognized decision field')
  const q=decisionInput({op:'decide',budget_ms:2400,iterations:5408,seed:input.seed??randomInt(2**31),...input})
  check(!q.continuation||q.continuation==='blueprint','unrecognized continuation')
  check(q.iterations>=1&&q.iterations<=1000000&&q.budget_ms>0&&q.budget_ms<=2400,'invalid budget')
  roomOf(q)
  return {...q,continuation:'blueprint'}
}
export function loadRoom(id){
  check(Number.isInteger(id)&&rules[id],'expected room 0 through 5')
  const release=manifest()
  const spec=release.rooms[id]
  check(release.format==='wpk9-v2'&&spec?.id===id&&roomOf(spec)===id,'wrong room metadata')
  check(['wpk2','wpk2r','wpk2e'].includes(spec.engine)&&/^[A-Za-z0-9_-]+\.wpk$/.test(spec.file),'bad engine specification')
  const file=join(version,'models',spec.file)
  check(createHash('sha256').update(readFileSync(file)).digest('hex')===spec.sha256,'weight digest mismatch')
  return Object.freeze({id,spec:Object.freeze(spec),binary:join(root,'build',spec.engine),file})
}

// With a host, decide() rechecks the actor, legal call and raise bounds. On
// failure the caller receives a marked check or fold. Offline analyze() has
// no independent legality oracle and propagates errors instead of guessing.
export class NinePlayer {
  #worker
  #room
  constructor(id,{timeoutMs=2800}={}){
    check(Number.isInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=2800,'invalid watchdog')
    const loaded=loadRoom(id)
    this.#room=loaded
    const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
    env.WPK9_PREFLOP_FILE=loaded.file
    this.#worker=new Worker({binary:loaded.binary,timeoutMs,env})
  }
  get spec(){return this.#room.spec}
  #check(q){
    const projected=snapshot(q)
    check(roomOf(projected)===this.#room.id,'room changed, create a new worker')
    return projected
  }
  analyze(q){return this.#worker.request(this.#check(q))}
  async decide(q,legal){
    check(Number.isInteger(legal?.call)&&legal.call>=0&&legal.call<=2147483647,'expected a verified call amount')
    const start=performance.now()
    const fail=reason=>({action:legal.call?'f':'x',fallback:reason})
    try{
      const projected=this.#check(q)
      const {call,raise,min,max,pot}=legal
      const result=await this.#worker.decide(projected,{call,raise,min,max})
      if(performance.now()-start>=2800)return fail('timeout')
      if(!result.fallback&&(result.actor!==projected.seat||result.panel!==this.#room.id||
        (pot!==undefined&&result.pot!==pot)))return fail('stale reply')
      return result
    }catch(e){return fail(e.message)}
  }
  close(){this.#worker.close()}
}

async function main(args) {
  if(args.length===1&&args[0]==='--list'){
    for(let id=0;id<6;++id)console.log(JSON.stringify(loadRoom(id).spec))
    return
  }
  check(!args.length,'expected JSON lines on stdin or --list')
  const rl=createInterface({input:process.stdin,crlfDelay:Infinity})
  let player
  try{
    for await(const line of rl){
      if(!line.trim())continue
      try{
        const q=parseSnapshot(line)
        const room=roomOf(q)
        if(player?.spec.id!==room){
          player?.close()
          player=new NinePlayer(room)
        }
        const result=await player.analyze(q)
        console.log(JSON.stringify({...result,seed:q.seed,version:player.spec.file,status:player.spec.status}))
      }catch(e){
        console.log(JSON.stringify({error:e instanceof SyntaxError?'invalid JSON':e.message}))
        process.exitCode=1
      }
    }
  }finally{player?.close()}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await main(process.argv.slice(2))
