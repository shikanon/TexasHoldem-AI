// A single local Trainer table. The optional delay is confined to this
// synthetic example. No execution delay is added by the planner itself.
import { setTimeout as delay } from 'node:timers/promises'
import { openMatches } from './wepoker9_match.mjs'
import { styleAction } from './wepoker9_league.mjs'
import { Worker } from './wepoker9_worker.mjs'
import { BookWorker } from './wepoker9_book.mjs'
import { Ponder } from './wepoker9_ponder.mjs'

export async function table(dir, input={}) {
  const {book,think_ms=null,rotation=0,continuation='multiway',...room}=input
  if (!['multiway','research'].includes(continuation) ||
      (book!==undefined && typeof book!=='string' && !(Array.isArray(book) && book.length>0 &&
        book.length<=128 && Array.from(book).every(f=>typeof f==='string'))) ||
      (think_ms!==null && (!Number.isInteger(think_ms) || think_ms<0 || think_ms>9000)) ||
      Object.keys(room).some(k=>!['seed','hands','ante','mode','depth_bb','budget_ms','iterations'].includes(k)))
    throw Error('invalid table settings')
  const workers=new Worker()
  const lookup=book ? new BookWorker(book) : undefined
  const ponder=new Ponder()
  const lineup=['tight','station',null,'pressure','regular','station','tight','regular','pressure']
  const opponent=(view,local,random)=>styleAction(lineup[view.seats[view.actor].player],view,local,random)
  const planner={
    async beforeOpponent(hand,options) {
      if (think_ms===null) return
      if (ponder.start(hand,options)>0 && think_ms) await delay(think_ms)
    },
    async decide(hand,q) {
      if (lookup && q.board==='') {
        const cached=lookup.lookup(q,hand.turn(q).legal)
        if (cached) {
          ponder.cancel()
          return cached
        }
      }
      return ponder.decide(hand,q)
    },
    cancel() { ponder.cancel() }
  }
  try {
    const {run,config,fees}=await openMatches(dir,{ante:3,mode:'flop_only',iterations:32,budget_ms:900,
      continuation,...room},workers,{domain:'wpk9-table-v3',opponent,planner})
    const result=await run(rotation,continuation)
    return {schema:'wpk9-offline-table-v3',config,fees,insurance:'excluded',rotation,hero_seat:(2+rotation)%9,
      lineup_by_id:lineup,think_ms,book:lookup?.stats,ponder:ponder.stats,result}
  } finally {
    lookup?.close()
    ponder.close()
    workers.close()
  }
}

if (import.meta.main) {
  if (!process.argv[2] || process.argv.length>4) throw Error('expected TRAINER_DIR [configJSON]')
  console.log(JSON.stringify(await table(process.argv[2],JSON.parse(process.argv[3]??'{}')),null,2))
}
