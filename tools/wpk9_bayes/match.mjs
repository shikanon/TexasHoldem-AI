// Local plumbing check only. A pair of independent deal blocks cannot grade
// the policy. No report from this entry point participates in graduation.
import {join,resolve} from 'node:path'
import {mkdirSync,realpathSync} from 'node:fs'
import {root,check,freeze,read,normalize,sha,hashFile,provenance,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {league} from '../wpk9_field/league.mjs'
import {players} from '../wpk9_fusion/controller.mjs'
import {bayesLineup} from './controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const ids=['plain','active','bayes'],weights='versions/wpk9-v2/models/t7pd.wpk'
function settings(smoke){
  const arm=binary=>({kind:'adaptive_hu',weights,binary:'build/'+binary})
  return normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',balance:'carry',
    seed:smoke?818347262:818347263,blocks:smoke?1:2,rotations:smoke?1:9,hands:100,
    jobs:smoke?1:3,room_ids:[0],primary:'R',lineups:['R','Swaps'],switch_at:50,
    custom:{Swaps:['switch','switch','guide_draw','switch','trap','fit','station','switch']},
    baseline:'plain',arms:{plain:arm('wpk2_combined'),active:arm('wpk2_fusion'),bayes:arm('wpk2_fusion')}})
}
function identity(){
  const files=['tools/wpk9_bayes/match.mjs','tools/wpk9_bayes/controller.mjs','tools/wpk9_bayes/model.mjs',
    'tools/wpk9_bayes/events.mjs','tools/wpk9_session/controller.mjs','tools/wpk9_fusion/controller.mjs',
    'tools/wpk9_combined/controller.mjs','tools/wpk9_field/league.mjs','tools/wpk9_v2/engine.mjs',
    'tools/wpk9/ledger.mjs','build/wepoker9','build/wpk2_memory','versions/wpk9-v2/history/history.wph',
    'versions/wpk9-v2/table/table.wpt','versions/wpk9-v2/table/paired.json']
  return Object.fromEntries(files.map(path=>[path,hashFile(join(root,path))]))
}

// The acting seat is never told the opposing styles. Each new match has
// its own roster, reader and histories, even when the same lane is reused.
function lane(){
  const fixed=players(['plain','active'])
  let current=null
  return {
    primary:{decide:(q,legal)=>current.play(q,legal)},
    session(id,seat){
      check(!current&&ids.includes(id),'overlapping sessions')
      const x=id==='bayes'?bayesLineup():null
      const adapter=x?x.players[seat]:fixed.session(id,seat)
      const primary=x?adapter:fixed.primary
      let next=1
      const trace={considered:0,mixed:0,changed:0,weight:0,firstMixed:null}
      const session={
        async play(q,legal){
          check(seat===q.seat&&current===session,'wrong active seat')
          const result=await primary.decide(q,legal)
          if(id!=='plain'&&!result.fallback){
            const f=result.fusion
            check(f&&f.weight>=0&&f.weight<=1&&result.actions.includes(f.base),'incomplete fusion trace')
            trace.considered+=Number(f.considered)
            if(f.weight>0){
              trace.mixed++
              trace.firstMixed??=next
              trace.weight+=f.weight
            }
            if(f.base!==result.action){
              check(f.weight>0,'unexpected deviation from base')
              trace.changed++
            }
          }
          return result
        },
        async decide({q,base,sequence}){
          check(next===sequence&&q.seat===seat&&base.actor===seat,'unsynchronized decision')
          return {action:base.action}
        },
        observe(receipt){
          check(next===receipt.sequence,'unsynchronized hand')
          if(x)x.complete(receipt)
          else adapter.observe(receipt)
          next++
        },
        stats(){
          const a=adapter.stats()
          check(a.hands===next-1&&a.seat===seat&&trace.considered===(a.signals.count??0)&&
            trace.changed===(a.changed??0)&&trace.mixed<=trace.considered,'observer totals')
          return {seat,hands:a.hands,decisions:a.decisions,fallbacks:a.fallbacks,trace}
        },
        close(){
          current=null
          if(x)x.close()
          else adapter.close()
        }
      }
      current=session
      return session
    },
    close(){current?.close();fixed.close()}
  }
}

