// Node 24. Sequential, synthetic nine-seat league, no live connection.
// Train a discrete continuation choice and a stress lineup on disjoint deal
// blocks from the final evaluation. Never write a default policy or a baseline.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { openMatches } from './wepoker9_match.mjs'
import { Worker } from './wepoker9_worker.mjs'

const schema = 'wpk9-league-v1'
const defaults = {seed:17, train_blocks:1, holdout_blocks:1, hands:1, rotations:1,
  ante:3, mode:'fixed100', depth_bb:100, iterations:32, budget_ms:250}
const styles = ['tight','station','pressure','regular']
const opponents = Object.freeze([0,1,3,4,5,6,7,8])
const training = Object.fromEntries(styles.map(s=>[s,Array(8).fill(s)]))
training.mix = [...styles,...styles]
Object.values(training).forEach(Object.freeze)
Object.freeze(training)
const policies = ['rollout','multiway']
const sum = xs => xs.reduce((a,b)=>a+b,0)
function check(ok, reason) { if (!ok) throw Error('WPK9 league: '+reason) }

function fingerprints(dir) {
  const files = ['server/friends/hand.ts','src/play/engine.ts','src/play/decision.ts','src/play/rules.ts',
    'src/play/tournament.ts','src/poker.ts','src/friends/model.ts']
  const digest = paths=>{
    const hash = createHash('sha256')
    for (const path of paths) hash.update(readFileSync(path))
    return hash.digest('hex')
  }
  return {node:process.version,engine_sha256:digest([new URL('../build/wepoker9',import.meta.url)]),
    trainer_modules_sha256:digest(files.map(file=>resolve(dir,file)))}
}

// Reuse the Trainer's card strength rules, but control folds, passive calls,
// steals and sizing. These are synthetic stressors, not fitted human profiles.
export function styleAction(style, view, localDecision, random) {
  check(styles.includes(style),'unknown style')
  const {call,raise,min,max} = view.legal
  if (style==='tight' && !view.board.length) {
    const [hi,lo] = view.hole.map(c=>'23456789TJQKA'.indexOf(c[0])+2).sort((a,b)=>b-a)
    const suited = view.hole[0][1]===view.hole[1][1]
    const late = ['CO','BTN','BB'].includes(view.seats[view.actor].position)
    const playable = hi===lo ? lo>=(late ? 4 : 7) :
      (hi===14 && lo>=(suited ? 8 : 10)) || (hi===13 && lo>=12) ||
      (suited && hi>=11 && hi-lo<=2) || (late && (hi===14 || (suited && hi-lo<=2)))
    if (!playable) return {type:call ? 'fold' : 'call'}
  }
  const prior = {tight:'tight',station:'loose',pressure:'aggressive',regular:'tight'}[style]
  const move = localDecision({...view,style:prior}, random)
  if (style==='tight' && view.board.length && move.type==='call' && call && random()<0.48) return {type:'fold'}
  if (style==='station') {
    if (move.type==='fold' && view.minimumEquity<0.36 && random()<0.38) return {type:'call'}
    if (move.type==='raise' && random()<0.76) return {type:'call'}
  }
  if (style==='pressure' && raise && (move.type==='raise' ||
      (view.minimumEquity<0.24 && random()<(call ? 0.11 : 0.22)))) {
    const size = Math.round(view.bet + (view.pot+call)*(random()<0.5 ? 0.75 : 1))
    return {type:'raise',to:Math.min(max,Math.max(min,size))}
  }
  return move
}

// One paired total per independent deal block. Neither the seats nor the
// styles that reuse a block are independent observations. A two-SE penalty
// is a selection heuristic, not a coverage guarantee.
export function trainSelector(rows, rotations, hands) {
  const ratings = Object.entries(rows).map(([name,blocks])=>{
    check(blocks.length>0 && blocks.every(b=>Number.isSafeInteger(b.rollout) &&
      Number.isSafeInteger(b.multiway)), 'invalid paired block')
    const scale = 100/(6*rotations*hands)
    const values = blocks.map(b=>(b.multiway-b.rollout)*scale)
    const n = values.length
    const mean = sum(values)/n
    const se = n>1 ? Math.sqrt(sum(values.map(x=>(x-mean)**2))/(n*(n-1))) : null
    return {name,blocks:n,delta_bb_per_100:mean,penalized:se===null ? null : mean-2*se,
      multiway_bb_per_100:sum(blocks.map(b=>b.multiway))*scale/n}
  })
  check(Object.keys(training).every(style=>Object.hasOwn(rows,style)) &&
    ratings.every(r=>r.blocks===ratings[0].blocks), 'incomplete panel')
  const weaknesses = ratings.filter(r=>styles.includes(r.name)).sort((a,b)=>
    a.delta_bb_per_100-b.delta_bb_per_100 || a.multiway_bb_per_100-b.multiway_bb_per_100)
  const [a,b,c,d] = weaknesses.map(r=>r.name)
  const stress = [a,b,a,c,a,b,a,d]
  const pass = rotations===9 && ratings.every(r=>r.blocks>=8 && r.penalized>0)
  return {ratings, stress, pass}
}

