// Read-only parity audit. The original sequential engines receive only
// public actions, one visible hand and the same already-completed receipts.
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {Worker} from '../wepoker9_worker.mjs'
import {pack} from '../wpk9_v2/runouts.mjs'
import {blocks} from '../wpk9/run.mjs'
import {root,read,check,sha,freeze} from '../wpk9/config.mjs'
import {rules,loadRoom} from '../wpk9_v2/engine.mjs'
import {engines,createAgent} from '../wpk9_field/controller.mjs'
import {tracker} from '../wpk9_session/controller.mjs'
import {bridge,createObserver} from '../wpk9_table/agent.mjs'
import {FullTable} from './cli.mjs'

function seed(c,b,hand,seat,street,n){
  const stream=JSON.stringify(['wpk9.v1',c.phase,b])
  const key=JSON.stringify([stream,c.seed,'search',hand,seat,street,n])
  return createHash('sha256').update(key).update('0').digest().readUInt32LE(0)&0x7fffffff
}
const [run,out,example]=process.argv.slice(2)
check(run,'replay.mjs DIR [OUTPUT.json [EXAMPLE.jsonl]]')
const dir=resolve(run),plan=read(join(dir,'plan.json')),c=plan.config
const primary=engines(),dealer=new Worker()
const pre=plan.mode==='full'?bridge(loadRoom(0).file):null
const modes={[c.baseline]:c.baseline,champion:plan.mode}
const data={format:'wpk2-combined-replay-1',plan:sha(plan),hands:0,decisions:0,
  probabilityChecks:0,byMode:{},routes:{}}
let best
function tally(row,t){row[t]=(row[t]??0)+1}
try{
  for(const b of blocks(dir,plan)){
    check(b.index===0&&c.room_ids.join()==='0'&&c.hands===100,'wrong trial')
    for(const p of b.panels)for(const [id,mode] of Object.entries(modes)){
      const window=p.results[id][0],seat=(window.rot+2)%9
      const app=new FullTable(seat,mode)
      const prior=mode==='plain'?null:mode==='heads'?tracker(seat,primary.extra):createAgent(seat,primary)
      const table=mode==='full'?createObserver(seat,1000,pre):null
      const events=[{op:'start',seat}]
      const runs=data.byMode[mode]??={decisions:0,changesFromStatic:0,hands:0}
      try{
        for(const [i,row] of window.ledger.entries()){
          const hand=i+1,req=row.request,{stack,button,actions}=req
          const receipt=await dealer.request(req)
          check(sha(receipt.net)===sha(row.net),'settlement mismatch')
          const deck=pack(c,b.index,i),counter=[0,0,0,0]
          for(const [j,step] of receipt.actions.entries()){
            if(step.seat!==seat)continue
            const street=step.street
            const q={...rules[0],op:'decide',seat,button,stack,actions:actions.slice(0,j),
              hole:deck.slice(4*seat,4*seat+4),board:req.board.slice(0,street?2*street+4:0),
              seed:seed(c,b.index,hand,seat,street,counter[street]++),iterations:5408,budget_ms:2400}
            const result=await app.accept({...q,hand})
            const base=await primary.primary.analyze(q)
            const legal={call:base.call,raise:!!base.raise_to,min:base.raise_to?.[0],max:base.raise_to?.[1]}
            const input={q,legal,base,sequence:hand,u:q.seed/2**31}
            const hist=prior?await prior.decide(input):base
            const first=table?await table.decide(input):base
            const picked=base.experiment.adopted?hist:first
            check(!base.limited&&!hist.fallback&&!first.fallback&&!result.limited&&
              result.action===picked.action&&result.action===step.action,
              'action mismatch '+[mode,p.label,hand,j,result.action,picked.action,step.action].join('/'))
            if(result.route!=='table'){
              check(sha(result.prob)===sha(hist.prob),'integrated search probability mismatch')
              data.probabilityChecks++
            }
            runs.decisions++
            data.decisions++
            tally(data.routes,result.route)
            if(result.action!==base.action){
              runs.changesFromStatic++
              if(id==='champion'&&result.route==='multi'&&(!best||events.length<best.length-1))
                best=[...events,{...q,hand}]
            }
          }
          const event={op:'complete',hand,button,stack,actions}
          await app.accept(event)
          const {bb,live,saw_flop}=receipt
          const publicReceipt={button,bb:bb??6,sequence:hand,live,saw_flop,actions:receipt.actions}
          prior?.observe(publicReceipt)
          table?.observe(publicReceipt)
          events.push(event)
          data.hands++
          runs.hands++
        }
        check(sha(app.stats)===sha(window.stats.adapters[seat]),'different count of actions or observations')
      }finally{app.close();prior?.close();table?.close()}
    }
    break
  }
}finally{primary.close();dealer.close();pre?.close()}
check(data.hands===600&&data.routes.multi>0&&data.decisions>=500,'insufficient decisions')
if(out)freeze(resolve(root,out),data)
if(example){
  check(best,'no example of a multiway change')
  writeFileSync(resolve(root,example),best.map(x=>JSON.stringify(x)).join('\n')+'\n',{flag:'wx'})
}
console.log('PASS',data)
