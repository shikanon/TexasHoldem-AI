// Offline sensitivity only. Keep the observed betting and future stacks.
// Recompute early showdowns after the complete native and Python audits.
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {blocks} from '../wpk9/run.mjs'
import {root,read,freeze,sha,hashFile,name,check,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {ledgerFlop} from '../wpk9_context/stats.mjs'
import {validate} from './report.mjs'

const [op,folder,...args]=process.argv.slice(2)
check(!args.length&&(op==='check'?!folder:['write','verify'].includes(op)&&name(folder)),'check | write NAME | verify NAME')
const trial=read(join(root,'reports/wpk9-focus-match.json'))
validate(trial)
const {plan,result}=trial
const out=join(root,'reports/wpk9-focus-runouts.json')
const ids=['active','v5','v6'],fields=['multi','post','postMulti','all','stable']
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const source=sha(['tools/wpk9_focus/runouts.mjs','tools/wpk9_v2/runouts.mjs','tools/wpk9_v2/runouts.cpp',
  'src/multi_betting.cpp','src/multi_settlement.cpp','src/game.cpp'].map(k=>hashFile(join(root,k))))
function compute(block){
  const b=block.index
  check(sha(block)===result.digests[b],'changed data')
  const c=plan.config,decks=Array.from({length:c.hands},(_,i)=>pack(c,b,i))
  const key=createHash('sha256').update(decks.join('')).digest('hex')
  const data=by(fields,()=>by(ids,()=>({chips:0,correction:0})))
  const batch=[],index=new Map(),refs=[],counts=[0,0,0]
  for(const p of block.panels)for(const id of ids){
    const r=p.results[id][0],hero=(r.rot+2)%9
    check(r.cards===key,'incorrect decks')
    for(const [i,{request:q,net,fee}] of r.ledger.entries()){
      const multi=ledgerFlop(q,hero)>=3,keys=['all']
      if(multi)keys.push('multi')
      if(p.label==='Stable')keys.push('stable')
      else if(i>=200){
        keys.push('post')
        if(multi)keys.push('postMulti')
      }
      const linked=keys.map(k=>data[k][id])
      for(const x of linked)x.chips+=net[hero]
      if(!r.history[i][7])continue
      const deck=decks[i]
      check(q.show[hero]&&q.board===deck.slice(36)&&q.show.every((h,s)=>h===null||h===deck.slice(4*s,4*s+4)),
        'incorrect showdown')
      const item=[p.room,hero,q.button,q.stack,q.actions,deck,net[hero],fee],token=JSON.stringify(item)
      if(!index.has(token)){
        index.set(token,batch.length)
        refs.push([])
        batch.push(item)
      }
      refs[index.get(token)].push(...linked)
    }
  }
  const rows=evaluate(batch)
  check(rows.length===batch.length,'missing payoffs')
  for(const [j,row] of rows.entries())if(row){
    const [street,n,total,actual,min,max]=row
    check(actual===batch[j][6]&&n===[278256,465,30][street]&&Number.isSafeInteger(total)&&
      min<=actual&&actual<=max&&min*n<=total&&total<=max*n,'inconsistent payoff')
    counts[street]++
    for(const x of refs[j])x.correction+=total/n-actual
  }
  return {data,counts}
}
const archive=op==='check'?read(out):null
const rows=archive?.rows??Array.from(blocks(join(root,'.local/wpk2',folder),plan),compute)
check(rows.length===24,'missing blocks')
const counts=[0,1,2].map(i=>sum(rows.map(r=>r.counts[i])))
const boards=sum(counts.map((v,i)=>v*[278256,465,30][i]))
check(counts.every(x=>Number.isSafeInteger(x)&&x>=0)&&boards>0,'no integrated outcomes')
const scores=by(fields,k=>{
  const ref=result.scores[k],rate=100*24/(6*ref.arms.active.hands)
  for(const id of ids)check(sum(rows.map(r=>r.data[k][id].chips))===ref.arms[id].chips,'chip count')
  return by(['active','v5'],base=>{
    const original=base==='active'?ref.delta.v6:trial.audit.v6MinusV5[k]
    const diff=rows.map(({data},i)=>{
      const a=data[k][base],b=data[k].v6,raw=(b.chips-a.chips)*rate
      check(Math.abs(raw-original.diffs[i])<1e-7,'paired diff')
      return raw+(b.correction-a.correction)*rate
    })
    return blockMean(diff,critical(23,.025))
  })
})
const record={parent:trial.evidenceHash,source,binary:archive?.binary??hashFile(join(root,'build/wpk2_runouts')),
  rows,counts,boards,scores,rowsHash:sha(rows)}
if(op==='write')freeze(out,record)
check(sha(record)===sha(read(out)),'changed runout record')
console.log('PASS V6 conditional runouts, paired chip conservation',counts,boards,sha(record))