function counters() {
  return {net_chips:0,table_fee_chips:0,topup_chips:0,decisions:0,adopted:0,limited:0,
    fallback:{},max_ms:0,by_street:[0,0,0,0],multiway_by_street:[0,0,0,0],multiway_adopted:[0,0,0,0]}
}
function add(stats, result) {
  const {search:s,audit} = result
  stats.net_chips += result.hero_net_chips
  stats.table_fee_chips += result.table_fee_chips
  stats.topup_chips += result.topup_chips
  for (const k of ['decisions','adopted','limited']) stats[k] += s[k]
  stats.max_ms = Math.max(stats.max_ms,s.decision_ms.max??0)
  for (const [k,v] of Object.entries(s.reasons)) {
    check(['forced_or_dominated','paired_checkdown','paired_rollout','paired_multiway','insufficient_budget'].includes(k),
      'failed engine decision ('+k+')')
    stats.fallback[k] = (stats.fallback[k]??0)+v
  }
  for (let i=0; i<4; i++) {
    stats.by_street[i] += audit.byStreet[i]
    stats.multiway_by_street[i] += audit.multiway[i]
    stats.multiway_adopted[i] += audit.multiwayAdopted[i]
  }
}

async function panel(dir, worker, config, phase, blocks, lineups) {
  const {train_blocks,holdout_blocks,...input} = config
  const exposure = Object.fromEntries(styles.map(s=>[s,{fold:0,check:0,call:0,raise:0}]))
  const rows = Object.fromEntries(Object.keys(lineups).map(name=>[name,[]]))
  const stats = {rollout:counters(),multiway:counters()}
  const replays = []
  for (let block=0; block<blocks; block++) {
    const domain = [schema,phase,block]
    const record = {block,actions:{}}
    for (const [name,team] of Object.entries(lineups)) {
      const opponent = (view, localDecision, random)=>{
        const style = team[opponents.indexOf(view.seats[view.actor].player)]
        const move = styleAction(style,view,localDecision,random)
        exposure[style][move.type==='call' && !view.legal.call ? 'check' : move.type]++
        return move
      }
      const {run} = await openMatches(dir,input,worker,{domain:JSON.stringify(domain),opponent})
      const score = {rollout:0,multiway:0}
      record.actions[name] = []
      for (let i=0; i<input.rotations; i++) {
        const fingerprints = {}
        for (const policy of policies) {
          const result = await run(i,policy)
          record.cards ??= result.audit.cards
          check(record.cards===result.audit.cards,'paired cards differ')
          fingerprints[policy] = result.audit.actions
          score[policy] += result.hero_net_chips
          add(stats[policy],result)
        }
        record.actions[name].push(fingerprints)
      }
      rows[name].push(score)
    }
    replays.push(record)
  }
  check(new Set(replays.map(r=>r.cards)).size===blocks,'duplicate deck block')
  const {ratings,stress,pass} = trainSelector(rows,input.rotations,input.hands)
  const qualified = pass && Object.values(stats).every(s=>!s.limited && !s.fallback.insufficient_budget &&
    s.multiway_adopted[0]>0 && sum(s.multiway_adopted.slice(1))>0 && s.max_ms<3000)
  return {lineups,ratings,qualified,stats,exposure,replays,rows,
    hands_per_policy:blocks*input.hands*input.rotations*ratings.length,
    ...(phase==='train' ? {stress} : {})}
}

export async function runLeague(dir, input={}) {
  check(input && typeof input==='object' && !Array.isArray(input) &&
    Object.keys(input).every(k=>Object.hasOwn(defaults,k)), 'unknown option')
  const config = {...defaults,...input}
  const {train_blocks,holdout_blocks,hands,rotations} = config
  check([train_blocks,holdout_blocks].every(n=>Number.isSafeInteger(n) && n>0) &&
    Number.isSafeInteger((train_blocks+holdout_blocks)*6*hands*rotations*2147483647), 'invalid blocks')
  const versions = fingerprints(dir)
  const worker = new Worker()
  try {
    const train = await panel(dir,worker,config,'train',train_blocks,training)
    const frozen = Object.freeze({iterations:config.iterations,budget_ms:config.budget_ms,
      continuation:train.qualified ? 'multiway' : 'rollout'})
    const holdout = await panel(dir,worker,config,'holdout',holdout_blocks,
      {...training,mix:[...styles,...[...styles].reverse()],stress:train.stress})
    const seen = new Set(train.replays.map(r=>r.cards))
    check(holdout.replays.every(r=>!seen.has(r.cards)),'train and holdout decks overlap')
    for (const r of holdout.ratings)
      r.frozen_delta_bb_per_100 = frozen.continuation==='multiway' ? r.delta_bb_per_100 : 0
    const passed = frozen.continuation==='multiway' && holdout.qualified
    check(JSON.stringify(versions)===JSON.stringify(fingerprints(dir)),'binary or Trainer changed')
    return {schema,config,versions,blinds:[3,6],rounding:'floor',allocation:'proportional',
      insurance:'excluded',opponent_ids:opponents,hero_id:2,train,frozen,holdout,passed,
      recommended:passed ? frozen : {...frozen,continuation:'rollout'},
      scope:'同一版本的合成训练与留出对照，分数按独立牌序块聚合。未修改默认策略，不能据此推断实战盈利。'}
  } finally {
    worker.close()
  }
}

if (import.meta.main) {
  check(process.argv[2] && process.argv.length<=4,'expected TRAINER_DIR [configJSON]')
  console.log(JSON.stringify(await runLeague(process.argv[2],JSON.parse(process.argv[3]??'{}')),null,2))
}
