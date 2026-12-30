// Simultaneously test the same public river games with three generations.
// Each worker sees only public history, then gets two different mock
// holdings to verify that no private cards affected the public guarantee.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {root,read,hashFile,sha,check,sum,freeze} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {reader} from '../wpk9_recall/controller.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {ids,lanes,auditGame} from './ranges.mjs'

const prefix='versions/wpk9-v2/'
const dir=join(root,prefix,'envelope')
const file=k=>join(dir,k+'.json')
const src=()=>read(join(dir,'../fusion/defense.json'))
const agreed=['B','Fresh','Challenge','Generations','Changing','Transfer']
const inputs=['tools/wpk9_envelope/study.mjs','tools/wpk9_envelope/ranges.mjs',
  'tools/wpk9_envelope/controller.mjs','tools/wpk9_envelope/overlay.py','include/wpk9_envelope/risk.hpp',
  'include/wpk9_balance/plan.hpp','include/wpk9_river/solver.hpp','include/wpk9_river/public.hpp',
  'tools/wpk9_balance/worker.cpp','tools/wpk9_balance/controller.mjs','tools/wpk9_pool/controller.mjs',
  'tools/wpk9_recall/controller.mjs','tools/wpk9_session/controller.mjs','tools/wpk9/run.mjs',
  ...['fusion/defense.json','pool/design.json','pool/snapshots.json','models/t7pd.wpk','history/history.wph',
    'recall/calibrated.wpm','pool/both2.wpk','pool/first.wph','pool/second.wph','sparring/both.wpk'].map(k=>prefix+k)]
const binary=['balance','recall','public','envelope'].map(k=>'build/wpk2_'+k)
const hashes=ks=>Object.fromEntries(ks.map(k=>[k,hashFile(join(root,k))]))
const design=()=>({format:'wpk9-range-uncertainty-1',ids,cap:2,sensitivity:4,splits:8,
  early:80,source:hashes(inputs),newGames:{reference:'origin',panels:agreed,blocks:48,
    clock:'calibrated',first:11,policy:'first heads-up river choice with a legal raise per panel and block in saved order',
    missing:'count and omit empty strata, do not replace'}})

