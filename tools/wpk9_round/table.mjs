// All nine seats are scored simultaneously. The referee is the only
// component allowed to see multiple seats' private cards. No process
// shares an observation buffer, even for the symmetric control.
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {openMatches} from '../wepoker9_match.mjs'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {engine,seatAgent,assets} from '../wpk9_combined/controller.mjs'
import {engine as jointEngine} from '../wpk9_joint/agent.mjs'
import {check,hashFile,root,sum,sha,read} from '../wpk9/config.mjs'
import {auditReceipt,valid} from '../wpk9/play.mjs'
import {pack} from '../wpk9_v2/runouts.mjs'
import {rules} from '../wpk9_v2/engine.mjs'

export const ver=join(root,'versions/wpk9-v2')
export const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
export const names=['plain','heads','field','full','joint','jointFull','aggressive','deep','counter']
const nonAdaptive={aggressive:'models/t7px.wpk',deep:'sparring/deep.wpk',counter:'sparring/both.wpk'}
export const ids=Array.from({length:9},(_,i)=>i)
export const spec=smoke=>({format:'mixed-cash-v1',room:0,seed:smoke?1127102973:1127103007,
  blocks:smoke?1:240,phase:'mixed-table',hands:smoke?16:100,rotations:9,depth_bb:100,iterations:5408,
  budget_ms:2400,lineup:names,baseline:'plain',model:nonAdaptive})
const hashes=(prefix,files)=>Object.fromEntries(files.map(k=>[k,hashFile(join(prefix,k))]))
export const sources=()=>({
  code:hashes(root,['tools/wpk9_round/table.mjs','tools/wpk9_round/study.mjs','tools/wpk9_round/score.mjs',
    'tools/wepoker9_match.mjs','tools/wepoker9_trainer.mjs','tools/wepoker9_worker.mjs',
    'tools/wepoker9_stats.mjs','tools/wepoker9_rating.mjs','tools/wpk9/play.mjs','tools/wpk9/config.mjs',
    'tools/wpk9_v2/runouts.mjs','tools/wpk9_v2/engine.mjs','tools/wpk9_combined/controller.mjs',
    'tools/wpk9_session/controller.mjs','tools/wpk9_joint/agent.mjs']),
  networks:hashes(ver,['models/t7pd.wpk','history/history.wph','table/table.wpt','table/paired.json',
    'joint/history.wph','joint/joint.wpk','joint/fit.json','session/policy.json',...Object.values(nonAdaptive)])
})
export const local=()=>({node:process.version,
  binaries:hashes(root,['build/wepoker9','build/wpk2e','build/wpk2_combined']),
  trainer:hashes(trainer,['server/friends/hand.ts','src/friends/model.ts','src/poker.ts','src/play/engine.ts',
    'src/play/decision.ts','src/play/rules.ts','src/play/tournament.ts'])})

// Shuffle the seating for each independent session block, then cycle the
// same ring through all nine physical locations. Each policy holds each
// hand in that deal exactly once. No player is given the schedule.
export function ring(c,i){
  const order=names.slice()
  for(let m=9;m>1;--m){
    let j,k=0
    do{
      const key=JSON.stringify(['assignment',c.seed,i,m,k++])
      j=createHash('sha256').update(key).digest().readUInt32LE()
    }while(j>=Math.floor(2**32/m)*m)
    j%=m
    ;[order[m-1],order[j]]=[order[j],order[m-1]]
  }
  return order
}
export const seats=(c,i,rot)=>{const p=ring(c,i);return ids.map(a=>p[(a+9-rot)%9])}
const env=()=>Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
function solver(k){
  if(k==='joint')return jointEngine()
  if(k==='jointFull'){
    const m=assets('full'),fit=read(join(ver,'joint/fit.json'))
    const options={...env(),WPK9_PREFLOP_FILE:join(ver,'joint/joint.wpk'),
      WPK9_HISTORY_FILE:join(ver,'joint/history.wph'),WPK9_TABLE_FILE:join(ver,'table/table.wpt'),
      WPK9_ADAPT:JSON.stringify(m.adapt),WPK9_TABLE_PRICING:JSON.stringify(m.pricing)}
    for(const f of ['joint.wpk','history.wph'])
      check(hashFile(join(ver,'joint',f))===fit.artifacts[f],'unknown joint network')
    const w=new Worker({binary:join(root,'build/wpk2_combined'),env:options,timeoutMs:2700})
    return {mode:'full',request:q=>w.request(q),close:()=>w.close()}
  }
  if(Object.hasOwn(nonAdaptive,k)){
    const w=new Worker({binary:join(root,'build/wpk2e'),timeoutMs:2700,
      env:{...env(),WPK9_PREFLOP_FILE:join(ver,nonAdaptive[k])}})
    return {fixed:true,decide:(q,l)=>w.decide(q,l),close:()=>w.close()}
  }
  return engine(k)
}
export function lane(control=false){
  const pool=Object.fromEntries(names.map(k=>[k,solver(control?'plain':k)]))
  const dealer=new Worker()
  return {pool,dealer,close(){dealer.close();for(const p of Object.values(pool))p.close()}}
}

