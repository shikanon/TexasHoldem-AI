// Local, sequential, single-seat analysis. Accept only complete public
// histories for past hands and the currently visible state for decisions.
import {fileURLToPath,pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline'
import {resolve} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {snapshot,roomOf} from '../wpk9_v2/engine.mjs'
import {engines,tracker} from './controller.mjs'

const check=(v,msg)=>{if(!v)throw Error(msg)}
const exact=(q,keys)=>check(keys.length===Object.keys(q).length&&keys.every(k=>Object.hasOwn(q,k)),
                            'unexpected or missing field')
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function parse(line){
  check(Buffer.byteLength(line)<=262144,'input too long')
  const q=JSON.parse(line)
  const seen=new Set()
  let objects=0,previous=''
  for(const [token] of line.matchAll(/"(?:[^"\\]|\\.)*"|[{}:]/gs)){
    if(token==='{')check(++objects===1,'nested object')
    if(token===':'){
      const k=JSON.parse(previous)
      check(!seen.has(k),'duplicate field')
      seen.add(k)
    }
    previous=token
  }
  return q
}

function singleRival(seat){
  const pair=engines()
  const agent=tracker(seat,pair.extra)
  return {
    observe:agent.observe,stats:agent.stats,
    async analyze(x,hand){
      const base=await pair.primary.analyze(x)
      const advice=await agent.decide({q:x,base,sequence:hand})
      return {action:advice.action,prob:advice.prob,actions:base.actions,
        baseAction:base.action,baseProb:base.prob,adapted:advice.adapted,
        opponent:advice.opponent,reason:advice.reason,limited:base.limited,fallback:advice.fallback}
    },
    close(){agent.close();pair.close()}
  }
}

export class Session {
  #seat
  #reader
  #agent
  #closed=false
  #busy=false
  #next=1
  #last
  constructor(seat,makeAgent=singleRival){
    check(Number.isInteger(seat)&&seat>=0&&seat<=8,'seat must be 0..8')
    this.#seat=seat
    this.#agent=makeAgent(seat)
    this.#reader=new Worker({
      binary:fileURLToPath(new URL('../../build/wpk2_public',import.meta.url)),timeoutMs:1000,
      env:Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))})
  }
  get stats(){return this.#agent.stats()}
  #prefix(q){
    const old=this.#last
    if(!old)return
    check(q.button===old.button&&same(q.stack,old.stack)&&Array.isArray(q.actions)&&
      same(old.actions,q.actions.slice(0,old.actions.length)),'changed public action history')
    if(q.op==='decide')check(q.hole===old.hole&&q.board.startsWith(old.board),'changed cards')
  }
  async accept(input){
    check(!this.#closed&&!this.#busy,'need one active session and one decision at a time')
    check(input&&typeof input==='object'&&!Array.isArray(input)&&input.hand===this.#next,'unexpected hand number')
    const {hand,...q}=structuredClone(input)
    this.#busy=true
    try{
      if(q.op==='complete'){
        exact(q,['op','button','actions','stack'])
        this.#prefix(q)
        const publicHand=await this.#reader.request(q)
        this.#agent.observe({...publicHand,sequence:hand})
        this.#last=undefined
        this.#next++
        return {hand,completed:true}
      }
      check(q.op==='decide'&&q.seat===this.#seat,'unknown operation or switched seat')
      const x=snapshot(q)
      check(roomOf(x)===0&&x.budget_ms===2400&&x.iterations===5408,'expected standard room 0 limits')
      this.#prefix(x)
      const start=performance.now()
      const advice=await this.#agent.analyze(x,hand)
      const elapsed=performance.now()-start
      check(elapsed<2800,'total decision timeout')
      this.#last=x
      return {hand,seat:this.#seat,seed:x.seed,historyHands:hand-1,...advice,elapsed_ms:elapsed}
    }finally{this.#busy=false}
  }
  close(){
    this.#closed=true
    this.#agent.close()
    this.#reader.close()
    this.#last=undefined
  }
}

export async function main(makeAgent=singleRival){
  const rl=createInterface({input:process.stdin,crlfDelay:Infinity})
  let session
  try{
    for await(const line of rl){
      if(!line.trim())continue
      const q=parse(line)
      if(q.op==='start'){
        exact(q,['op','seat'])
        session?.close()
        session=new Session(q.seat,makeAgent)
        console.log(JSON.stringify({started:true,seat:q.seat}))
      }else{
        check(session,'expected start')
        console.log(JSON.stringify(await session.accept(q)))
      }
    }
  }catch(e){
    console.log(JSON.stringify({error:e instanceof SyntaxError?'invalid JSON':e.message}))
    process.exitCode=1
  }finally{session?.close()}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await main()
