import {main} from '../wpk9_session/cli.mjs'
import {seatAgent} from '../wpk9_combined/controller.mjs'
import {engine} from './agent.mjs'

await main(seat=>{
  const w=engine(),a=seatAgent(seat,w)
  return {observe:a.observe,stats:a.stats,
    async analyze(q){
      const {action,actions,prob,route,known,limited,iterations}=await a.analyze(q)
      return {mode:'joint',action,actions,prob,route,known,limited,iterations}
    },
    close(){a.close();w.close()}
  }
})
