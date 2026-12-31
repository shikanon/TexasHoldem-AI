// Independent VPIP prediction test. No parameter fitting or model selection.
// Only the Changing lineup, origin arm and rotation zero were specified.
// In tools/wpk9/play.mjs, sequence starts at 1 and switch plays nit through
// switch_at inclusive, then maniac. The roster and the time of the change
// are NEVER supplied to a predictor; they only define scoring strata.
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {root,read,check,hashFile,sha,sum} from '../wpk9/config.mjs'
import {others,layout} from '../wpk9/opponents.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {handEvents} from './events.mjs'
import {Book} from './model.mjs'

const binary=join(root,'build/wpk2_public')
const decay=.998,strength=20
const arms=['prior','noReset','person']
const groups=['switch','stable']
const windows={pre:[1,50],post:[51,100],first10:[51,60],next10:[61,70],last30:[71,100]}
const windowsList=Object.entries(windows)
const map=(list,f)=>Object.fromEntries(list.map(x=>[x,f(x)]))
const sources=()=>map(['shift.mjs','events.mjs','model.mjs','../wepoker9_stats.mjs',
  '../wepoker9_roster.mjs','../wpk9_session/controller.mjs','../wpk9_session/public.cpp'],
  name=>hashFile(join(import.meta.dirname,name)))

function manifest(dir){
  const version=join(root,'versions/wpk9-v2'),file='pool/exam.json'
  const digest=readFileSync(join(version,'SHA256SUMS'),'utf8').split(/\r?\n/)
    .find(line=>line.endsWith('  '+file))?.slice(0,64)
  check(hashFile(join(version,file))===digest,'unverified holdout archive')
  const archive=read(join(version,file)),plan=read(join(dir,'plan.json')),c=plan.config
  check(archive.key==='exam'&&archive.replayed===archive.verified&&archive.plan===sha(plan)&&
    sha(archive)===sha(read(join(dir,'result.json')))&&sha(c)===sha(archive.config)&&
    c.phase==='holdout'&&c.blocks===48&&c.hands===100&&c.switch_at===50&&c.rotations===9&&
    c.custom.Changing.join()==='switch,station,switch,lag,switch,squeeze,switch,tag',
    'different holdout design')
  return {digest,plan:archive.plan,records:archive.records,c}
}

function receipts(panel){
  const rows=panel.results.origin.filter(r=>r.rot===0)
  check(rows.length===1&&rows[0].ledger.length===100,'wrong origin rotation')
  const input=rows[0].ledger.map(({request:{op,button,stack,actions,sb,bb}},i)=>{
    check(op==='settle'&&sb===3&&bb===6,'unexpected hand')
    return JSON.stringify({op:'complete',button,stack,actions,request_id:i+1})
  }).join('\n')+'\n'
  const lines=execFileSync(binary,[],{input,env:{},encoding:'utf8',timeout:15000,
    maxBuffer:8*1024*1024}).trim().split('\n')
  check(lines.length===100,'truncated public history')
  return lines.map((line,i)=>{
    const {request_id,button,bb,actions,live,saw_flop}=JSON.parse(line)
    check(request_id===i+1&&bb===6&&Array.isArray(actions),'public referee rejected hand')
    return {sequence:i+1,button,bb,actions,live,saw_flop}
  })
}

