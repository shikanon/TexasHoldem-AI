// Four-policy, pre-specified local pilot. "plan" prints the complete design
// without starting workers. "run NAME" writes private ledgers and a summary
// under .local/wpk2/NAME. "verify NAME" replays all settlements. "publish
// NAME" replays again, then copies only anonymous aggregates to reports/.
// "check" validates the public report without raw ledgers or native binaries.
import {join,resolve} from 'node:path'
import {mkdirSync,realpathSync,writeFileSync} from 'node:fs'
import {root,check,freeze,read,normalize,sha,hashFile,provenance,sum,line} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {league} from '../wpk9_field/league.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {players} from '../wpk9_fusion/controller.mjs'
import {bayesLineup} from './controller.mjs'
import {adaptiveLineup} from './adaptive_controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const artifact=join(root,'reports/wpk9-adaptive-match.json')
const arm=binary=>({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/'+binary})
const c=normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',balance:'carry',
  seed:1423907615,blocks:6,rotations:9,hands:100,jobs:4,room_ids:[0],primary:'R',
  lineups:['R','Swaps'],switch_at:50,
  custom:{Swaps:['switch','switch','guide_draw','switch','trap','fit','station','switch']},
  baseline:'plain',arms:{plain:arm('wpk2_combined'),active:arm('wpk2_fusion'),
    bayes:arm('wpk2_fusion'),adaptive:arm('wpk2_adaptive')}})
const ids=Object.keys(c.arms),bases=ids.filter(id=>id!=='adaptive')
const family=bases.length*(c.lineups.length+1)
const design={
  seed:c.seed,blocks:c.blocks,rotations:c.rotations,handsPerSession:c.hands,jobs:c.jobs,
  distinctDeals:c.blocks*c.hands,budgetMs:c.budget_ms,searchIterations:c.iterations,
  totalReplays:c.blocks*c.rotations*c.hands*c.lineups.length*ids.length,
  room:'0 · 3/6 · 3 ante each · 100 BB · carry · 3% on flop capped at 18',
  policies:ids,lineups:Object.fromEntries(c.lineups.map(k=>[k,line(c,k)])),
  switch:'Each switch seat plays nit through hand 50, maniac from hand 51. Each hundred-hand session starts with an empty memory and fixed seats.',
  comparison:'adaptive minus each of plain, active and bayes. Pair within block and rotation, then average over nine seats. Pool both lineups within each block.',
  intervals:'Two-sided t intervals on six independent blocks, ordinary 95% and Bonferroni simultaneous 95% across all nine paired contrasts. Pilot only.',
  risk:'Worst session and fractional worst 5% average loss in BB are descriptive. Tail uncertainty is not estimated.',
  activity:'mixed counts positive weights, moved counts nonzero probability changes (TV > 0), changed counts action differences from the same-state, same-draw reference. through10 and through50 count cumulative decisions. Latency covers decisions including host checks, excluding settlement.',
  family
}
const files=['tools/wpk9_bayes/adaptive_match.mjs','tools/wpk9_bayes/adaptive_controller.mjs',
    'tools/wpk9_bayes/adaptive.mjs','tools/wpk9_bayes/adaptive_priors.json','tools/wpk9_bayes/adaptive.cpp',
    'tools/wpk9_bayes/controller.mjs','tools/wpk9_bayes/model.mjs','tools/wpk9_bayes/events.mjs',
    'tools/wpk9_session/controller.mjs','tools/wpk9_fusion/controller.mjs','tools/wpk9_combined/controller.mjs',
    'tools/wpk9_field/league.mjs','tools/wpk9_v2/engine.mjs','tools/wpk9/ledger.mjs',
    'tools/wpk9/opponents.mjs','tools/wpk9/play.mjs','tools/wpk9/run.mjs','tools/wepoker9_rating.mjs',
    'build/wepoker9','build/wpk2_memory','versions/wpk9-v2/history/history.wph',
    'versions/wpk9-v2/table/table.wpt','versions/wpk9-v2/table/paired.json']
function identity(){
  return {design,files:Object.fromEntries(files.map(f=>[f,hashFile(join(root,f))]))}
}

