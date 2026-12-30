// A separate research engine. The sealed workers and default table never use it.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root} from '../wpk9/config.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {assets} from '../wpk9_combined/controller.mjs'
import {currentMode,player} from '../wpk9_fusion/runtime.mjs'
import {main} from '../wpk9_session/cli.mjs'

export function retry(variant='combined'){
  const clean=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  const dir=join(root,'versions/wpk9-v2')
  const env={...clean,WPK9_PREFLOP_FILE:loadRoom(0).file}
  if(variant==='combined'){
    env.WPK9_HISTORY_FILE=join(dir,'history/history.wph')
    env.WPK9_TABLE_FILE=join(dir,'table/table.wpt')
    env.WPK9_TABLE_PRICING=JSON.stringify(assets('full').pricing)
  }else if(!['original','static'].includes(variant))throw Error('unknown sampler')
  const file={combined:'wpk2_retry_fusion',static:'wpk2_retry',original:'wpk2e'}[variant]
  return new Worker({binary:join(root,'build',file),env,timeoutMs:2630})
}
export function experimental(k){
  const solver=retry()
  try{
    const seat=player(k,currentMode(),solver)
    return {...seat,async analyze(q){
      const v=await seat.analyze(q)
      return {...v,mode:'retry-'+v.mode}
    },close(){seat.close();solver.close()}}
  }catch(e){solver.close();throw e}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await main(experimental)
