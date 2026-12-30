// Jointly fitted behavior and history, evaluated with exactly the same
// observer and search as the field pilot. No table-value substitution.
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Worker} from '../wepoker9_worker.mjs'
import {seatAgent,engine as primary} from '../wpk9_combined/controller.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const folder=join(root,'versions/wpk9-v2/joint')
const hash=name=>createHash('sha256').update(readFileSync(name)).digest('hex')
export function engine(aware=true){
  const mode=aware?'field':'plain'
  const spec=JSON.parse(readFileSync(join(folder,'fit.json'),'utf8'))
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=join(folder,'joint.wpk')
  env.WPK9_HISTORY_FILE=join(folder,'history.wph')
  env.WPK9_ADAPT=JSON.stringify(aware?[850,850,false]:[0,0,false])
  if(spec.format!=='wpk2-joint-1'||hash(env.WPK9_PREFLOP_FILE)!==spec.artifacts['joint.wpk']||
    hash(env.WPK9_HISTORY_FILE)!==spec.artifacts['history.wph'])throw Error('unexpected joint weights')
  const worker=new Worker({binary:join(root,'build/wpk2_combined'),env,timeoutMs:2700})
  return {mode,request:q=>worker.request(q),close:()=>worker.close()}
}

export function players(){
  const solvers={plain:primary('plain'),history:primary('field'),jointStatic:engine(false),joint:engine()}
  let active
  return {
    primary:{async decide(q,legal){
      if(!active)throw Error('no active player')
      return active.decide(q,legal)
    }},
    session(id,seat){
      if(active||!Object.hasOwn(solvers,id))throw Error('unknown player or overlapping sessions')
      const a=seatAgent(seat,solvers[id])
      active=a
      let next=1
      return {
        observe(receipt){a.observe(receipt);next++},
        stats:a.stats,
        async decide({q,base,sequence}){
          if(a!==active||seat!==q.seat||base.actor!==seat||sequence!==next)throw Error('unsynchronized player')
          return {action:base.action}
        },
        close(){active=null;a.close()}
      }
    },
    close(){active?.close();for(const app of Object.values(solvers))app.close()}
  }
}
