// Offline paired evaluation. Hero versions never receive population labels.
// One serial foreground worker at a time, with disk checkpoints per block.
import { createHash } from 'node:crypto'
import { readFileSync,writeFileSync,existsSync,readdirSync,mkdirSync,linkSync,unlinkSync } from 'node:fs'
import { resolve,dirname,join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker,defaultBinary } from './wepoker9_worker.mjs'
import { openMatches } from './wepoker9_match.mjs'
import { profiles,populationAction } from './wepoker9_population.mjs'
import { rate } from './wepoker9_rating.mjs'
import { Adapt } from './wepoker9_adapt.mjs'
import { observations } from './wepoker9_stats.mjs'

export const rooms=[3,6].flatMap(ante=>['flop_only','every_hand','fixed100'].map(mode=>({ante,mode})))
const groups=[...profiles,'mix']
const ids=[0,1,3,4,5,6,7,8]
const cohorts={population:['blueprint','prior','adaptive'],history:['v0.3.0','v0.2.0','research']}
const pinned={'v0.2.0':'025bef00d16dece31a941e1ba094c90148e7f6a5','v0.3.0':'5e0e32c5eed9668bbb88f3669c51c57611ff661c'}
const digest=data=>createHash('sha256').update(data).digest('hex')
const checksum=obj=>digest(JSON.stringify(obj))
const load=file=>JSON.parse(readFileSync(file,'utf8'))
const check=(ok,why)=>{if (!ok) throw Error('Arena: '+why)}
const sum=xs=>xs.reduce((x,y)=>x+y,0)
const inc=(o,k,n=1)=>{o[k]=(o[k]??0)+n}
const defaultConfig={track:'population',phase:'pilot',seed:7109,blocks:1,hands:2,rotations:1,depth_bb:100,
  iterations:64,budget_ms:900,room_ids:[0,1,2,3,4,5],lineups:groups,rest_ms:25}
export function config(input) {
  check(input && typeof input==='object' && !Array.isArray(input) &&
    Object.keys(input).every(k=>Object.hasOwn(defaultConfig,k)),'unknown setting')
  const c={...defaultConfig,...input}
  const {seed,blocks,hands,rotations,depth_bb,iterations,budget_ms,rest_ms}=c
  check(typeof c.track==='string' && Object.hasOwn(cohorts,c.track) && ['pilot','train','holdout'].includes(c.phase) &&
    [seed,blocks,hands,rotations,depth_bb,iterations,budget_ms,rest_ms].every(Number.isSafeInteger) &&
    seed>=0 && blocks>=1 && blocks<=10000 && hands>=1 && hands<=100 && rotations>=1 && rotations<=9 &&
    depth_bb>=2 && depth_bb<=2000 && iterations>0 && iterations<=1000000 &&
    budget_ms>=1 && budget_ms<=2400 && rest_ms>=0 && rest_ms<=10000,'invalid experiment')
  for (const [xs,all] of [[c.room_ids,rooms.map((_,i)=>i)],[c.lineups,groups]])
    check(Array.isArray(xs) && xs.length && Array.from(xs).every(x=>all.includes(x)) &&
      xs.length===new Set(xs).size,'duplicate or unknown panel')
  return c
}
function versions(dir,track,history) {
  const sources=['arena','match','population','adapt','rating','stats','worker','trainer','roster']
    .map(name=>new URL('./wepoker9_'+name+'.mjs',import.meta.url))
  const trainer=['server/friends/hand.ts','src/play/engine.ts','src/play/decision.ts','src/play/rules.ts',
    'src/play/tournament.ts','src/poker.ts','src/friends/model.ts'].map(x=>resolve(dir,x))
  const hash=paths=>checksum(paths.map(f=>digest(readFileSync(f))))
  const result={engine:digest(readFileSync(defaultBinary)),node:process.version,
    host:hash(sources),trainer:hash(trainer),history:{}}
  if (track==='history') {
    const m=load(history)
    check(m.schema==='wpk9-history-v1','history format')
    for (const [id,commit] of Object.entries(pinned)) {
      const v=m.engines[id]
      check(v.commit===commit && v.binary===id+'/wepoker9' &&
        v.continuation===(id==='v0.2.0'?'rollout':'multiway') &&
        digest(readFileSync(resolve(dirname(history),v.binary)))===v.sha256,'wrong historical engine')
      result.history[id]={commit,sha256:v.sha256,continuation:v.continuation}
    }
  }
  return result
}
const atomic=(file,obj)=>{
  const tmp=file+'.'+process.pid+'.partial'
  writeFileSync(tmp,JSON.stringify(obj)+'\n',{flag:'wx',mode:0o600})
  try {linkSync(tmp,file)} finally {unlinkSync(tmp)}
}

