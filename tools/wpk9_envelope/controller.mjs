// A separate research worker reuses the generation's frozen solvers and
// history. Only its final river mixture can change. No account or dealer.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {engines as generation} from '../wpk9_pool/controller.mjs'
import {seatPlayer as calibrated} from '../wpk9_recall/controller.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1.e-6
const ok=v=>{if(!v)throw Error('invalid range stress calculation')}
export function certify(e,lower,worst,budget,weight,model){
  const {cap,high,before:b,after:a,extra}=e
  ok(cap===2&&[0,9].includes(extra)&&b.weight>=a.weight&&b.weight<=1&&a.weight>=0&&
    [b,a].every(v=>Object.values(v).every(Number.isFinite)&&
      v.stressBase+1e-6>=v.original&&v.stressAdapted+1e-6>=v.conditioned&&
      near(v.bound,Math.max(v.stressBase,v.stressAdapted))&&
      v.stress4+1e-6>=v.bound&&v.peak+1e-6>=v.stress4)&&
    near(a.original,lower-worst)&&near(weight,a.weight)&&near(a.modeled,model)&&
    b.original<=budget+1e-6&&a.bound<=budget+1e-6&&high>=a.weight&&
    (extra?b.bound>budget&&b.weight>a.weight&&near(high-a.weight,b.weight/256):
      near(high,b.weight)&&JSON.stringify(a)===JSON.stringify(b)))
}
export function engines(id,proof=false){
  ok(['origin','river1','river2'].includes(id))
  const shared=generation(id),file=k=>join(root,'versions/wpk9-v2',k)
  const env={...Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined])),
    WPK9_PREFLOP_FILE:file(shared.cfg.model),WPK9_HISTORY_FILE:file(shared.cfg.layer)}
  if(proof)env.WPK9_PROOF='1'
  const worker=new Worker({binary:join(root,'build/wpk2_envelope'),env,timeoutMs:2200})
  const tree={async request(q){
    const r=await worker.request(q)
    if(!r.skip){
      certify(r.envelope,r.lower,r.worst,r.budget,r.weight,r.model)
      ok(Boolean(r.envelope.proof)===proof)
    }
    return r
  }}
  return {...shared,tree,close(){worker.close();shared.close()}}
}
export function seatPlayer(seat,id,shared=null){
  const state=shared??engines(id),seatState=calibrated(seat,id,state)
  return {...seatState,close(){seatState.close();if(!shared)state.close()}}
}