function empty(){
  return {events:0,hits:0,brier:map(arms,()=>0),logLoss:map(arms,()=>0)}
}
function add(row,y,forecast){
  row.events++
  row.hits+=y
  for(const arm of arms){
    const p=forecast[arm]
    check(p>0&&p<1,'invalid VPIP probability')
    row.brier[arm]+=(p-y)**2
    row.logLoss[arm]-=y?Math.log(p):Math.log1p(-p)
  }
}
function score(publicHands,roles,prior){
  const scores=map(groups,()=>map(Object.keys(windows),empty))
  const book=new Book(),roster=Array.from({length:9},(_,i)=>'observer-local-'+i)
  const memory=map(others,()=>({n:0,h:0}))
  for(const receipt of publicHands){
    const hand=receipt.sequence,table=book.begin({hand,roster})
    // The control retains precisely the same discounted sufficient
    // statistics and VPIP prior, without a change detector or a reset.
    const forecasts=map(others,i=>{
      const {n,h}=memory[i],metric=table.profile(i).metrics.vpip
      check(metric.prior===prior,'prior drifted during holdout')
      return {prior,noReset:(strength*prior+h)/(strength+n),person:metric.mean}
    })
    const observed=handEvents(receipt)
    for(const i of others){
      const [n,y]=observed[i].counts.vpip
      check((n===0||n===1)&&(y===0||y===1)&&y<=n,'invalid VPIP event')
      const row=memory[i]
      row.n=decay*row.n+n
      row.h=decay*row.h+y
      if(!n)continue
      const group=roles[i]==='switch'?'switch':'stable'
      for(const [k,[first,last]] of windowsList)
        if(hand>=first&&hand<=last)add(scores[group][k],y,forecasts[i])
    }
    table.commit(receipt)
  }
  return scores
}

function summarize(rows){
  check(rows.length===48&&rows.every(r=>r.events>0),'missing scoring opportunities')
  const t=critical(rows.length-1,.025)
  function stats(key){
    const rates=map(arms,k=>rows.map(r=>r[key][k]/r.events))
    const delta=k=>blockMean(rates.person.map((v,i)=>v-rates[k][i]),t)
    return {...map(arms,k=>sum(rates[k])/rows.length),
      personMinusPrior:delta('prior'),personMinusNoReset:delta('noReset')}
  }
  return {blocks:rows.length,events:sum(rows.map(r=>r.events)),hits:sum(rows.map(r=>r.hits)),
    brier:stats('brier'),logLoss:stats('logLoss')}
}

function run(dir){
  const code=sources(),workerDigest=hashFile(binary)
  const {digest,plan,records,c}=manifest(dir)
  const prior=new Book().begin({hand:1,roster:Array(9).fill(null)}).profile(0).metrics.vpip.prior
  const hashes=[],blocks=[]
  for(let i=0;i<c.blocks;i++){
    const {hash,data}=read(join(dir,'block-'+i+'.json'))
    check(hash===sha(data)&&data.plan===plan&&data.index===i,'unverified block '+i)
    hashes.push(hash)
    const panels=data.panels.filter(p=>p.label==='Changing'&&p.room===0)
    const order=layout(c.custom.Changing,i)
    check(panels.length===1&&others.every((s,j)=>panels[0].roster.byId[s]===order[j]),'wrong roster')
    blocks.push(score(receipts(panels[0]),panels[0].roster.byId,prior))
  }
  check(sha(hashes)===records,'different holdout ledger')
  check(sha(code)===sha(sources())&&workerDigest===hashFile(binary),'code changed during scoring')
  const results=map(groups,g=>map(Object.keys(windows),w=>summarize(blocks.map(b=>b[g][w]))))
  return {format:'wpk9-bayes-shift-1',archive:digest,plan,records,code,workerDigest,
    lineup:'Changing',arm:'origin',rotation:0,blocks:48,hands:4800,opponentHands:38400,
    groups:{switch:'4 seats: nit 1–50, maniac 51–100',stable:'station, lag, squeeze, tag'},
    windows,metric:'vpip',prior,noReset:{decay,strength},
    primary:'results.switch.post.brier.personMinusPrior',
    method:'Pre-hand probabilities. Loss per eligible event within block, then equal block means. Negative differences favor Book. Paired two-sided 95% t intervals. Secondary comparisons unadjusted.',
    results}
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  check(process.argv.length<=3,'usage: node tools/wpk9_bayes/shift.mjs [DIR]')
  const dir=process.argv[2]?resolve(process.argv[2]):join(root,'.local/wpk2/poolExam')
  process.stdout.write(JSON.stringify(run(dir))+'\n')
}
