// Feed the sequential public interface the same observed history as the
// Trainer study. Past hands provide actions and stacks only. The scorer
// reconstructs a private hand separately, only for that seat's own turn.
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {Worker} from '../wepoker9_worker.mjs'
import {pack} from '../wpk9_v2/runouts.mjs'
import {blocks} from '../wpk9/run.mjs'
import {root,read,check,sha} from '../wpk9/config.mjs'
import {rules} from '../wpk9_v2/engine.mjs'
import {Session} from './cli.mjs'
function seed(c,b,hand,seat,street,n){
  const stream=JSON.stringify(['wpk9.v1',c.phase,b])
  const key=JSON.stringify([stream,c.seed,'search',hand,seat,street,n])
  return createHash('sha256').update(key).update('0').digest().readUInt32LE(0)&0x7fffffff
}

const [run,example]=process.argv.slice(2)
check(run,'replay.mjs DIR [EXAMPLE.jsonl]')
const dir=resolve(run)
const plan=read(join(dir,'plan.json')),c=plan.config
const dealer=new Worker()
let total=0,decisions=0,adapted=0,changed=0,best=null
try{
  for(const b of blocks(dir,plan)){
    check(c.room_ids.length===1&&c.room_ids[0]===0&&c.arms.champion.kind==='adaptive_hu','wrong session study')
    for(const p of b.panels){
      const window=p.results.champion[0]
      const seat=(window.rot+2)%9
      const session=new Session(seat)
      const sample=[{op:'start',seat}]
      try{
        for(const [i,row] of window.ledger.entries()){
          const hand=i+1
          const req=row.request
          const receipt=await dealer.request(req)
          const {stack,button,actions}=req
          check(sha(receipt.net)===sha(row.net),'wrong settlement')
          const deck=pack(c,b.index,i)
          const count=[0,0,0,0]
          for(const [j,a] of receipt.actions.entries()){
            if(a.seat!==seat)continue
            const input={...rules[0],hand,op:'decide',seat,button,stack,actions:actions.slice(0,j),
              hole:deck.slice(4*seat,4*seat+4),board:req.board.slice(0,a.street?2*a.street+4:0),
              seed:seed(c,b.index,hand,seat,a.street,count[a.street]++),iterations:5408,budget_ms:2400}
            const result=await session.accept(input)
            check(!result.limited&&!result.fallback&&result.action===a.action,'action mismatch '+hand+'/'+j)
            if(result.adapted){
              adapted++
              if(result.action!==result.baseAction){
                changed++
                if(!best||sample.length+1<best.length)best=[...sample,input]
              }
            }
            decisions++
          }
          const event={op:'complete',hand,button,stack,actions}
          await session.accept(event)
          sample.push(event)
          total++
        }
        const s=session.stats
        const recorded=window.stats.adapters[seat]
        check(['decisions','changed','hands','adjusted','fallbacks'].every(k=>s[k]===recorded[k]),
              'different session counters')
      }finally{session.close()}
    }
    break
  }
}finally{dealer.close()}
check(adapted>0&&changed>0,'no test interventions')
if(example)writeFileSync(resolve(root,example),best.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx'})
console.log('PASS',total,'hands',decisions,'decisions',adapted,'conditioned',changed,'changed')
