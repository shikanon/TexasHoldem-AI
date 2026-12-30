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

export function observedLineup(style,substitute){
  const choice=existsSync(new URL('../../versions/wpk9-v2/combined/policy.json',import.meta.url))?
    selected():'field'
  if(!['field','full'].includes(choice))throw Error('unknown combined model')
  const generationId=populationStyle(style)?populationSpec(style).id:null
  const mode=generationId||['fusion','balance'].includes(style)?Array(9).fill(style):
    style==='generations'?three(substitute):style==='round'?arrange(substitute):
    style==='mixed'?[choice,'plain','heads',choice,'plain','heads',choice,'plain','heads']:
    Array(9).fill(style==='heads'?'heads':choice)
  const solver=new Map()
  const reader=new Worker({
    binary:fileURLToPath(new URL('../../build/wpk2_public',import.meta.url)),timeoutMs:1500,
    env:Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))})
  const players=mode.map((k,i)=>{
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
  let hands=0
  return {
    spec:{file:generationId??(['round','generations'].includes(style)?mode[0]:style==='balance'?'balance-'+currentMode():
      style==='fusion'?currentMode():loadRoom(0).spec.file),status:'research'},
    style,mode,
    get observed(){return hands},
    decide(q,legal){return players[q.seat].decide(snapshot(q),legal)},
    async complete({button,stack,actions},hand){
      if(hand!==hands+1)throw Error('invalid completed hand')
      const facts=await reader.request({op:'complete',button,stack,actions})
      for(const player of players)player.observe?.({...facts,sequence:hand})
      hands=hand
    },
    close(){
      reader.close()
      for(const p of players)if(!p.fixed)p.close()
      for(const w of solver.values())w.close()
    }
  }
}