export function verifyRequest(q,deck,stack,hand){
  const sb=hand%9
  const ruleset=rules[0]
  check(Object.entries(ruleset).every(([k,v])=>q[k]===v)&&q.button===(sb+8)%9&&
    q.board===deck.slice(36,36+q.board.length)&&q.show.length===9&&
    q.show.every((h,s)=>h===null||h===deck.slice(s*4,s*4+4)),'settlement mismatch')
  const funding=ids.map(s=>stack[s]<3+(s===sb?3:s===(sb+1)%9?6:0)?600:stack[s])
  check(sha(funding)===sha(q.stack),'incorrect stacks')
}
export function verifySettlement(request,r){
  auditReceipt(r,request)
  check(r.fee===(r.saw_flop?Math.min(18,Math.floor(3*r.pot/100)):0)&&
    sha(r.actions.map(x=>[x.seat,x.action]))===sha(request.actions),'wrong fee or action trace')
}

export async function play({pool,dealer},c,i,rot){
  const keys=seats(c,i,rot)
  const players=keys.map((k,s)=>pool[k].fixed?pool[k]:seatAgent(s,pool[k]))
  const ledger=[]
  let current=[],stack=ids.map(()=>600)
  const deals=Array.from({length:c.hands},(_,h)=>pack(c,i,h))
  const cards=createHash('sha256').update(deals.join('')).digest('hex')
  async function ask(input,legal){
    const q=decisionInput(input)
    const s=q.seat,deck=deals[ledger.length]
    check(q.hole===deck.slice(4*s,4*s+4)&&q.board===deck.slice(36,36+q.board.length)&&
      q.actions.length===current.length&&q.actions.every(([a,m],j)=>a===current[j][0]&&m===current[j][1]),
      'mismatched actor projection')
    const t=performance.now()
    const r=await players[s].decide(q,legal)
    const us=Math.ceil(1000*(performance.now()-t))
    check(valid(r.action,legal),'illegal simulated action')
    if(!r.fallback)check(r.actor===s&&r.panel===0&&r.refinement&&r.actions.includes(r.action),
      'model did not supply a valid decision')
    current.push([s,r.action,us,r.route??(r.experiment?.adopted?'static':'base'),
      r.fallback??null,Number(!!r.limited)])
    return r
  }
  const bench={
    decide:({q,legal})=>ask(q,legal),
    async opponent(q,view){
      const {action:a}=await ask(q,view.legal)
      return a[0]==='r'?{type:'raise',to:+a.slice(1)}:{type:a==='f'?'fold':'call'}
    },
    async settle({request,sequence}){
      check(sequence===ledger.length+1,'session order')
      verifyRequest(request,deals[sequence-1],stack,sequence-1)
      const r=await dealer.request(request)
      verifySettlement(request,r)
      const pub={sequence,button:request.button,bb:6,actions:r.actions,live:r.live,saw_flop:r.saw_flop}
      for(const a of players)a.observe?.(pub)
      ledger.push({request,net:r.net,fee:r.fee,turns:current})
      current=[]
      stack=r.next_stack
      return {...r,total_net:r.net}
    }
  }
  try{
    const domain=JSON.stringify(['wpk9.v1',c.phase,i])
    const {hands,iterations,budget_ms,seed,depth_bb}=c
    const {run}=await openMatches(trainer,{hands,seed,iterations,budget_ms,depth_bb,ante:3,mode:'flop_only'},
       dealer,{domain,bench,balance:'carry'})
    const r=await run(rot,'blueprint')
    check(ledger.length===hands&&cards===r.audit.cards&&sum(ledger.map(h=>h.fee))===r.table_fee_chips,
      'unaccounted deals')
    for(const p of players)if(p.stats)check(p.stats().hands===hands,'missing observations')
    return {index:i,rot,keys,cards,ledger}
  }finally{for(const p of players)if(p.stats)p.close()}
}
