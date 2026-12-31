// Retrospective scores only. Never imported by a player or run during a trial.
// node tools/wpk9_recalibrated/analysis.mjs COMPLETED_RUN
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {isMainThread,Worker,workerData,parentPort} from 'node:worker_threads'
import {root,name,check,read,sha,hashFile,sum} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const moving=['Swaps','Reverse','Wave'],labels=[...moving,'R']
const slices=['first20','next30','next50','remaining']
const scopeKeys=['all','post',...slices,...labels]
const by=(list,fn)=>Object.fromEntries(list.map(k=>[k,fn(k)]))
const total=(xs,k)=>sum(xs.map(x=>x[k]))
const close=(a,b)=>Math.abs(a-b)<1e-7
// LCM of the three runout counts. Keep paired signs and exact ties even
// when two arms have different mixtures of preflop, flop and turn all-ins.
const units=1391280,bb=6
const counts=[278256,465,30]
const code=()=>({script:hashFile(import.meta.filename),driver:hashFile(join(root,'tools/wpk9_v2/runouts.mjs')),
  solver:hashFile(join(root,'build/wpk2_runouts')),rating:hashFile(join(root,'tools/wepoker9_rating.mjs'))})

function integrate(block,c){
  const deals=Array.from({length:c.hands},(_,i)=>pack(c,block.index,i))
  const digest=createHash('sha256').update(deals.join('')).digest('hex')
  const batch=[],targets=[],cache=new Map(),arms=Object.keys(c.arms),data={}
  for(const p of block.panels){
    data[p.label]=by(arms,id=>{
      const row=p.results[id][0],hero=(row.rot+2)%9
      check(row.cards===digest&&row.history.length===c.hands,'unexpected physical deals')
      return row.history.map(([net,,,,,,,showdown],i)=>{
        const e=row.ledger[i],q=e.request
        check(e.net[hero]===net,'different hero net')
        const cell={raw:net,adjusted:net*units,showdowns:Number(!!showdown),early:0,runouts:0}
        if(!showdown)return cell
        const cards=deals[i]
        check(q.show[hero]&&q.board===cards.slice(36)&&
          q.show.every((h,s)=>h===null||h===cards.slice(4*s,4*s+4)),'showdown mismatch')
        const request=[p.room,hero,q.button,q.stack,q.actions,cards,net,e.fee]
        // Reuse identical solver requests but keep every paired observation.
        const key=JSON.stringify(request)
        if(!cache.has(key)){
          cache.set(key,batch.length)
          batch.push(request)
          targets.push([])
        }
        targets[cache.get(key)].push(cell)
        return cell
      })
    })
  }
  const results=evaluate(batch)
  check(results.length===batch.length,'missing conditional results')
  for(const [i,r] of results.entries())if(r!==null){
    const [street,n,chips,actual,min,max]=r
    check(n===counts[street]&&Number.isSafeInteger(chips)&&batch[i][6]===actual&&
      min<=actual&&actual<=max&&min*n<=chips&&chips<=max*n,'invalid conditional payoff')
    for(const x of targets[i])Object.assign(x,{adjusted:chips*(units/n),early:1,runouts:n})
  }
  return {digest,data:compact(c,data)}
}
function worker({dir,plan,digests,lane,jobs}){
  for(let b=lane;b<plan.config.blocks;b+=jobs){
    const block=loadBlock(dir,plan,b)
    check(sha(block)===digests[b],'ledger changed')
    parentPort.postMessage({b,...integrate(block,plan.config)})
  }
}

