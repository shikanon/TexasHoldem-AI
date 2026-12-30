// A separate research option. Does not participate in default selection.
import {fileURLToPath,pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {memory} from '../wpk9_fusion/controller.mjs'
import {balancedSeat,engines} from './controller.mjs'
import {Session,main} from '../wpk9_session/cli.mjs'
let first=true
function warm(){
  if(!first)return
  const path=fileURLToPath(new URL('../../build/wpk2_memory',import.meta.url))
  execFileSync(path,[],{env:{},stdio:'ignore',timeout:2500})
  first=false
}
export function player(seat,mode='balance',shared=null){
  warm()
  const solver=shared??engines(),reader=memory()
  const a=balancedSeat(seat,solver,reader,mode,currentMode())
  return {decide:a.decide,observe:a.observe,stats:a.stats,
    async analyze(q){
      const {action,actions,prob,initial,known,limited,route,iterations,fusion,
        balance,priorAction,balanceSkip,fallback}=await a.analyze(q)
      return {mode,action,actions,prob,initial,known,limited,route,iterations,
        fusion,balance,priorAction,balanceSkip,fallback}
    },
    close(){
      a.close();reader.close()
      if(!shared)solver.close()
    }
  }
}
export class BalanceSession extends Session{
  constructor(seat,mode='balance'){super(seat,k=>player(k,mode))}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await main(player)

