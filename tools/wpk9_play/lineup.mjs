// Practice profiles. Only real, completed hands feed the anonymous
// counters. The shadow replay of the player's seat has no history effects.
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {engine,seatAgent,selected} from '../wpk9_combined/controller.mjs'
import {loadRoom,snapshot} from '../wpk9_v2/engine.mjs'
import {arrange,contender} from './contenders.mjs'
import {engineFusion} from '../wpk9_fusion/controller.mjs'
import {player,currentMode} from '../wpk9_fusion/runtime.mjs'
import {engines as balanceEngines} from '../wpk9_balance/controller.mjs'
import {player as riverPlayer} from '../wpk9_balance/play.mjs'
import {engines as generation,seatPlayer} from '../wpk9_pool/controller.mjs'
import {populationStyle,populationSpec} from './population.mjs'
import {arrange as three,host} from '../wpk9_generations/seat.mjs'
import {seatPlayer as learned} from '../wpk9_recall/controller.mjs'
import {engines as cautious} from '../wpk9_envelope/controller.mjs'
import {experts,seatPlayer as routed} from '../wpk9_selector/controller.mjs'
import {bayesLineup} from '../wpk9_bayes/controller.mjs'
import {adaptiveLineup} from '../wpk9_bayes/adaptive_controller.mjs'
import {hybridLineup} from '../wpk9_hybrid/controller.mjs'
import {contextLineup} from '../wpk9_context/controller.mjs'
import {guardLineup} from '../wpk9_guard/controller.mjs'
import {practiceLineup} from '../wpk9_focus/practice.mjs'
import {selectiveLineup} from '../wpk9_selective/practice.mjs'
import {recalibratedLineup} from '../wpk9_recalibrated/controller.mjs'
import {offlineLineup} from '../wpk9_offline/controller.mjs'
import {fullLineup} from '../wpk9_full/controller.mjs'

const profileTables={bayes:bayesLineup,adaptive:adaptiveLineup,hybrid:hybridLineup,
  context1:()=>contextLineup({version:1}),context2:()=>contextLineup({version:2}),context3:()=>contextLineup({version:3}),
  guard4:()=>guardLineup(),response5:()=>practiceLineup('response5'),focus6:()=>practiceLineup('focus6'),
  selective7:selectiveLineup,
  recalibrated:recalibratedLineup,trained:()=>offlineLineup({guard:false}),offline:offlineLineup,fulltrain:fullLineup}
export const personal=style=>typeof style==='string'&&Object.hasOwn(profileTables,style)

export function observedLineup(style,substitute,fullDirectory){
  const choice=existsSync(new URL('../../versions/wpk9-v2/combined/policy.json',import.meta.url))?
    selected():'field'
  if(!['field','full'].includes(choice))throw Error('unknown combined model')
  const generationId=populationStyle(style)?populationSpec(style).id:null
  // The nine local members belong to this table only. A new table always
  // starts with an empty roster history, even at the same seats.
  const options=style==='fulltrain'&&fullDirectory!==undefined?{directory:fullDirectory}:undefined
  const bayes=personal(style)?profileTables[style](options):null
  const mode=generationId||bayes||['fusion','balance'].includes(style)?Array(9).fill(style):
    style==='generations'?three(substitute):style==='round'?arrange(substitute):
    style==='mixed'?[choice,'plain','heads',choice,'plain','heads',choice,'plain','heads']:
    Array(9).fill(style==='heads'?'heads':choice)
  const solver=new Map()
  const reader=new Worker({
    binary:fileURLToPath(new URL('../../build/wpk2_public',import.meta.url)),timeoutMs:1500,
    env:Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))})
  const players=bayes?.players??mode.map((k,i)=>{
    if(style==='generations'){
      const local=host(k)
      solver.set(k,local)
      return local.player(i)
    }
    if(style==='selector'){
      if(!solver.has(k))solver.set(k,experts())
      return routed(i,solver.get(k))
    }
    if(generationId){
      if(!solver.has(k))solver.set(k,style==='envelope'?cautious(generationId):generation(generationId))
      if(style==='calibrated'||style==='envelope')return learned(i,generationId,solver.get(k))
      return seatPlayer(i,generationId,solver.get(k))
    }
    if(k==='balance'){
      if(!solver.has(k))solver.set(k,balanceEngines())
      return riverPlayer(i,k,solver.get(k))
    }
    if(k==='fusion'){
      if(!solver.has(k))solver.set(k,engineFusion())
      return player(i,currentMode(),solver.get(k))
    }
    if(!solver.has(k))solver.set(k,style==='round'?contender(k):engine(k))
    const item=solver.get(k)
    return item.fixed?item:seatAgent(i,item)
  })
  let hands=0,lastProfiles
  return {
    spec:{file:generationId??(['round','generations'].includes(style)?mode[0]:style==='balance'?'balance-'+currentMode():
      style==='fusion'?currentMode():loadRoom(0).spec.file),status:'research'},
    style,mode,
    get observed(){return hands},
    learning:bayes?.status?()=>bayes.status():undefined,
    profiles:bayes?()=>(lastProfiles??=bayes.profiles(0)):undefined,
    decide(q,legal){return players[q.seat].decide(snapshot(q),legal)},
    async complete({button,stack,actions},hand){
      if(hand!==hands+1)throw Error('invalid completed hand')
      const facts=await reader.request({op:'complete',button,stack,actions})
      if(bayes){
        bayes.complete({...facts,sequence:hand})
        lastProfiles=undefined
      }
      else for(const player of players)player.observe?.({...facts,sequence:hand})
      hands=hand
    },
    close(){
      reader.close()
      if(bayes)bayes.close()
      else for(const p of players)if(!p.fixed)p.close()
      for(const w of solver.values())w.close()
    }
  }
}
