// Prequential scoring on the frozen 400-hand sessions. Seat numbers are
// relabeled *after* the public referee verifies the original action order.
// This tests attribution, not how a different position would change play.
import {closeSync,openSync,readFileSync,readSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads'
import {check,hashFile,read,root,sha,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {Book} from './model.mjs'
import {handEvents} from './events.mjs'

const metrics=['vpip','pfr','threeBet','foldCbet','fold3bet','wtsd','af']
const arms=['prior','person','seat','partial']
const labels=['R','Moves','Network','PoolMix']
const groups=['all',...labels,'MovesSwitch','MovesStable']
const windows={all:[1,400],early:[1,200],immediate:[201,250],late:[251,400]}
const judge=join(root,'build/wpk2_public')
const hero=2,opponents=[0,1,3,4,5,6,7,8]
const same=[0,1,2,3,4,5,6,7,8],swap=[1,0,2,4,3,6,5,8,7]
const roster=same.map(i=>'guest-'+i)
const map=(xs,fn)=>Object.fromEntries(xs.map(x=>[x,fn(x)]))
const sourceHashes=()=>map(['model.mjs','events.mjs','replay.mjs','../wepoker9_stats.mjs',
  '../wepoker9_roster.mjs','../wpk9_session/controller.mjs','../wpk9_session/public.cpp'],
  name=>hashFile(join(import.meta.dirname,name)))

function manifest(dir){
  const version=join(root,'versions/wpk9-v2')
  const file='fusion/endurance.json'
  const digest=readFileSync(join(version,'SHA256SUMS'),'utf8').split(/\r?\n/)
    .find(line=>line.endsWith('  '+file))?.slice(0,64)
  check(hashFile(join(version,file))===digest,'unverified endurance archive')
  const result=read(join(version,file)),c=result.config
  check(c.blocks===32&&c.hands===400&&c.switch_at===200&&c.rotations===9&&
    c.lineups.join()===labels.join()&&result.verified===result.replayed&&
    sha(read(join(dir,'result.json')))===sha(result)&&
    sha(read(join(dir,'plan.json')))===result.plan,'different endurance study')
  // Authenticate the full list before scoring even a one-block smoke test.
  const hashes=Array.from({length:c.blocks},(_,i)=>{
    const fd=openSync(join(dir,'block-'+i+'.json'),'r')
    const head=Buffer.alloc(90)
    try{readSync(fd,head)}finally{closeSync(fd)}
    return /^\{"hash":"([0-9a-f]{64})"/.exec(head.toString())?.[1]
  })
  check(sha(hashes)===result.records,'ledger manifest mismatch')
  return {digest,plan:result.plan,records:result.records,hashes}
}

function publicReceipts(panel){
  const rows=panel.results.fusion.filter(x=>x.rot===0)
  check(rows.length===1&&rows[0].ledger.length===400,'missing fusion rotation')
  const input=rows[0].ledger.map(({request:{op,sb,bb,button,stack,actions}},i)=>{
    check(op==='settle'&&sb===3&&bb===6,'unexpected room or unsettled hand')
    return JSON.stringify({op:'complete',button,stack,actions,request_id:i+1})
  }).join('\n')+'\n'
  const lines=execFileSync(judge,[],{input,env:{},timeout:15000,encoding:'utf8',
    maxBuffer:16*1024*1024}).trim().split('\n')
  check(lines.length===400,'truncated public replay')
  return lines.map((line,i)=>{
    const {request_id,button,bb,actions,live,saw_flop}=JSON.parse(line)
    check(request_id===i+1&&bb===6&&Array.isArray(actions),'public referee rejected hand')
    return {sequence:i+1,button,bb,actions,live,saw_flop}
  })
}
function relabel(receipt){
  return {...receipt,button:swap[receipt.button],live:receipt.live.map(i=>swap[i]),
    actions:receipt.actions.map(e=>({...e,seat:swap[e.seat]}))}
}

function empty(){
  return {n:0,hits:0,missing:0,misassigned:0,brier:[0,0,0,0],log:[0,0,0,0]}
}
function score(row,n,h,ps,missing,misassigned){
  row.n+=n
  row.hits+=h
  if(missing)row.missing+=n
  if(misassigned)row.misassigned+=n
  for(let i=0;i<arms.length;i++){
    const p=ps[i]
    check(p>0&&p<1,'invalid probability')
    row.brier[i]+=h*(1-p)**2+(n-h)*p**2
    row.log[i]-=h*Math.log(p)+(n-h)*Math.log1p(-p)
  }
}
function replayBlock(dir,index,{plan,hashes}){
  const {hash,data}=read(join(dir,'block-'+index+'.json'))
  check(hash===hashes[index]&&sha(data)===hash&&data.plan===plan&&data.index===index&&
    data.panels.map(p=>p.label).join()===labels.join(),'unverified block '+index)
  const scores=map(groups,()=>map(Object.keys(windows),()=>map(metrics,empty)))
  let matches=0,masked=0
  for(const panel of data.panels){
    const moves=panel.label==='Moves'
    const changed=new Set(opponents.filter(i=>panel.roster.byId[i]==='switch'))
    check(!moves||changed.size===4,'different change schedule')
    const ref=new Book(),person=new Book(),seat=new Book(),partial=new Book()
    for(const facts of publicReceipts(panel)){
      const hand=facts.sequence,switched=hand>200
      const period=switched?(hand<=250?'immediate':'late'):'early'
      const slots=switched?swap:same,people=slots.map(i=>roster[i])
      // Two opponents lack an identifier for 50 hands. Hold the masked
      // pair fixed within a block and rotate the pair between blocks.
      const limited=people.map((id,s)=>period==='immediate'&&s!==hero&&
        opponents.indexOf(slots[s])%4===index%4?null:id)
      const reference=ref.begin({hand,roster})
      const correct=person.begin({hand,roster:people})
      const misplaced=seat.begin({hand,roster})
      const uncertain=partial.begin({hand,roster:limited})
      const targets=handEvents(facts)
      for(const i of opponents){
        const s=slots[i],missing=limited[s]===null
        const a=reference.profile(i),b=correct.profile(s)
        const bad=misplaced.profile(s),mixed=uncertain.profile(s)
        check(a.hands===b.hands&&a.trust===b.trust&&a.resets===b.resets&&
          Object.keys(a.types).every(name=>a.types[name]===b.types[name]),
          'trust or type changed after relabeling')
        const sections=['all',panel.label]
        if(moves)sections.push(changed.has(i)?'MovesSwitch':'MovesStable')
        if(missing){
          check(mixed.trust===0&&mixed.hands===0,'unresolved identity inherited a profile')
          masked++
        }
        for(const k of metrics){
          const m=b.metrics[k],base=a.metrics[k],q=bad.metrics[k],u=mixed.metrics[k]
          check(m.mean===base.mean&&m.n===base.n&&m.prior===base.prior&&m.weight===base.weight,
            'identity prediction changed after relabeling')
          check(m.prior===q.prior&&m.prior===u.prior,'inconsistent prior')
          if(!switched)check(q.mean===m.mean&&u.mean===m.mean,'controls diverged before swap')
          if(missing)check(u.n===0&&Math.abs(u.mean-u.prior)<1e-12,'non-prior missing identity')
          matches++
          const [n,h]=targets[i].counts[k]
          if(!n)continue
          const ps=[m.prior,m.mean,q.mean,u.mean]
          for(const g of sections){
            score(scores[g].all[k],n,h,ps,missing,s!==i)
            score(scores[g][period][k],n,h,ps,missing,s!==i)
          }
        }
      }
      // Do not expose this hand to any learner before all opponents have
      // been scored. Only on this line does the public observation enter.
      const observed=switched?relabel(facts):facts
      reference.commit(facts)
      correct.commit(observed)
      misplaced.commit(observed)
      uncertain.commit(observed)
    }
  }
  check(matches===400*4*8*metrics.length&&masked===50*4*2,'incomplete identity audit')
  return {scores,matches,masked}
}

function aggregate(blocks){
  // Every block is one observation. Average each loss per eligible event
  // within block, then compare paired blocks (never independent seats).
  const usable=blocks.filter(b=>b.n>0)
  const count=usable.length,events=sum(usable.map(x=>x.n))
  if(!count)return {events:0,blocks:0}
  const t=count>1?critical(count-1,.025):null
  function summarize(loss){
    const rows=usable.map(b=>b[loss].map(x=>x/b.n))
    const mean=map(arms,name=>sum(rows.map(r=>r[arms.indexOf(name)]))/count)
    const paired=(a,b)=>blockMean(rows.map(r=>r[a]-r[b]),t)
    return {...mean,priorMinusPerson:paired(0,1),seatMinusPerson:paired(2,1),partialMinusPerson:paired(3,1)}
  }
  return {events,blocks:count,hits:sum(usable.map(x=>x.hits)),
    partialCoverage:1-sum(usable.map(x=>x.missing))/events,
    seatWrongBinding:sum(usable.map(x=>x.misassigned))/events,
    brier:summarize('brier'),logLoss:summarize('log')}
}

async function run(){
  const args=process.argv.slice(2)
  const dir=args[0]&&!args[0].startsWith('--')?resolve(args.shift()):join(root,'.local/wpk2/endurance')
  let count=32,jobs=2
  while(args.length){
    const key=args.shift(),value=Number(args.shift())
    check(Number.isInteger(value)&&value>0,'expected positive integer')
    if(key==='--blocks'&&value<=32)count=value
    else if(key==='--jobs'&&value<=4)jobs=value
    else throw Error('usage: node tools/wpk9_bayes/replay.mjs [DIR] [--blocks 1..32] [--jobs 1..4]')
  }
  check(swap[hero]===hero&&opponents.every(s=>swap[s]!==s&&swap[swap[s]]===s),'invalid swap')
  const source=manifest(dir),chunks=Array(count),code=sourceHashes(),workerDigest=hashFile(judge)
  let cursor=0
  async function lane(){
    while(cursor<count){
      const index=cursor++
      chunks[index]=jobs===1||count===1?replayBlock(dir,index,source):await new Promise((ok,fail)=>{
        const worker=new Worker(import.meta.filename,{workerData:{dir,index,source}})
        let result
        worker.on('message',x=>{result=x})
        worker.on('error',fail)
        worker.on('exit',n=>n===0&&result?ok(result):fail(Error('failed replay block '+index)))
      })
      process.stderr.write('verified and scored block '+index+'\n')
    }
  }
  await Promise.all(Array.from({length:Math.min(jobs,count)},lane))
  check(sha(code)===sha(sourceHashes())&&workerDigest===hashFile(judge),'model or referee changed during replay')
  const results=map(groups,g=>map(Object.keys(windows),w=>map(metrics,k=>
    aggregate(chunks.map(b=>b.scores[g][w][k])))))
  const out={format:'wpk9-bayes-replay-1',status:count===32?'complete':'smoke',
    archive:source.digest,records:source.records,blocks:count,rotation:0,arm:'fusion',
    hands:count*4*400,opponentHands:count*4*400*8,windows,
    primary:'vpip',loss:'Within-block opportunity averages, then equal block means. Ordinary paired 95% t intervals. Natural log.',
    af:'Aggressive actions / (aggressive actions + calls) postflop; not odds.',
    audit:'Synthetic seat relabeling after hand 200; not counterfactual play. Hero fixed. Partial masks 2/8 opponents for hands 201-250.',
    swap,identityPredictionChecks:sum(chunks.map(b=>b.matches)),unknownSeatChecks:sum(chunks.map(b=>b.masked)),
    code,workerDigest,
    results}
  process.stdout.write(JSON.stringify(out)+'\n')
}
if(!isMainThread){
  const {dir,index,source}=workerData
  parentPort.postMessage(replayBlock(dir,index,source))
}else if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename)await run()
