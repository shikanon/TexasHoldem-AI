// Diagnose already scored search interruptions with exactly the hero's
// observations at the time. Never edit any match or substitute a result.
import {createHash} from 'node:crypto'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,freeze,read,check,sha,hashFile,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {adjust} from '../wpk9/play.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {rules,snapshot} from '../wpk9_v2/engine.mjs'
import {pack} from '../wpk9_v2/runouts.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {memory,engineFusion,policies} from '../wpk9_fusion/controller.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {retry} from './cli.mjs'

const version=join(root,'versions/wpk9-v2')
const names=['current','normal','plain','heads','combined']
const file=k=>join(version,'retry',k+'-incidents.json')
const header=k=>{
  check(names.includes(k),'not a finished challenger')
  const src=join(version,'fusion',k+'.json'),r=read(src)
  check(r.key===k&&r.decision&&r.replayed===1728000&&r.receipt.endsWith(r.records),'unfinished evidence')
  const expected=sum(r.panels.map(p=>p.arms.champion.search.limited))
  return {key:k,expected,study:hashFile(src),records:r.records,worker:currentMode(),
    source:hashFile(import.meta.filename),prior:hashFile(join(root,'tools/wpk9_retry/overlay.py'))}
}
const ruleset=rules[0]
async function picture(c,b,p,g,i,j,publicWorker,mem){
  const hero=(g.rot+2)%9
  let state={strength:Array(9).fill(0),counts:Array.from({length:9},()=>Array(24).fill(0)),completed:0}
  const closed=({button,stack,actions})=>publicWorker.request({button,stack,actions,op:'complete'})
  for(let n=0;n<i;n+=24){
    const events=[]
    for(const row of g.ledger.slice(n,Math.min(n+24,i))){
      const x=countEvents(await closed(row.request))
      x[hero]=null
      events.push(x)
    }
    state=await mem.request({op:'update',first:n,seat:hero,events})
  }
  const h=g.ledger[i],q=h.request,turn=h.turns[j]
  const replay=await closed(q)
  const frames=replay.actions.map((e,index)=>[e,index]).filter(([v])=>v.seat===hero)
  const [move,until]=frames[j],street=move.street
  const ordinal=frames.slice(0,j).filter(([t])=>t.street===street).length
  const stream=JSON.stringify(['wpk9.v1',c.phase,b.index])
  const address=JSON.stringify([stream,c.seed,'search',i+1,hero,street,ordinal])
  const seed=createHash('sha256').update(address).update('0').digest().readUInt32LE(0)&0x7fffffff
  const deck=pack(c,b.index,i)
  const board=q.board.slice(0,street?2*(street+2):0)
  check(state.completed===i&&move.action===turn.action&&deck.slice(36).startsWith(board),'bad trajectory')
  const view=snapshot({...ruleset,seat:hero,button:q.button,stack:q.stack,actions:q.actions.slice(0,until),
    board,hole:deck.slice(4*hero,4*hero+4),seed,budget_ms:c.budget_ms,iterations:c.iterations})
  delete view.continuation
  return {label:p.label,block:b.index,rotation:g.rot,turn:j,hand:i+1,live:turn.live,
    played:turn.action,pot:move.pot,call:move.call,method:turn.method,view,
    trust:state.strength,counts:state.counts}
}
async function examine(rows){
  const a=engineFusion(),b=retry()
  const policy=policies.indexOf(currentMode())
  try{
    const result=[]
    for(const {hand,view,trust,counts,played,method,pot} of rows){
      const q={...view,op:'fusion',policy,trust,counts,completed:hand-1}
      const [v,w]=[await a.request(q),await b.request(q)]
      const digest=x=>({limited:x.limited,choice:adjust(x,undefined,view.seed/2**31),
        iterations:x.iterations,method:x.method,source:x.experiment?.trigger,
        route:x.route,actions:x.actions,prob:x.prob})
      check(v.pot===pot&&w.pot===pot&&sha(v.actions)===sha(w.actions)&&
        (!v.limited||digest(v).choice===played&&v.method===method),'not reproduced')
      result.push({old:digest(v),retry:digest(w)})
    }
    return result
  }finally{a.close();b.close()}
}
export async function verify(r,repeat=false){
  const h=header(r.header.key)
  check(sha(h)===sha(r.header)&&h.expected===r.rows.length&&h.expected===r.probes.length,'missing incidents')
  const keys=new Set()
  for(const [i,v] of r.rows.entries()){
    const id=[v.label,v.block,v.rotation,v.hand,v.turn].join()
    const {view,trust,counts}=v
    check(!keys.has(id)&&view.seat===(v.rotation+2)%9&&!trust[view.seat]&&trust.length===9&&
      counts[view.seat].every(x=>!x)&&counts.length===9&&!Object.hasOwn(view,'show'),'unexpected views')
    snapshot(view)
    keys.add(id)
    const {old,retry}=r.probes[i]
    check(sha(old.actions)===sha(retry.actions)&&old.actions.includes(v.played)&&
      [old,retry].every(x=>x.actions.includes(x.choice)&&Math.abs(sum(x.prob)-1)<1e-6)&&
      (!old.limited||v.played===old.choice&&old.method===v.method),'inconsistent incident')
  }
  if(repeat&&h.expected)check(sha(await examine(r.rows))===sha(r.probes),'could not reproduce')
}
async function capture(base,k){
  const h=header(k),rows=[]
  if(h.expected){
    const path=join(resolve(base),k),plan=read(join(path,'plan.json'))
    const worker=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:1500})
    const m=memory(),digests=[]
    try{
      for(const b of blocks(path,plan)){
        digests.push(sha(b))
        for(const p of b.panels)for(const g of p.results.champion){
          for(const [i,row] of g.ledger.entries())for(const [j,t] of row.turns.entries())
            if(t.limited)rows.push(await picture(plan.config,b,p,g,i,j,worker,m))
        }
      }
      check(sha(digests)===h.records,'incorrect match')
    }finally{worker.close();m.close()}
  }
  const data={header:h,rows,probes:rows.length?await examine(rows):[]}
  await verify(data,true)
  freeze(file(k),data)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,key,base]=process.argv.slice(2)
  check(['verify','replay','capture'].includes(op)&&(!key||names.includes(key)),'verify/replay [ID] or capture ID DIR')
  if(op==='capture')await capture(base,key)
  for(const k of key?[key]:names){
    const r=read(file(k))
    await verify(r,op==='replay')
    console.log('PASS',k,'flagged',r.rows.length,'reproduced',r.probes.filter(x=>x.old.limited).length,
      'retry limited',r.probes.filter(x=>x.retry.limited).length)
  }
}

