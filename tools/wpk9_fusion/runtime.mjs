// The optional seat-aware implementation for offline replays and practice.
import {readFileSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {engineFusion,memory,fusedSeat,policies} from './controller.mjs'
import {main,Session} from '../wpk9_session/cli.mjs'
import {resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

// On a newly extracted Mac build, the OS may spend more than the
// per-update 250 ms budget validating the executable on first launch.
// Resolve that cost at table creation, once per host, with no observations.
let started=false
function startReader(){
  if(!started){
    const path=fileURLToPath(new URL('../../build/wpk2_memory',import.meta.url))
    execFileSync(path,[],{env:{},stdio:'ignore',timeout:2500})
    started=true
  }
  return memory()
}

export function currentMode(){
  const f=new URL('../../versions/wpk9-v2/fusion/protocol.json',import.meta.url)
  if(!existsSync(f))return 'balanced'
  const p=JSON.parse(readFileSync(f,'utf8'))
  if(p.format!=='wpk2-fusion-final-1'||!policies.includes(p.mode))throw Error('invalid fusion mode')
  return p.mode
}
export function player(seat,mode=currentMode(),shared=null){
  const solver=shared??engineFusion(),reader=startReader()
  const a=fusedSeat(seat,solver,reader,mode)
  return {decide:a.decide,observe:a.observe,stats:a.stats,
    async analyze(q){
      const {action,actions,prob,initial,known,limited,route,iterations,fusion}=await a.analyze(q)
      return {mode,action,actions,prob,initial,known,limited,route,iterations,fusion}
    },
    close(){
      a.close();reader.close()
      if(!shared)solver.close()
    }
  }
}
export class FusionSession extends Session{
  constructor(seat,mode=currentMode()){super(seat,k=>player(k,mode))}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await main(player)