// Each rotation and each arm receives a fresh observer. Seat identities
// persist only through this one synthetic session. Agents have no access to
// opponent role labels, settlements, held-out scores or unobserved cards.
function lane(){
  const fixed=players(['plain','active'])
  let current
  return {
    primary:{decide:(q,legal)=>current.play(q,legal)},
    session(id,seat){
      check(!current&&ids.includes(id),'overlapping sessions')
      const x=id==='adaptive'?adaptiveLineup():id==='bayes'?bayesLineup():null
      const agent=x?x.players[seat]:fixed.session(id,seat)
      const primary=x?agent:fixed.primary
      let next=1
      const trace={considered:0,mixed:0,moved:0,changed:0,weight:0,tv:0,firstMixed:null,firstChanged:null,
        through10:{mixed:0,moved:0,changed:0},through50:{mixed:0,moved:0,changed:0}}
      const add=k=>{
        trace[k]++
        if(next<=10)trace.through10[k]++
        if(next<=50)trace.through50[k]++
      }
      const session={
        async play(q,legal){
          check(seat===q.seat&&current===session,'wrong active seat')
          const r=await primary.decide(q,legal)
          if(id!=='plain'&&!r.fallback){
            const f=r.fusion
            check(f&&f.weight>=0&&f.weight<=1&&f.tv>=0&&f.tv<=1&&r.actions.includes(f.base),'invalid fusion trace')
            if(f.considered)trace.considered++
            if(f.weight>0){
              add('mixed')
              trace.firstMixed??=next
              trace.weight+=f.weight
            }
            if(f.tv>0){
              add('moved')
              trace.tv+=f.tv
            }
            if(f.base!==r.action){
              check(f.weight>0,'unexpected deviation from reference')
              trace.firstChanged??=next
              add('changed')
            }
          }
          return r
        },
        async decide({q,base,sequence}){
          check(next===sequence&&q.seat===seat&&base.actor===seat,'unsynchronized decision')
          return {action:base.action}
        },
        observe(receipt){
          check(next===receipt.sequence,'unsynchronized hand')
          if(x)x.complete(receipt)
          else agent.observe(receipt)
          next++
        },
        stats(){
          const a=agent.stats()
          check(a.hands===next-1&&a.seat===seat&&trace.considered===(a.signals.count??0)&&
            trace.changed===(a.changed??0)&&trace.mixed<=trace.considered,'observer totals')
          return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace}
        },
        close(){
          current=null
          if(x)x.close()
          else agent.close()
        }
      }
      current=session
      return session
    },
    close(){current?.close();fixed.close()}
  }
}

const mean=v=>sum(v)/v.length
const ordered=xs=>xs.sort((a,b)=>a-b)
const first=xs=>xs.length?Math.min(...xs):null
const byArm=fn=>Object.fromEntries(ids.map(id=>[id,fn(id)]))
function summarizeArm(groups){
  const rows=groups.flat()
  const blockBB100=groups.map(g=>mean(g.map(r=>r.chips/6)))
  const halves=[0,50].map(i=>mean(rows.map(r=>sum(r.history.slice(i,i+50).map(x=>x[0]))/3)))
  const times=ordered(rows.flatMap(r=>r.times))
  const latency=q=>times[Math.ceil(q*times.length)-1]/1000
  const total=k=>sum(rows.map(r=>r.search[k]))
  const observations=rows.map(r=>r.stats.adapters[(2+r.rot)%9])
  check(observations.every((a,i)=>a.hands===c.hands&&a.decisions+a.fallbacks===rows[i].search.decisions&&
    a.fallbacks===rows[i].search.fallbacks),'incomplete observer record')
  const count=k=>sum(observations.map(a=>a.trace[k]))
  const through=key=>Object.fromEntries(['mixed','moved','changed'].map(k=>[k,sum(observations.map(a=>a.trace[key][k]))]))
  const onset=k=>ordered(observations.map(a=>a.trace[k]).filter(i=>i!==null))
  const starts=onset('firstMixed')
  const net=ordered(rows.map(r=>r.chips/6)),mass=net.length*.05
  const loss=-sum(net.map((n,i)=>n*Math.max(0,Math.min(1,mass-i))))/mass
  return {sessions:rows.length,hands:rows.length*c.hands,bb100:mean(blockBB100),blockBB100,
    first50BB100:halves[0],last50BB100:halves[1],worstSessionBB:net[0],descriptiveES5LossBB:loss,
    decisions:total('decisions'),timeouts:total('timeouts'),limited:total('limited'),fallbacks:total('fallbacks'),
    p99Ms:latency(.99),maxMs:latency(1),considered:count('considered'),mixed:count('mixed'),
    moved:count('moved'),changed:count('changed'),meanWeightWhenMixed:count('mixed')?count('weight')/count('mixed'):null,
    meanTvPerDecision:count('tv')/total('decisions'),through10:through('through10'),through50:through('through50'),
    firstMixedHand:first(starts),sessionsMixed:starts.length,firstChangeHand:first(onset('firstChanged'))}
}
function contrasts(arms){
  return Object.fromEntries(bases.map(id=>{
    const v=arms.adaptive.blockBB100.map((a,i)=>a-arms[id].blockBB100[i])
    return [id,{ordinary95:blockMean(v,critical(c.blocks-1,.025)),
      simultaneous95:blockMean(v,critical(c.blocks-1,.025/family))}]
  }))
}
async function summarize(dir,plan){
  const verified=await verifyLedger(dir,plan)
  const records=[...blocks(dir,plan)]
  const scope=indices=>{
    const arms=byArm(id=>summarizeArm(records.map(b=>indices.flatMap(i=>b.panels[i].results[id]))))
    return {arms,adaptiveMinus:contrasts(arms)}
  }
  const panels=c.lineups.map((label,i)=>({label,...scope([i])}))
  const all=scope(c.lineups.map((_,i)=>i))
  const worstLineup=byArm(id=>panels.reduce((a,b)=>a.arms[id].bb100<b.arms[id].bb100?a:b).label)
  return {format:'wpk9-adaptive-pilot-1',eligibleForPromotion:false,design,
    plan:sha(plan),records:sha(records.map(sha)),verified,programs:plan.extension.files,
    policies:Object.fromEntries(ids.map(id=>[id,hashFile(join(root,c.arms[id].binary))])),
    panels,all,worstLineup}
}
const close=(a,b)=>Math.abs(a-b)<1e-8
function validate(r){
  check(r.format==='wpk9-adaptive-pilot-1'&&r.eligibleForPromotion===false&&sha(r.design)===sha(design)&&
    r.verified===design.totalReplays&&r.panels.map(p=>p.label).join()===c.lineups.join(),'unexpected pilot')
  check(sha(Object.keys(r.programs))===sha(files)&&sha(Object.keys(r.policies))===sha(ids)&&
    [r.plan,r.records,...Object.values(r.programs),...Object.values(r.policies)].every(x=>/^[0-9a-f]{64}$/.test(x)),
    'invalid pilot identity')
  for(const path of files)if(path.startsWith('tools/'))
    check(hashFile(join(root,path))===r.programs[path],'stale pilot source '+path)
  for(const scope of [...r.panels,r.all]){
    check(sha(contrasts(scope.arms))===sha(scope.adaptiveMinus),'paired interval mismatch')
    for(const id of ids){
      const a=scope.arms[id]
      check(a.sessions===c.blocks*c.rotations*(scope===r.all?c.lineups.length:1)&&
        a.hands===a.sessions*c.hands&&a.blockBB100.length===c.blocks&&close(a.bb100,mean(a.blockBB100))&&
        close(a.bb100,(a.first50BB100+a.last50BB100)/2)&&a.changed<=a.moved&&a.moved<=a.mixed&&a.mixed<=a.considered&&
        ['mixed','moved','changed'].every(k=>0<=a.through10[k]&&a.through10[k]<=a.through50[k]&&a.through50[k]<=a[k])&&
        a.considered<=a.decisions&&a.timeouts<=a.fallbacks&&a.p99Ms<=a.maxMs&&
        (a.mixed?a.firstMixedHand>=1&&a.firstMixedHand<=c.hands:a.firstMixedHand===null),'invalid arm totals')
    }
  }
  for(const id of ids){
    const a=r.all.arms[id],parts=r.panels.map(p=>p.arms[id])
    for(const key of ['hands','sessions','decisions','considered','mixed','moved','changed','sessionsMixed','fallbacks','timeouts','limited'])
      check(a[key]===sum(parts.map(x=>x[key])),'panel totals differ')
    for(const key of ['through10','through50'])for(const k of ['mixed','moved','changed'])
      check(a[key][k]===sum(parts.map(x=>x[key][k])),'early-session totals differ')
    for(const key of ['firstMixedHand','firstChangeHand'])
      check(a[key]===first(parts.map(x=>x[key]).filter(v=>v!==null)),'inconsistent onset')
    check(['first50BB100','last50BB100'].every(k=>close(a[k],mean(parts.map(x=>x[k]))))&&
      a.worstSessionBB===Math.min(...parts.map(x=>x.worstSessionBB))&&a.maxMs===Math.max(...parts.map(x=>x.maxMs))&&
      a.blockBB100.every((v,i)=>close(v,mean(parts.map(x=>x.blockBB100[i]))))&&
      r.panels.find(p=>p.label===r.worstLineup[id]).arms[id].bb100===Math.min(...parts.map(x=>x.bb100)),
      'inconsistent pooled results')
  }
}