// One entry per panel and arm within a block. Store only session totals.
function windows(c){
  const cut=c.switch_at,end=c.hands
  check(cut>=1&&end>cut+100,'insufficient post-change hands')
  return {all:[0,end],post:[cut,end],first20:[cut,cut+20],next30:[cut+20,cut+50],
    next50:[cut+50,cut+100],remaining:[cut+100,end]}
}
export function compact(c,data){
  const ranges=windows(c)
  return by(labels,g=>by(Object.keys(c.arms),id=>{
    const rows=data[g][id]
    check(rows.length===c.hands,'partial session')
    return by(Object.keys(ranges),w=>{
      const [lo,hi]=ranges[w],v=rows.slice(lo,hi)
      return by(['raw','adjusted','showdowns','early','runouts'],k=>total(v,k))
    })
  }))
}
function paired(v,denom,t){
  const rate=x=>x*100/denom,diffs=v.map(rate),net=sum(v)
  check(v.every(Number.isSafeInteger)&&Number.isSafeInteger(net),'paired precision lost')
  const loo=v.map(x=>net-x),n=v.length
  const count=(xs,s)=>xs.filter(x=>Math.sign(x)===s).length
  return {...blockMean(diffs,t),diffs,wins:count(v,1),losses:count(v,-1),ties:count(v,0),
    leaveOneOut:{min:rate(Math.min(...loo))/(n-1),max:rate(Math.max(...loo))/(n-1),
      positive:count(loo,1),negative:count(loo,-1),zero:count(loo,0),
      sameDirection:net!==0&&count(loo,Math.sign(net))===n}}
}
function arm(xs,metric,length,scale){
  const values=xs.map(x=>x[metric]).sort((a,b)=>a-b)
  const sessions=xs.length,hands=length*sessions,net=sum(values)
  check(values.every(Number.isSafeInteger)&&Number.isSafeInteger(net),'session precision lost')
  const whole=Math.floor(sessions/20),extra=sessions%20
  const worst=20*sum(values.slice(0,whole))+(extra?extra*values[whole]:0)
  return {sessions,hands,bb100:net*100/(scale*hands),worstSessionBB:values[0]/scale,
    es5LossBB:-worst/(scale*sessions),showdowns:total(xs,'showdowns'),
    early:total(xs,'early'),runouts:total(xs,'runouts')}
}
export function summarize(c,rows,candidate){
  const ids=Object.keys(c.arms),refs=ids.filter(k=>k!==candidate),ranges=windows(c)
  check(c.blocks>1&&rows.length===c.blocks&&ids.includes(candidate)&&refs.length===2,'unexpected sample')
  const t=critical(c.blocks-1,.025)
  const report=by(['raw','adjusted'],metric=>by(scopeKeys,key=>{
    const scale=bb*(metric==='raw'?1:units)
    const groups=key==='all'?labels:labels.includes(key)?[key]:moving
    const window=key==='R'?'all':moving.includes(key)?'post':key
    const [lo,hi]=ranges[window],length=hi-lo
    const sessions=by(ids,id=>rows.map(b=>groups.map(g=>b[g][id][window])))
    const arms=by(ids,id=>arm(sessions[id].flat(),metric,length,scale))
    const perBlock=by(ids,id=>sessions[id].map(xs=>total(xs,metric)))
    const delta=by(refs,base=>{
      const diffs=perBlock[candidate].map((v,b)=>v-perBlock[base][b])
      const r=paired(diffs,length*groups.length*scale,t)
      check(close(r.mean,arms[candidate].bb100-arms[base].bb100),'paired rate mismatch')
      return r
    })
    return {arms,delta}
  }))
  for(const v of Object.values(report)){
    for(const id of ids){
      const post=v.post.arms[id],parts=slices.map(k=>v[k].arms[id])
      check(['hands','early','runouts','showdowns'].every(k=>post[k]===total(parts,k))&&
        close(post.bb100,sum(parts.map(p=>p.bb100*p.hands))/post.hands),'nonadditive time windows')
    }
    for(const k of refs)for(const [i,x] of v.post.delta[k].diffs.entries()){
      const weighted=sum(slices.map(w=>v[w].delta[k].diffs[i]*v[w].arms[k].hands))/v.post.arms[k].hands
      check(close(x,weighted)&&close(x,sum(moving.map(g=>v[g].delta[k].diffs[i]))/3),'different block weights')
    }
  }
  return report
}
function reconcile(raw,saved,ids,candidate){
  for(const k of ['all','post',...labels]){
    const original=saved[k]??saved.panels[k][k==='R'?'all':'post']
    for(const id of ids)for(const field of ['hands','sessions','bb100','worstSessionBB','es5LossBB'])
      check(close(raw[k].arms[id][field],original.arms[id][field]),'raw '+k+' mismatch')
    for(const [base,d] of Object.entries(raw[k].delta)){
      check(d.diffs.every((x,b)=>close(x,original.delta[candidate].diffs[b]-
        (base==='active'?0:original.delta[base].diffs[b]))),'different paired scores')
    }
  }
  for(const id of ids){
    const pooled=k=>sum(moving.map(g=>saved.panels[g][k].arms[id].bb100))/3
    check(close(raw.first20.arms[id].bb100,pooled('first20'))&&
      close(raw.next30.arms[id].bb100,(5*pooled('first50')-2*pooled('first20'))/3),'early window mismatch')
  }
}
async function run(folder){
  check(name(folder),'provide a completed trial name')
  const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),c=plan.config
  const {scores,planHash,digests,verified}=read(join(dir,'result.json'))
  const ids=Object.keys(c.arms)
  const pilot=c.phase==='pilot'&&ids.includes('initiative')&&ids.includes('recover')
  const candidate=pilot?'initiative':'calibrated'
  check(c.history==='ledger'&&c.room_ids.join()==='0'&&c.balance==='carry'&&c.rotations===1&&
    ids.length===3&&c.baseline==='active'&&ids.includes('active')&&
    (pilot||ids.includes('hybrid')&&ids.includes('calibrated'))&&
    c.lineups.length===4&&labels.every(k=>c.lineups.includes(k))&&
    planHash===sha(plan)&&c.blocks>1&&digests.length===c.blocks&&
    verified===c.blocks*c.hands*ids.length*labels.length,'need a completed three-arm match')
  const jobs=Math.min(c.blocks,pilot?2:6),identity=code(),rows=[],decks=new Set()
  await Promise.all(Array.from({length:jobs},(_,lane)=>new Promise((ok,fail)=>{
    const w=new Worker(import.meta.filename,{workerData:{dir,plan,digests,lane,jobs}})
    w.on('message',({b,digest,data})=>{rows[b]=data;decks.add(digest)})
    w.once('error',fail)
    w.once('exit',status=>status?fail(Error('worker exit '+status)):ok())
  })))
  check(rows.filter(Boolean).length===c.blocks&&decks.size===c.blocks&&sha(code())===sha(identity),
    'partial, duplicated or altered trial')
  const report=summarize(c,rows,candidate)
  reconcile(report.raw,scores,ids,candidate)
  const result={format:'wpk9-recalibrated-analysis-1',planHash,records:sha(digests),...identity,
    phase:c.phase,verified,blocks:c.blocks,hands:c.hands,switchAt:c.switch_at,candidate,
    windows:by(slices,k=>{const [lo,hi]=windows(c)[k];return [lo+1,hi]}),
    method:{
      scope:'all includes four complete panels. R is the stable full session. Swaps, Reverse and Wave are post only. post and the four time windows average the three changing panels within block using the common cut.',
      paired:'Candidate minus each reference in BB/100. One independent paired difference per physical deck block. Two-sided 95% Student t intervals without multiplicity adjustment. Wins, losses and ties count deck blocks. Leave-one-out deletes a whole block.',
      tails:'Descriptive only. Sort individual panel session nets in BB separately for raw and adjusted. worstSessionBB is the minimum net. es5LossBB is minus the mean of the lowest 5%, including the fractional final session.',
      adjusted:'Retrospective conditional expectation for early locked showdowns only. Enumerate legal remaining boards given all nine hole hands and the board so far. Keep realized actions, fees and later starting stacks fixed. This does not simulate a different continuation. early and runouts count per arm and panel, including shared deals.',
      pilot:pilot?'Development compatibility check only. Initiative compared to active and recover.':null
    },...report}
  process.stdout.write(JSON.stringify(result)+'\n')
}
if(!isMainThread)worker(workerData)
else if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  check(process.argv.length===3,'usage: node tools/wpk9_recalibrated/analysis.mjs NAME')
  await run(process.argv[2])
}