function countExposure(out,receipt,hero,styleBySeat) {
  for (const row of observations(receipt)) {
    if (row.seat===hero || !['vpip','pfr','three_bet','fold_to_cbet','wtsd','cbet'].includes(row.metric)) continue
    const o=out[styleBySeat[row.seat]]??={}
    inc(o,row.metric+'_n'); inc(o,row.metric,row.hit)
  }
}
function sample(p,u) {
  let last
  for (let j=0;j<p.prob.length;j++) if (p.prob[j]>0) {
    last=p.actions[j]
    if (u<p.prob[j]) break
    u-=p.prob[j]
  }
  check(last,'empty strategy')
  return last
}

async function replay(dir,c,block,room,lineup,rotation,name,worker,heroWorker,arm) {
  const adapt=name==='adaptive'?new Adapt():null
  const stats={exposure:{},adjustments:{},fee_hits:0,zero_payouts:0,flops:0,showdowns:0,decisions:0,
    low_support:0,preflop_actions:0,multiway_post:0,changed_actions:0,max_weight:0}
  const byId=Object.fromEntries(ids.map((id,i)=>[id,lineup==='mix'?
    profiles[(i+block+(c.phase==='holdout'?2:0))%profiles.length]:lineup]))
  const bySeat=Object.fromEntries(ids.map(id=>[(id+rotation)%9,byId[id]]))
  const bench={
    async opponent(q,view,random) {
      const base=await worker.decide(q,view.legal)
      check(base.method==='wpk9_blueprint_v4' && base.actor===q.seat && base.pot===view.pot,
        'population baseline unavailable '+(base.fallback??''))
      return populationAction(byId[view.seats[view.actor].player],view,base,random)
    },
    async decide({q,legal,players,hero}) {
      const r=await heroWorker.decide(q,legal)
      check(r.actor===hero && r.actions?.includes(r.action),'failed hero search '+(r.fallback??''))
      stats.decisions++
      if (!q.board) stats.preflop_actions++
      else if (9-q.actions.filter(x=>x[1]==='f').length>2) stats.multiway_post++
      if (c.track==='history') return r
      check(r.method===(name==='prior'?'wpk9_prior_v4':'wpk9_blueprint_v4'),'wrong policy')
      if (r.training_visits_capped<8) stats.low_support++
      // Use the exact same independent uniform draw for all fast arms.
      const u=q.seed/2**31
      let action=sample(r,u)
      if (adapt) {
        const a=adapt.policy({q,hero,players,base:r})
        if (a.weight>0) {
          inc(stats.adjustments,a.reason)
          stats.max_weight=Math.max(stats.max_weight,a.weight)
          const changed=sample(a,u)
          if (changed!==action) stats.changed_actions++
          action=changed
        }
      }
      return {...r,action}
    },
    async settle({request,hero,players,sequence}) {
      // No insurance. Verify cash ledger in the same C++ engine for every
      // arm. Only the public subset below is used in the next hand.
      const r=await worker.request(request)
      check(sum(r.net)===-r.fee && sum(r.paid)===r.pot && r.net.every((x,i)=>
        x===r.won[i]-r.paid[i] && r.next_stack[i]===request.stack[i]+x),'unbalanced hand')
      const receipt={button:request.button,bb:request.bb,sequence,actions:r.actions,live:r.live,saw_flop:r.saw_flop}
      if (r.fee) stats.fee_hits++
      if (r.fee===r.pot) stats.zero_payouts++
      if (r.saw_flop) stats.flops++
      if (r.live.length>1) stats.showdowns++
      countExposure(stats.exposure,receipt,hero,bySeat)
      adapt?.observe({players,hero,receipt})
      return {...r,total_net:r.net}
    }
  }
  // All fee panels and profiles reuse a shuffled deck block. Never treat
  // panel replications or seat rotations as new independent observations.
  const domain=JSON.stringify(['wpk9-arena-v4',c.track,c.phase,block])
  const {seed,hands,depth_bb,iterations,budget_ms}=c
  const {run}=await openMatches(dir,{seed,hands,depth_bb,iterations,budget_ms,...room},worker,{domain,bench})
  const r=await run(rotation,arm)
  return {rotation,chips:r.hero_net_chips,fee:r.table_fee_chips,topups:r.topups,topup_chips:r.topup_chips,
    cards:r.audit.cards,actions:r.audit.actions,search:r.search,stats}
}

function combine(stats,r) {
  for (const k of ['fee','topups','topup_chips']) inc(stats,k,r[k])
  for (const [k,n] of Object.entries(r.stats)) {
    if (k==='max_weight') stats[k]=Math.max(stats[k]??0,n)
    else if (typeof n==='number') inc(stats,k,n)
  }
  for (const [name,row] of Object.entries(r.stats.exposure))
    for (const [k,v] of Object.entries(row)) inc((stats.exposure??={})[name]??={},k,v)
  for (const [k,n] of Object.entries(r.stats.adjustments)) inc(stats.adjustments??={},k,n)
  for (const k of ['adopted','limited','fallbacks','timeouts']) inc(stats,k,r.search[k])
  stats.max_ms=Math.max(stats.max_ms??0,r.search.decision_ms.max??0)
}