const [mode,name,...extra]=process.argv.slice(2)
const needsName=['run','verify','publish'].includes(mode)
check(!extra.length&&(needsName?typeof name==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name):
  ['plan','check'].includes(mode)&&name===undefined),'adaptive_match.mjs plan | run NAME | verify NAME | publish NAME | check')
if(mode==='plan')console.log(JSON.stringify(design,null,2))
else if(mode==='check'){
  validate(read(artifact))
  console.log('PASS offline adaptive pilot summaries and paired intervals')
}else{
  const parent=join(root,'.local/wpk2'),dir=join(parent,name)
  if(mode==='run'){
    mkdirSync(parent,{recursive:true})
    check(realpathSync(parent)===parent,'unexpected pilot parent')
    mkdirSync(dir,{mode:0o700})
  }
  check(realpathSync(dir)===dir,'unexpected pilot directory')
  const plan=mode==='run'?await league(dir,c,identity,lane,(id,seat,context)=>context.session(id,seat),'adaptive'):
    read(join(dir,'plan.json'))
  check(sha(plan.config)===sha(c)&&sha(provenance(c,trainer))===sha(plan.inputs)&&
    sha(identity())===sha(plan.extension),'different pilot configuration or program')
  const r=await summarize(dir,plan)
  validate(r)
  if(mode==='run')freeze(join(dir,'result.json'),r)
  else check(sha(read(join(dir,'result.json')))===sha(r),'summary mismatch')
  if(mode==='publish')writeFileSync(artifact,JSON.stringify(r,null,2)+'\n',{flag:'wx'})
  console.log('PASS',mode,r.verified,'verified replays',JSON.stringify(r.all))
}
