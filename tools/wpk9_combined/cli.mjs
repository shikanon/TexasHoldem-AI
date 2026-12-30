// Public JSONL sessions use exactly the same parser and completion checks
// as the separate heads-up observation experiment.
import {main,Session} from '../wpk9_session/cli.mjs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {engine,seatAgent,selected} from './controller.mjs'

function makeAgent(seat,mode=selected()){
  const worker=engine(mode),agent=seatAgent(seat,worker)
  return {
    observe:agent.observe,stats:agent.stats,
    async analyze(q){
      const {action,actions,prob,initial,route,known,limited,iterations}=await agent.analyze(q)
      return {mode,action,actions,prob,initial,route,known,limited,iterations}
    },
    close(){agent.close();worker.close()}
  }
}
export class FullTable extends Session{
  constructor(seat,mode=selected()){super(seat,k=>makeAgent(k,mode))}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await main(makeAgent)
