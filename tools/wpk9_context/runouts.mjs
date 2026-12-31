// Retrospective all-in diagnostic. The only inputs to this process are the
// locked protocol and completed blocks. No strategy imports this script.
// Build a private cache as each block closes. Summarize only AFTER the main
// independent ledger verification and exact digest reconciliation.
// node tools/wpk9_context/runouts.mjs run|verify ContextExam1
import {createHash} from 'node:crypto'
import {existsSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {root,sha,hashFile,read,check,name,freeze,normalize,provenance,sum} from '../wpk9/config.mjs'
import {loadBlock,blockPath,lock} from '../wpk9/run.mjs'
import {evaluate,pack} from '../wpk9_v2/runouts.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {ledgerFlop} from './stats.mjs'

const labels=['Abrupt','Stagger','Return','Stable']
const arms=['active','full','v1','v2','v3']
const segments=['all','multi','post','postMulti','stable']
const streets=['pre','flop','turn']
const by=(keys,fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
const total=(xs,f)=>sum(xs.map(f))
const equal=(a,b)=>sha(a)===sha(b)
const near=(x,y)=>Math.abs(x-y)<1e-8
const dependencies=['tools/wpk9_context/runouts.mjs','tools/wpk9_context/stats.mjs',
  'tools/wpk9_v2/runouts.mjs','tools/wpk9_v2/runouts.cpp','build/wpk2_runouts',
  'src/game.cpp','src/multi_betting.cpp','src/multi_settlement.cpp']

function design(plan){
  const c=normalize(plan.config)
  const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
  check(plan.extension.stage==='context'&&c.phase==='holdout'&&c.balance==='carry'&&
    c.baseline==='active'&&c.history==='ledger'&&c.rotations===1&&c.hands===500&&c.switch_at===200&&
    c.blocks===64&&equal(c.lineups,labels)&&equal(c.room_ids,[0])&&equal(Object.keys(c.arms),arms),
    'expected the locked five-arm context experiment')
  check(equal(plan.inputs,provenance(c,trainer))&&
    Object.entries(plan.extension.code).every(([k,v])=>hashFile(join(root,k))===v),'changed input code')
  return {format:'wpk9-context-runouts-1',planHash:sha(plan),eligibleForPromotion:false,
    sources:by(dependencies,k=>hashFile(join(root,k))),
    method:'After betting closes before the river, integrate all remaining boards conditional on all nine holdings, the already exposed board and the actual betting. Includes fees, side pots and odd chips. Keep later stacks and all decisions fixed. Other hands retain observed settlement. No cards or analyses are supplied to any player.',
    strata:'All = four tables. Stable = only fixed opponents. Post = hands 201..500 of the three changing tables. Multi and postMulti count hero-live flops with at least three live players including all-ins, zero on all other hands. Use the full corresponding exposure for BB/100.',
    inference:'Ordinary descriptive paired 95% t intervals across the same 64 deal blocks. Adjusted deals are not new observations. This is not a test of alternate future betting or an independent promotion criterion.'}
}

const cell=()=>({hands:0,included:0,raw:0,adjustment:0,showdowns:0,locked:[0,0,0]})
function calculate(c,block){
  const deals=Array.from({length:c.hands},(_,i)=>pack(c,block.index,i))
  const digest=createHash('sha256').update(deals.join('')).digest('hex')
  const cells=by(segments,()=>by(arms,cell)),index=new Map(),batch=[],affected=[]
  for(const panel of block.panels)for(const id of arms){
    const row=panel.results[id][0],hero=(row.rot+2)%9,observed=row.stats.adapters[hero].flopLive
    check(row.cards===digest&&row.ledger.length===c.hands,'wrong deal stream')
    for(const [i,{request:q,net,fee}] of row.ledger.entries()){
      const live=ledgerFlop(q,hero),profit=net[hero],show=!!row.history[i][7]
      check(q.bb===6&&sum(net)+fee===0&&profit===row.history[i][0]&&
        fee===row.history[i][1]&&live===observed[i],'invalid settlement or live count')
      const groups=['all','multi']
      if(panel.label==='Stable')groups.push('stable')
      else if(i>=c.switch_at)groups.push('post','postMulti')
      const targets=[]
      for(const k of groups){
        const x=cells[k][id]
        ++x.hands
        if((k==='multi'||k==='postMulti')&&live<3)continue
        ++x.included
        x.raw+=profit
        if(show){++x.showdowns;targets.push(x)}
      }
      if(!show)continue
      const deck=deals[i]
      check(q.show[hero]&&q.board===deck.slice(36)&&q.show.length===9&&
        q.show.every((h,s)=>h===null||h===deck.slice(4*s,4*s+4)),'showdown does not match deal')
      // Identical receipts may recur in several arms. Cache exact evaluator
      // arguments only, propagating a result to every original occurrence.
      const request=[panel.room,hero,q.button,q.stack,q.actions,deck,profit,fee]
      const key=JSON.stringify(request)
      if(!index.has(key)){index.set(key,batch.length);batch.push(request);affected.push([])}
      affected[index.get(key)].push(...targets)
    }
  }
  const replies=evaluate(batch)
  check(replies.length===batch.length,'missing integrations')
  for(const [i,r] of replies.entries())if(r!==null){
    const [street,n,net,actual,min,max]=r
    check(Number.isInteger(street)&&n===[278256,465,30][street]&&Number.isSafeInteger(net)&&
      actual===batch[i][6]&&min<=actual&&actual<=max&&min*n<=net&&net<=max*n,'invalid board average')
    for(const x of affected[i]){
      x.adjustment+=net/n-actual
      ++x.locked[street]
    }
  }
  return {cells,uniqueRequests:batch.length,integrations:replies.filter(Boolean).length}
}

function summarize(rows,manifest,main){
  const n=rows.length,t=critical(n-1,.025)
  check(n===64&&main.planHash===manifest.planHash&&main.verified===64*500*4*5&&
    equal(main.digests,rows.map(x=>x.source)),'main trial verification or source hashes mismatch')
  const scores=by(segments,k=>{
    const original=main.scores[k],values=rows.map(x=>x.cells[k])
    const count=values[0].active.hands,rate=100/(6*count)
    const table=by(arms,id=>{
      const cells=values.map(v=>v[id]),record=original.arms[id]
      const raw=total(cells,x=>x.raw),adjustment=total(cells,x=>x.adjustment)
      check(cells.every(x=>x.hands===count&&sum(x.locked)<=x.showdowns&&x.showdowns<=x.included)&&
        count*n===record.hands&&total(cells,x=>x.included)===record.included&&raw===record.chips&&
        near(rate*raw/n,record.bb100),'mismatched main arm totals')
      const locked=by(streets,key=>total(cells,x=>x.locked[streets.indexOf(key)]))
      return {hands:record.hands,included:record.included,raw:record.bb100,adjusted:rate*(raw+adjustment)/n,
        showdowns:total(cells,x=>x.showdowns),locked,
        early:locked.pre+locked.flop+locked.turn,runouts:locked.pre*278256+locked.flop*465+locked.turn*30}
    })
    function compare(id,ref,raw){
      const actual=values.map(v=>(v[id].raw-v[ref].raw)*rate)
      check(actual.every((v,i)=>near(v,raw.diffs[i]))&&raw.diffs.length===n,'raw contrast mismatch')
      const diffs=values.map((v,i)=>actual[i]+(v[id].adjustment-v[ref].adjustment)*rate)
      const obs=blockMean(actual,t),adjusted=blockMean(diffs,t)
      check(near(obs.mean,raw.mean)&&near(obs.se,raw.se)&&near(adjusted.mean,table[id].adjusted-table[ref].adjusted),
        'mismatched conditional comparison')
      return {...adjusted,raw:obs,diffs,wins:diffs.filter(x=>x>0).length,losses:diffs.filter(x=>x<0).length}
    }
    return {arms:table,delta:by(arms.slice(1),id=>compare(id,'active',original.delta[id])),
      v3MinusV2:compare('v3','v2',original.v3MinusV2)}
  })
  return {design:manifest,blocks:n,verified:main.verified,mainHash:sha(main),records:sha(main.digests),
    cacheHash:sha(rows.map(sha)),uniqueRequests:total(rows,r=>r.uniqueRequests),
    integrations:total(rows,r=>r.integrations),scores}
}

async function waitFor(file,path){
  while(!existsSync(file)){
    try{
      const pid=Number(readFileSync(join(path,'.running'),'utf8'))
      check(Number.isSafeInteger(pid)&&pid>0,'bad main process lock')
      process.kill(pid,0)
    }catch(error){
      if(existsSync(file))break
      throw Error('main experiment incomplete, resume after restarting it',{cause:error})
    }
    await delay(3000)
  }
}

async function main(){
  const [mode,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&name(folder)&&['run','verify'].includes(mode),'run|verify NAME')
  const path=join(root,'.local/wpk2',folder),dir=join(path,'runouts')
  const parent=()=>read(join(path,'plan.json'))
  const plan=parent(),manifest=design(plan),stamp=sha(manifest)
  const release=lock(dir),rows=[]
  try{
    const f=join(dir,'plan.json')
    if(mode==='run')freeze(f,manifest)
    check(sha(read(f))===stamp,'changed runout plan')
    for(let b=0;b<plan.config.blocks;b++){
      if(mode==='run')await waitFor(blockPath(path,b),path)
      const block=loadBlock(path,plan,b),source=sha(block)
      const file=blockPath(dir,b)
      if(!existsSync(file)||mode==='verify'){
        const data={stamp,source,index:b,...calculate(plan.config,block)}
        if(mode==='run')freeze(file,{hash:sha(data),data})
        else check(read(file).hash===sha(data),'all-in integration replay differs')
      }
      const {hash,data}=read(file)
      check(data.stamp===stamp&&data.source===source&&data.index===b&&hash===sha(data),'bad block cache')
      rows.push(data)
      console.error(new Date().toISOString(),'conditional block',b)
    }
    const verified=join(path,'result.json')
    if(mode==='run')await waitFor(verified,path)
    check(sha(design(parent()))===stamp&&sha(read(f))===stamp,'changed code during integration')
    const summary=summarize(rows,manifest,read(verified)),file=join(dir,'result.json')
    if(mode==='run')freeze(file,summary)
    check(equal(summary,read(file)),'different conditional result')
    console.log('PASS context all-in ledger audit',summary.verified,sha(summary))
  }finally{release()}
}
if(resolve(process.argv[1]??'')===import.meta.filename)await main()