function summary(rows){
  const times=rows.flatMap(r=>r.times).sort((a,b)=>a-b)
  const latency=q=>times[Math.ceil(q*times.length)-1]/1000
  const total=k=>sum(rows.map(r=>r.search[k]))
  const observers=rows.map(r=>r.stats.adapters[(2+r.rot)%9])
  const count=k=>sum(observers.map(a=>a.trace[k]))
  const first=observers.map(a=>a.trace.firstMixed).filter(i=>i!==null)
  const hands=sum(rows.map(r=>r.history.length))
  check(observers.every((a,i)=>a.hands===rows[i].history.length&&
    a.decisions+a.fallbacks===rows[i].search.decisions&&a.fallbacks===rows[i].search.fallbacks),
    'incomplete observer record')
  return {hands,bb100:100*sum(rows.map(r=>r.chips))/(6*hands),decisions:total('decisions'),
    timeouts:total('timeouts'),limited:total('limited'),fallbacks:total('fallbacks'),
    p99Ms:latency(.99),maxMs:latency(1),considered:count('considered'),mixed:count('mixed'),
    changed:count('changed'),meanWeightWhenMixed:count('mixed')?count('weight')/count('mixed'):null,
    firstMixedHand:first.length?Math.min(...first):null}
}
async function summarize(path,plan){
  const verified=await verifyLedger(path,plan),c=plan.config
  const records=[...blocks(path,plan)]
  const panels=c.lineups.map((label,i)=>{
    const rows=id=>records.flatMap(b=>b.panels[i].results[id])
    const arms=Object.fromEntries(ids.map(id=>[id,summary(rows(id))]))
    const gap=base=>records.map(b=>{
      const a=b.panels[i].results
      return sum(a.bayes.map((r,j)=>r.chips-a[base][j].chips))*100/(6*c.rotations*c.hands)
    })
    return {label,arms,bayesMinusPlainByBlock:gap('plain'),bayesMinusActiveByBlock:gap('active')}
  })
  const all=Object.fromEntries(ids.map(id=>[id,summary(records.flatMap(b=>b.panels.flatMap(p=>p.results[id])))]))
  check(verified===c.blocks*c.rotations*c.hands*ids.length*c.lineups.length&&
    verified===sum(Object.values(all).map(a=>a.hands)),'incomplete paired match')
  return {format:'wpk9-bayes-local-pilot-1',eligibleForPromotion:false,plan:sha(plan),
    records:sha(records.map(sha)),verified,seed:c.seed,blocks:c.blocks,rotations:c.rotations,
    handsPerSession:c.hands,switchAfter:c.switch_at,jobs:c.jobs,panels,all}
}

const [mode,name,...extra]=process.argv.slice(2)
check(!extra.length&&['smoke','run','verify'].includes(mode)&&typeof name==='string'&&
  /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name),'usage: match.mjs smoke|run|verify NAME (under .local/wpk2)')
const parent=join(root,'.local/wpk2'),path=join(parent,name)
if(mode!=='verify'){
  mkdirSync(parent,{recursive:true})
  check(realpathSync(parent)===parent,'unexpected pilot parent')
  mkdirSync(path,{mode:0o700})
}
check(realpathSync(path)===path,'unexpected pilot destination')
const plan=mode==='verify'?read(join(path,'plan.json')):
  await league(path,settings(mode==='smoke'),identity,lane,(id,seat,context)=>context.session(id,seat),'bayes')
const c=settings(plan.config.blocks===1)
check(sha(c)===sha(plan.config)&&sha(provenance(c,trainer))===sha(plan.inputs)&&
  sha(identity())===sha(plan.extension),'different pilot configuration or program')
const result=await summarize(path,plan)
if(mode==='verify')check(sha(read(join(path,'result.json')))===sha(result),'summary mismatch')
else freeze(join(path,'result.json'),result)
console.log(JSON.stringify(result,null,2))
