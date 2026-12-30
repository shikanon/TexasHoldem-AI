// Independent research entry point. Reuse the same view and legal action
// handling. No change to the frozen candidate or the production registry.
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {root,check} from '../wpk9/config.mjs'
import {parseSnapshot,roomOf,loadRoom} from '../wpk9_v2/engine.mjs'
import {verify} from './catalog.mjs'

const catalog=verify()
const io=createInterface({input:process.stdin,crlfDelay:Infinity})
let worker,current
try{
  for await(const line of io){
    if(!line.trim())continue
    try{
      const view=parseSnapshot(line)
      const room=roomOf(view)
      if(current?.id!==room){
        worker?.close()
        current=loadRoom(room)
        const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
        env.WPK9_PREFLOP_FILE=current.file
        worker=new Worker({binary:join(root,'build/wpk2_precise'),env,timeoutMs:2800})
      }
      const answer=await worker.request(view)
      check(answer.panel===room&&answer.actor===view.seat&&answer.refinement?.source==='wpk2_precision'&&
        (!answer.integrated||answer.integrated.table===catalog.stamp),'wrong precision reply')
      console.log(JSON.stringify({...answer,seed:view.seed,weights:current.spec.file,status:'research'}))
    }catch(error){
      console.log(JSON.stringify({error:error instanceof SyntaxError?'invalid JSON':error.message}))
      process.exitCode=1
    }
  }
}finally{worker?.close()}