export function summarize(manifest,blocks) {
  const c=manifest.config, versions=cohorts[c.track], baseline=versions[0]
  const seen=new Set(), totals=Object.fromEntries(versions.map(k=>[k,0]))
  check(blocks.length===c.blocks,'incomplete run')
  for (const [i,b] of blocks.entries()) {
    check(b.block===i && b.run===checksum(manifest) && !seen.has(b.cards),'duplicate or mixed blocks')
    check(b.panels.length===c.room_ids.length*c.lineups.length,'missing or duplicate panel')
    seen.add(b.cards)
  }
  const panels=[]
  for (const index of c.room_ids) for (const lineup of c.lineups) {
    const stats=Object.fromEntries(versions.map(k=>[k,{}]))
    const rows=blocks.map(b=>{
      const panel=b.panels.find(p=>p.index===index && p.lineup===lineup)
      check(panel,'missing panel')
      const scores={}
      for (const v of versions) {
        const runs=panel.results[v]
        check(runs?.length===c.rotations && runs.every((r,i)=>r.cards===b.cards && r.rotation===(b.block+i)%9),'unpaired rotations')
        for (const r of runs) combine(stats[v],r)
        scores[v]=runs.map(r=>r.chips)
        totals[v]+=sum(scores[v])
      }
      return {block:b.block,scores}
    })
    const comparisons=c.room_ids.length*c.lineups.length*(3*versions.length-2)*2
    const ladder=rate(rows,{...c,baseline,comparisons})
    panels.push({index,...rooms[index],lineup,ladder,stats})
  }
  const hands=c.blocks*c.rotations*c.hands*panels.length
  const ranking=versions.map(id=>({id,hands,net_chips:totals[id],bb100:100*totals[id]/(hands*6)}))
    .sort((a,b)=>b.net_chips-a.net_chips)
  return {...manifest,block_digests:blocks.map(checksum),ranking,panels,promoted:null,
    scope:'Descriptive equal-panel ranking. Reused cards across seats and panels. No automatic promotion or profit claim.'}
}

export async function arena(dir,out,input={},history='build/wpk9-history/manifest.json') {
  const c=config(input)
  const manifest={schema:'wpk9-arena-v4',config:c,versions:versions(dir,c.track,history),
    blinds:[3,6],rounding:'floor',allocation:'proportional',insurance:'excluded'}
  mkdirSync(out,{recursive:true})
  const file=join(out,'plan.json'), run=checksum(manifest)
  const complete=existsSync(join(out,'standings.json'))
  if (!existsSync(file)) {
    check(!complete && !readdirSync(out).some(name=>/^block-\d+\.json$/.test(name)),'missing plan')
    atomic(file,manifest)
  }
  check(checksum(load(file))===run,'changed run, use a fresh directory')
  const current=new Worker()
  const versionsByName=Object.fromEntries(cohorts[c.track].map(v=>[v,pinned[v]?
    new Worker({binary:resolve(dirname(history),v,'wepoker9')}):current]))
  try {
    const blocks=[]
    for (let block=0;block<c.blocks;block++) {
      const checkpoint=join(out,'block-'+block+'.json')
      if (!existsSync(checkpoint)) {
        check(!complete,'missing completed checkpoint')
        const panels=[]
        let cards
        for (const index of c.room_ids) for (const lineup of c.lineups) {
          const results={}
          for (const [name,worker] of Object.entries(versionsByName)) {
            const arm=manifest.versions.history[name]?.continuation??(name==='adaptive'?'blueprint':name)
            const rotations=results[name]=[]
            for (let i=0;i<c.rotations;i++) {
              const r=await replay(dir,c,block,rooms[index],lineup,(block+i)%9,name,current,worker,arm)
              cards??=r.cards
              check(cards===r.cards,'deck divergence')
              rotations.push(r)
            }
          }
          panels.push({index,lineup,results})
          if (c.rest_ms) await delay(c.rest_ms)
        }
        check(checksum(versions(dir,c.track,history))===checksum(manifest.versions),'engine or host changed')
        const data={run,block,cards,panels}
        atomic(checkpoint,{data,digest:checksum(data)})
      }
      const {data,digest:hash}=load(checkpoint)
      check(checksum(data)===hash && data.run===run,'invalid checkpoint')
      blocks.push(data)
    }
    const result=summarize(manifest,blocks)
    const target=join(out,'standings.json')
    if (!existsSync(target)) atomic(target,result)
    check(checksum(load(target))===checksum(result),'conflicting standings')
    return result
  } finally {
    for (const w of new Set(Object.values(versionsByName))) w.close()
  }
}

if (import.meta.main) {
  if (!process.argv[2] || !process.argv[3]) throw Error('expected TRAINER_DIR RUN_DIR [configJSON] [history_manifest]')
  const r=await arena(process.argv[2],process.argv[3],JSON.parse(process.argv[4]??'{}'),process.argv[5])
  console.log(JSON.stringify({ranking:r.ranking,panels:r.panels.length,promoted:r.promoted,scope:r.scope}))
}
