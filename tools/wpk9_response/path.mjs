// Retrospective only. The examined agents never see the cards in this module.
// Split paired differences by when paths first separate and exactly integrate
// all-in boards without feeding counterfactual chips into later hands.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {read,root,sha,freeze,check,name,sum,hashFile} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {ledgerFlop} from '../wpk9_context/stats.mjs'
import {divergence} from './trial.mjs'
import {validate} from './report.mjs'

const fields={all:2000,multi:2000,post:900,postMulti:900,stable:500,first:2000,later:2000,
  beforeSplit:900,afterSplit:900}
const keys=Object.keys(fields)
const by=f=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const [op,folder,...extra]=process.argv.slice(2)
check(!extra.length&&(op==='check'?!folder:['write','verify'].includes(op)&&name(folder)),'check|write NAME|verify NAME')
const trial=read(join(root,'reports/wpk9-response-match.json'))
validate(trial)
const {plan,result}=trial
const out=join(root,'reports/wpk9-response-path.json')
const source=hashFile(import.meta.filename)
const pricing=sha(['mjs','cpp'].map(ext=>hashFile(join(root,'tools/wpk9_v2/runouts.'+ext))))
const close=(a,b)=>Math.abs(a-b)<1e-7

function replay(block){
  const data=by(()=>({raw:0,adj:0,n:0}))
  const decks=Array.from({length:500},(_,i)=>pack(plan.config,block.index,i))
  const digest=createHash('sha256').update(decks.join('')).digest('hex')
  const batch=[],index=new Map(),effects=[]
  let integrations=0,boards=0,preShift=0
  for(const p of block.panels){
    const first=divergence(p.results.active[0],p.results.v5[0])?.hand??Infinity
    const stable=p.label==='Stable'
    if(!stable&&first<=200)preShift++
    for(const [id,sign] of [['v5',1],['active',-1]]){
      const r=p.results[id][0],hero=(2+r.rot)%9
      check(r.cards===digest,'card mismatch')
      for(const [i,e] of r.ledger.entries()){
        const q=e.request,net=e.net[hero],multi=ledgerFlop(q,hero)>=3
        const scopes=['all']
        if(multi)scopes.push('multi')
        if(stable)scopes.push('stable')
        else if(i>=200){
          scopes.push('post',first<=200?'beforeSplit':'afterSplit')
          if(multi)scopes.push('postMulti')
        }
        if(i+1>=first)scopes.push(i+1===first?'first':'later')
        for(const k of scopes){data[k].raw+=sign*net;data[k].n+=Number(sign>0)}
        if(!r.history[i][7])continue
        const deck=decks[i]
        check(q.show[hero]&&q.board===deck.slice(36)&&q.show.every((h,s)=>h===null||h===deck.slice(4*s,4*s+4)),
          'unmatched showdown')
        const request=[p.room,hero,q.button,q.stack,q.actions,deck,net,e.fee]
        const tag=JSON.stringify(request)
        if(!index.has(tag)){
          index.set(tag,batch.length)
          batch.push(request);effects.push([])
        }
        effects[index.get(tag)].push({scopes,sign})
      }
    }
  }
  const rows=evaluate(batch)
  check(rows.length===batch.length,'incomplete payoffs')
  for(const [i,x] of rows.entries())if(x){
    const [street,n,total,actual,worst,best]=x
    check(n===[278256,465,30][street]&&Number.isSafeInteger(total)&&actual===batch[i][6]&&
      worst<=actual&&best>=actual&&worst*n<=total&&total<=best*n,'bad pricing')
    for(const {scopes,sign} of effects[i])for(const k of scopes)data[k].adj+=sign*(total/n-actual)
    integrations++
    boards+=n
  }
  return {data,preShift,integrations,boards}
}
function analyze(){
  const path=join(root,'.local/wpk2',folder)
  check(!existsSync(join(path,'.running'))&&sha(read(join(path,'result.json')))===sha(result),'not verified')
  const rows=[]
  for(const b of blocks(path,plan)){
    check(b.index===rows.length&&sha(b)===result.digests[b.index],'unverified record')
    rows.push(replay(b))
  }
  check(rows.length===24,'missing blocks')
  return {source,pricing,evidence:trial.evidenceHash,binary:hashFile(join(root,'build/wpk2_runouts')),rows}
}
const r=op==='check'?read(out):analyze()
const total=k=>sum(r.rows.map(x=>x[k]))
check(r.source===source&&r.pricing===pricing&&r.evidence===trial.evidenceHash&&r.rows.length===24&&total('integrations')>0&&
  total('boards')>=total('integrations')*30,'incorrect source')
const scores=by(k=>{
  const series=adj=>r.rows.map(({data},i)=>{
    const t=data[k],raw=100*t.raw/(6*fields[k])
    if(result.scores[k])check(close(raw,result.scores[k].delta.v5.diffs[i]),'raw mismatch')
    return raw+(adj?100*t.adj/(6*fields[k]):0)
  })
  return {hands:sum(r.rows.map(x=>x.data[k].n)),raw:blockMean(series(false),critical(23,.025)),
    adjusted:blockMean(series(true),critical(23,.025))}
})
for(const {data:d,preShift} of r.rows){
  for(const k of ['raw','adj','n']){
    if(k!=='n')check(close(d.first[k]+d.later[k],d.all[k]),'inconsistent first split')
    check(close(d.beforeSplit[k]+d.afterSplit[k],d.post[k]),'post partition')
  }
  check(d.beforeSplit.n===preShift*300&&d.post.n===900&&d.all.n===2000,'incorrect split')
}
check(scores.first.hands===sum(Object.values(result.response).map(x=>x.distinct))&&
  scores.first.hands+scores.later.hands+sum(Object.values(result.response).map(x=>x.sharedHands))===48000,
  'inconsistent sessions')
const record={...r,rowsHash:sha(r.rows),scores,preShift:total('preShift'),
  integrations:total('integrations'),boards:total('boards')}
if(op==='write')freeze(out,record)
check(sha(record)===sha(read(out)),'replay changed')
console.log('PASS V5 first action, pre-shift paths and conditional runouts',sha(record))
