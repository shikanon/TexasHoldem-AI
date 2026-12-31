// Retrospective only. Never feed the original cards, switch paths or adjusted
// returns to a policy. These diagnostics reuse, rather than enlarge, the trial.
import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {blocks} from '../wpk9/run.mjs'
import {read,freeze,root,check,sha,hashFile,sum,name} from '../wpk9/config.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {divergence,prepare} from './trial.mjs'
import {ledgerFlop} from '../wpk9_context/stats.mjs'

const ids=['active','v2','v4'],fields=['all','multi','post','postMulti','stable']
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const metric=x=>({...blockMean(x,critical(x.length-1,.025)),diffs:x})
const cell=()=>({hands:0,raw:0,included:0,change:0,early:0})
const legs=['first','later']
function auditBlock(c,block){
  const cards=Array.from({length:c.hands},(_,i)=>pack(c,block.index,i))
  const digest=createHash('sha256').update(cards.join('')).digest('hex')
  const bucket=by(fields,()=>by(ids,cell))
  const effect=by(legs,()=>({raw:0,hands:0,change:0}))
  const queries=[],index=new Map(),affected=[]
  let different=0
  for(const panel of block.panels){
    const cut=divergence(panel.results.active[0],panel.results.v4[0])?.hand??Infinity
    different+=Number(cut<Infinity)
    for(const id of ids){
      const r=panel.results[id][0],hero=(2+r.rot)%9
      check(r.cards===digest&&r.ledger.length===cards.length,'unexpected deal stream')
      for(const [i,{request:q,net,fee}] of r.ledger.entries()){
        const live=ledgerFlop(q,hero),chips=net[hero],targets=[]
        check(sum(net)+fee===0&&chips===r.history[i][0]&&live===r.stats.adapters[hero].flopLive[i],
          'unexpected settlement')
        const scopes=['all','multi']
        if(panel.label==='Stable')scopes.push('stable')
        else if(i>=200)scopes.push('post','postMulti')
        for(const key of scopes){
          const t=bucket[key][id]
          t.hands++
          if((key==='multi'||key==='postMulti')&&live<3)continue
          t.included++
          t.raw+=chips
          targets.push([t,1])
        }
        if(id!=='v2'&&i+1>=cut){
          const t=effect[i+1===cut?'first':'later'],sign=id==='v4'?1:-1
          t.raw+=sign*chips
          t.hands+=Number(sign===1)
          targets.push([t,sign])
        }
        if(!r.history[i][7])continue
        const deck=cards[i]
        check(q.show[hero]&&q.board===deck.slice(36)&&q.show.length===9&&q.show.every((h,s)=>
          h===null||h===deck.slice(4*s,4*s+4)),'unexpected showdown')
        const request=[panel.room,hero,q.button,q.stack,q.actions,deck,chips,fee]
        const token=JSON.stringify(request)
        if(!index.has(token)){
          index.set(token,queries.length)
          queries.push(request)
          affected.push([])
        }
        affected[index.get(token)].push(...targets)
      }
    }
  }
  const results=evaluate(queries)
  let integrations=0,boards=0
  check(results.length===queries.length,'missing showdown')
  for(const [i,row] of results.entries())if(row){
    const [street,n,net,actual,min,max]=row
    check(Number.isSafeInteger(net)&&n===[278256,465,30][street]&&actual===queries[i][6]&&
      min<=actual&&actual<=max&&min*n<=net&&net<=max*n,'invalid runout')
    for(const [r,sign] of affected[i]){
      r.change+=sign*(net/n-actual)
      if('early' in r)r.early++
    }
    integrations++
    boards+=n
  }
  check(effect.first.hands===different&&effect.first.raw+effect.later.raw===bucket.all.v4.raw-bucket.all.active.raw,
    'first decision effects do not reconcile')
  return {effect,bucket,boards,integrations}
}
function summary(rows,main){
  const total=f=>sum(rows.map(f))
  const conditional=by(fields,key=>{
    const original=main.scores[key],hands=original.arms.active.hands
    const scale=100*40/(hands*6)
    const arms=by(ids,id=>{
      const cells=rows.map(r=>r.bucket[key][id]),a=original.arms[id]
      check(sum(cells.map(x=>x.raw))===a.chips&&sum(cells.map(x=>x.included))===a.included&&
        cells.every(x=>x.hands*40===a.hands),'failed to reproduce unadjusted returns')
      return {early:sum(cells.map(x=>x.early)),bb100:a.bb100+scale/40*sum(cells.map(x=>x.change))}
    })
    const delta=by(ids.slice(1),id=>metric(rows.map((r,i)=>{
      const a=r.bucket[key][id],b=r.bucket[key].active
      check(Math.abs(original.delta[id].diffs[i]-(a.raw-b.raw)*scale)<1e-8,'paired raw mismatch')
      return (a.raw-b.raw+a.change-b.change)*scale
    })))
    return {arms,delta}
  })
  const effect=by(legs,k=>{
    const scale=100/(6*2000)
    return {hands:total(r=>r.effect[k].hands),observed:metric(rows.map(r=>r.effect[k].raw*scale)),
      conditional:metric(rows.map(r=>(r.effect[k].raw+r.effect[k].change)*scale))}
  })
  return {boards:total(r=>r.boards),integrations:total(r=>r.integrations),conditional,effect}
}

const [mode,folder]=process.argv.slice(2)
check(['run','verify'].includes(mode)&&name(folder),'run|verify NAME')
const path=join(root,'.local/wpk2',folder),file=join(path,'replay.json')
check(!existsSync(join(path,'.running')),'wait for complete trial')
const plan=read(join(path,'plan.json')),main=read(join(path,'result.json'))
check(sha(plan)===sha(prepare(true))&&main.planHash===sha(plan)&&main.verified===240000,'incomplete trial')
const rows=[]
for(const block of blocks(path,plan)){
  check(block.index===rows.length&&sha(block)===main.digests[block.index],'ledger fingerprint mismatch')
  rows.push(auditBlock(plan.config,block))
}
check(rows.length===40,'wrong number of blocks')
const r={resultHash:sha(main),binary:hashFile(join(root,'build/wpk2_runouts')),
  script:hashFile(import.meta.filename),...summary(rows,main)}
if(mode==='run')freeze(file,r)
check(sha(read(file))===sha(r),'different replay')
console.log('PASS all-in adjustment and first divergence audit',sha(r))