const historic=()=>src().rows.map(({out,probabilities,...q})=>q)
const complete=({button,stack,actions})=>({op:'complete',button,stack,actions})
async function project(p,b,worker,memory){
  for(const g of p.results.origin){
    const seat=(2+g.rot)%9
    for(let j=10;j<g.ledger.length;++j){
      const line=g.ledger[j]
      const action=line.turns.findIndex(t=>t.live===2&&t.street==='river')
      if(action===-1)continue
      const pub=await worker.request(complete(line.request))
      const [step,n]=pub.actions.map((t,i)=>[t,i]).filter(([t])=>t.seat===seat)[action]
      check(step.street===3&&step.action===line.turns[action].action,'public actor mismatch')
      if(!step.can_raise)continue
      let prior
      for(let first=0;first<j;first+=24){
        const events=[]
        for(const h of g.ledger.slice(first,Math.min(j,first+24))){
          const counts=countEvents(await worker.request(complete(h.request)))
          counts[seat]=null
          events.push(counts)
        }
        prior=await memory.request({op:'update',first,seat,events})
      }
      const {button,stack,actions,board}=line.request
      check(prior.completed===j&&board.length===10,'incomplete public record')
      return {label:p.label,block:b.index,rotation:g.rot,completed:j,pot:step.pot,
        view:{seat,button,stack,board,actions:actions.slice(0,n)},trust:prior.strength,counts:prior.counts}
    }
  }
  return null
}
async function projectNew(path){
  const exam=read(join(dir,'../pool/exam.json'))
  const plan=read(join(path,'plan.json'))
  check(exam.config.baseline==='origin'&&exam.config.blocks===48&&exam.verified===1036800&&
    sha(exam.config)===sha(plan.config)&&sha(exam.config.lineups)===sha(agreed),'new table not finalized')
  const worker=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:1800})
  const memory=reader()
  const games=[],digests=[]
  try{
    for(const b of blocks(path,plan)){
      digests.push(sha(b))
      for(const p of b.panels){
        const x=await project(p,b,worker,memory)
        if(x)games.push(x)
      }
    }
    check(sha(digests)===exam.records&&digests.length===48,'wrong exam table')
    return games
  }finally{worker.close();memory.close()}
}
export function summary(rows){
  check(rows.length>0,'no river games')
  const result={n:rows.length}
  for(const [j,k] of ids.entries()){
    const items=rows.map(q=>q.generations[j])
    const mean=f=>sum(items.map(f))/items.length
    const strikes=f=>items.filter(f).length
    const bb=f=>mean(f)/6
    function score(name,index){
      const xs=items.map(g=>g.e[name])
      const hit=f=>items.filter(({ra},i)=>f(xs[i])>ra.budget+1.e-6).length
      const excess=f=>Math.max(0,...items.map(({ra},i)=>f(xs[i])-ra.budget))/6
      const mv=f=>sum(xs.map(f))/(6*items.length)
      return {weight:mean(g=>g.e[name].weight),original:mv(x=>x.original),conditioned:mv(x=>x.conditioned),
        bound:mv(x=>x.bound),peak:mv(x=>x.peak),miss:hit(x=>x.bound),missPrior:hit(x=>x.original),
        missAdapted:hit(x=>x.conditioned),missFour:hit(x=>x.stress4),worstExcess:excess(x=>x.bound),
        missUnbounded:hit(x=>x.peak),nominalGain:bb(g=>g.e[name].modeled-g.ra.modelAnchor),
        fittedGain:bb(g=>g.fit[index]),
        mismatch:strikes(g=>g.transfer.some(x=>x[index]>g.ra.budget+1e-6)),
        maxAlternative:bb(g=>Math.max(...g.transfer.map(x=>x[index])))}
    }
    result[k]={base:score('before',0),protected:score('after',1),budget:bb(g=>g.ra.budget),
      zero:strikes(g=>!g.ra.trust),adjusted:strikes(g=>g.e.extra>0),
      drop:bb(g=>g.change),fitCost:bb(g=>g.fit[0]-g.fit[1])}
  }
  return result
}
function analyze(rows){
  const lineups=[...new Set(rows.map(r=>r.label))]
  return {all:summary(rows),groups:Object.fromEntries(lineups.map(k=>[k,summary(rows.filter(z=>z.label===k))]))}
}
export function verify(data,key){
  const early=key==='development',ref=early?historic():null
  const {rows}=data
  const plan=read(file('plan'))
  check(['development','holdout'].includes(key)&&data.format==='wpk9-robustness-1'&&data.key===key&&
    sha(plan)===sha(design())&&data.plan===hashFile(file('plan'))&&
    sha(Object.keys(data.binary))===sha(binary)&&Object.values(data.binary).every(h=>/^[0-9a-f]{64}$/.test(h))&&
    (early?rows.length===80:rows.length<=288&&data.records===read(join(dir,'../pool/exam.json')).records&&
      data.sample===hashFile(join(dir,'../pool/exam.json'))&&
      sha(data.binary)===sha(read(file('development')).binary)),'invalid river study')
  const seen=new Set()
  for(const [i,{generations,...q}] of rows.entries()){
    const a=q.block+'-'+q.label
    check(!seen.has(a)&&generations.length===3&&
      (early?sha(q)===sha(ref[i]):agreed.includes(q.label)&&q.block>=0&&q.block<48&&q.completed>=10&&
        q.completed<100&&q.view.seat===(q.rotation+2)%9&&q.view.board.length===10&&
        Object.keys(q.view).join()==='seat,button,stack,board,actions')&&
      q.trust.length===9&&q.counts.length===9&&q.counts[q.view.seat].every(x=>x===0),'bad public game')
    seen.add(a)
    for(const g of generations){
      auditGame(g,q.pot)
      check(q.trust[g.ra.rival]===g.ra.trust,'changed signal')
    }
  }
  check(sha(data.result)===sha(analyze(rows)),'changed totals')
  for(const k of ids){
    const s=data.result.all[k]
    check(s.protected.miss===0&&s.base.missPrior===0&&s.protected.missPrior===0&&
      Math.abs(s.drop-(s.base.bound-s.protected.bound))<1.e-7,'incomplete protection')
  }
}
async function run(key,temp,path,replay){
  const early=key==='development'
  check((early||key==='holdout')&&sha(read(file('plan')))===sha(design()),'different design')
  const plan=hashFile(file('plan')),code=hashes(binary),rows=[]
  const games=early?historic():await projectNew(resolve(path))
  const held=early?{}:{sample:hashFile(join(dir,'../pool/exam.json')),records:read(join(dir,'../pool/exam.json')).records}
  const id=sha([games,plan,code,held])
  const runner=lanes()
  try{
    for(const [i,publicGame] of games.entries()){
      const f=join(temp,'row-'+i+'.json')
      if(!existsSync(f))freeze(f,{id,row:await runner.measure(publicGame)})
      const item=read(f),{generations,...q}=item.row
      check(item.id===id&&sha(q)===sha(publicGame)&&Array.isArray(generations),'invalid partial game')
      rows.push(item.row)
      if((i+1)%8===0)console.log(new Date().toISOString(),key,(i+1)+'/'+games.length)
    }
  }finally{runner.close()}
  const data={format:'wpk9-robustness-1',key,plan,binary:code,...held,rows,result:analyze(rows)}
  verify(data,key)
  if(replay)check(sha(data)===sha(read(file(key))),'different replay')
  else freeze(file(key),data)
  console.log('PASS',key,rows.length,'public games x 3 generations')
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,key,temp,path]=process.argv.slice(2)
  if(op==='plan'){
    check(!existsSync(file('development'))&&!existsSync(file('holdout')),'prior result exists')
    freeze(file('plan'),design())
    console.log('Frozen',hashFile(file('plan')))
  }else if(op==='verify'){
    for(const name of key?[key]:['development','holdout']){
      const data=read(file(name))
      verify(data,name)
      console.log('PASS',name,data.rows.length,'public games x 3 generations')
    }
  }else if(['capture','replay'].includes(op)&&temp)await run(key,resolve(temp),path,op==='replay')
  else throw Error('study.mjs plan | verify [KEY] | capture KEY DIR [EXAM] | replay KEY DIR [EXAM]')
}
