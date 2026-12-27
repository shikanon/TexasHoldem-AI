// Pure report reduction. No browser, game, worker, storage or external data.
// Positive net differences favor vision. Positive ES5 differences are losses.
import { createHash } from 'node:crypto'
import { rate } from '../../tools/wepoker9_rating.mjs'

const modes=['flop_only','every_hand','fixed100']
const antes=[3,6]
const int=Number.isSafeInteger
const count=x=>int(x)&&x>=0?x:0
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const ratio=(x,n)=>n?x/n:null
const str=x=>typeof x==='string'&&x.length>0
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const totals=['hands','frames','mismatches','decisions','submitted','verified','timeouts',
  'missingIntents','duplicates','wrongTurn','wrongAction','wrongAmount','unverifiedFrames',
  'invalidReceipts','pending','insuranceHands','observedHands','handsWithErrors']
const identifiers=['split','profile','lineup','requested','depthBB','driver','scale','theme','access',
  'ponder','allowAllIn','maxChips']
const missing=()=>({mean:null,se:null,lower:null,upper:null})

// Host-side evidence only. Hash the ordered content fingerprints and
// scalar schedule. Never include the paths or private room/deck settings.
export function policyFingerprint(metadata) {
  const {policy,engine_sha256,libraryHashes,trainer}=metadata??{}
  const {seed,iterations,budget_ms,continuation}=policy??{}
  if (!sha(engine_sha256)||!sha(trainer)||!Array.isArray(libraryHashes)||
      !Array.from(libraryHashes).every(sha)||!int(seed)||seed<1||seed>2147483646||
      !int(iterations)||iterations<1||iterations>1000000||!int(budget_ms)||budget_ms<1||budget_ms>2400||
      !['prior','blueprint','research'].includes(continuation)) return null
  return createHash('sha256').update(JSON.stringify(['vision-policy-v1',trainer,engine_sha256,
    Array.from(libraryHashes),seed,iterations,budget_ms,continuation])).digest('hex')
}

function describe(b) {
  const dims=Object.fromEntries(identifiers.filter(k=>b[k]!==undefined).map(k=>[k,b[k]]))
  if (b.policy) {
    const {seed,iterations,budget_ms,continuation}=b.policy
    dims.policy={seed,iterations,budget_ms,continuation}
  }
  return dims
}
function classify(block,index) {
  const b=block??{},s=b.summary??{},c=b.comparison
  const reasons=[]
  const paid=modes.includes(b.mode)&&antes.includes(b.ante)
  const native=b.mode==='native'&&antes.includes(b.ante)
  const fixture=b.split==='fixture'||s.fixtures>0
  const valid=(paid||native)&&int(b.hero)&&b.hero>=0&&b.hero<9&&int(b.seed)&&b.seed>=0&&
    int(b.requested)&&b.requested>0&&[b.split,b.profile,b.lineup].every(str)
  if (!valid) reasons.push('invalid_metadata')
  const ledger=s.ledgerComplete===true&&!s.pending&&!s.invalidReceipts&&
    (s.hero===undefined||s.hero===b.hero)&&(s.uiOnly===undefined||s.uiOnly===native)&&
    int(s.heroNet)&&int(s.heroTotal)&&int(s.fee)&&s.fee>=0&&int(s.hands)&&s.hands>0&&s.hands<=b.requested
  const complete=valid&&b.complete===true&&ledger&&s.hands===b.requested
  if (b.complete!==true) reasons.push('incomplete_run')
  if (!ledger) reasons.push(s.pending?'insurance_pending':'missing_ledger')
  if (s.hands!==b.requested) reasons.push('hand_count')
  const pair=complete&&c?.paired===true&&c.hands===b.requested&&int(c.heroNetDelta)&&
    int(s.heroNet-c.heroNetDelta)&&int(c.heroTotalDelta)&&int(s.heroTotal-c.heroTotalDelta)&&
    (!b.direct||b.direct.ledgerComplete===true&&b.direct.hands===s.hands&&
      b.direct.heroNet===s.heroNet-c.heroNetDelta&&b.direct.heroTotal===s.heroTotal-c.heroTotalDelta)
  if (!c) reasons.push('no_reference')
  else if (!pair) reasons.push('unpaired')
  const supplied=['engine_sha256','trainer','libraryHashes','policy'].some(k=>b[k]!==undefined)
  const proof=c?.manifestSha256
  const matches=proof!=null?sha(proof)&&(!supplied||policyFingerprint(b)===proof):!b.libraryHashes?.length
  const frozen=pair&&c.frozenVerified===true&&matches&&
    (!b.policy||b.policy.continuation===b.profile)&&
    (!b.engine_sha256||!c.engineSha256||b.engine_sha256===c.engineSha256)
  if (pair&&!frozen) reasons.push('unverified_policy')
  return {index,b,s,c,reasons,paid,native,fixture,valid,ledger,complete,pair,frozen}
}

function counts(rows) {
  const n=rows.length
  const number=predicate=>rows.filter(predicate).length
  const add=f=>sum(rows.map(f))
  const metric=k=>add(x=>count(x.s[k]))
  const result=Object.fromEntries(totals.map(k=>[k,metric(k)]))
  // Historic summaries counted only completed decisions. Preserve their
  // published denominator and explicitly mark absent capture-level evidence.
  const legacyOpportunityBlocks=number(x=>x.b.summary&&x.s.opportunities===undefined)
  const opportunities=add(x=>Math.max(count(x.s.decisions),count(x.s.opportunities)))
  const observedOpportunities=rows.every(x=>int(x.s.observedOpportunities))?
    metric('observedOpportunities'):null
  const requested=add(x=>count(x.b.requested)),complete=number(x=>x.complete),paired=number(x=>x.pair)
  const paidRows=rows.filter(x=>x.paid&&!x.fixture)
  const settled=paidRows.filter(x=>x.ledger)
  const pairs=paidRows.filter(x=>x.pair)
  const chips=(xs,f)=>{
    const value=sum(xs.map(f))
    return xs.length&&int(value)?value:null
  }
  const knownHeroNet=chips(settled,x=>x.s.heroNet)
  const knownDelta=chips(pairs,x=>x.c.heroNetDelta)
  const blocked=paidRows.some(x=>x.reasons.some(k=>['duplicate_rotation','missing_rotation',
    'split_overlap','version_drift','invalid_metadata','overflow'].includes(k)))
  const allSettled=!blocked&&paidRows.length&&paidRows.every(x=>x.complete)
  const allPaired=allSettled&&pairs.length===paidRows.length&&pairs.every(x=>x.frozen)
  const maxLatency=rows.map(x=>x.s.latencyMs?.max).filter(x=>Number.isFinite(x)&&x>=0)
  return {...result,blocks:n,requested,complete,failed:n-complete,paired,unpaired:n-paired,
    missingReference:number(x=>!x.c),unverifiedPolicy:number(x=>x.pair&&!x.frozen),
    missingHands:add(x=>Math.max(0,count(x.b.requested)-count(x.s.hands))),
    divergent:number(x=>x.pair&&x.c.firstDivergence!=null),
    fixtures:number(x=>x.fixture),native:number(x=>x.native),invalid:number(x=>!x.valid),
    accuracy:ratio(result.frames-result.mismatches,result.frames),
    legacyOpportunityBlocks,opportunities,observedOpportunities,
    observedRate:observedOpportunities===null?null:ratio(observedOpportunities,opportunities),
    coverage:ratio(result.verified,opportunities),
    latencyMs:{n:add(x=>count(x.s.latencyMs?.n)),max:maxLatency.length?
      maxLatency.reduce((a,b)=>Math.max(a,b)):null,atLeast3000:add(x=>count(x.s.latencyMs?.atLeast3000)),
      over10000:add(x=>count(x.s.latencyMs?.over10000))},
    economics:{blocks:paidRows.length,settledHands:sum(settled.map(x=>x.s.hands)),
      pairedBlocks:pairs.length,missingPairs:paidRows.length-pairs.length,
      knownHeroNet,knownDelta,
      heroNet:allSettled?knownHeroNet:null,heroTotal:allSettled?chips(settled,x=>x.s.heroTotal):null,
      fee:allSettled?chips(settled,x=>x.s.fee):null,
      heroNetDelta:allPaired?knownDelta:null,heroTotalDelta:allPaired?chips(pairs,x=>x.c.heroTotalDelta):null}}
}

// Empirical lower 5% of paired, seed-level session means. Not the difference
// between two 100-hand ES5 losses (which can involve different windows).
function lowerTail(xs) {
  if (xs.length<20) return null
  const sorted=xs.toSorted((a,b)=>a-b)
  const n=Math.floor(xs.length/20)
  return (sum(sorted.slice(0,n))*20+(xs.length%20)*sorted[n])/xs.length
}
function analyse(group,comparisons) {
  const {rows,dims}=group
  const seeds=new Map(),flags=new Set()
  const flag=k=>{
    flags.add(k)
    for (const x of rows) if (!x.reasons.includes(k)) x.reasons.push(k)
  }
  for (const x of rows) {
    if (!x.valid) {flags.add('invalid_metadata');continue}
    if (!seeds.has(x.b.seed)) seeds.set(x.b.seed,new Map())
    const seats=seeds.get(x.b.seed)
    if (seats.has(x.b.hero)) flag('duplicate_rotation')
    else seats.set(x.b.hero,x)
    if (x.fixture) flags.add('fixture')
    if (!x.pair) flags.add('missing_pairs')
    if (!x.frozen) flags.add('unverified_policy')
    if (x.reasons.includes('split_overlap')) flags.add('split_overlap')
  }
  // The same deck in nine seats is still only one independent draw.
  const rosters=[...seeds.values()].map(seats=>[...seats.keys()].sort().join(','))
  const rotations=seeds.values().next().value?.size??0
  if (new Set(rosters).size>1&&[...seeds.values()].some(s=>s.size>1)) flag('missing_rotation')
  for (const id of ['trainer','palette','engine_sha256']) {
    if (new Set(rows.map(x=>x.b[id]).filter(x=>x!==undefined)).size>1) flag('version_drift')
  }
  if (new Set(rows.map(x=>x.c?.engineSha256).filter(Boolean)).size>1) flag('version_drift')
  if (new Set(rows.filter(x=>x.pair).map(x=>x.c.manifestSha256??null)).size>1) flag('version_drift')
  const stats={independentSeeds:seeds.size,rotations,pairedBb100:missing(),worst5DeltaBb100:null,
    visionEs5BB:null,directEs5BB:null,pairedEs5BB:missing()}
  if (!flags.size) {
    const samples=[...seeds].map(([block,seats])=>{
      const xs=[...seats.values()]
      return {block,scores:{vision:xs.map(x=>x.s.heroNet),direct:xs.map(x=>x.s.heroNet-x.c.heroNetDelta)}}
    })
    // The shared rating API caps windows at 100 hands. For longer sessions
    // normalize totals as one observation and rescale the t interval. A
    // whole-session total cannot reconstruct missing 100-hand windows.
    const hands=dims.requested<=100?dims.requested:1
    const scale=hands/dims.requested
    let ladder
    try {ladder=rate(samples,{hands,rotations,baseline:'direct',comparisons})}
    catch (e) {
      if (!e.message.includes('overflow')) throw e
      flag('overflow')
    }
    if (ladder) {
      const {vision,direct}=ladder.ratings
      for (const [k,v] of Object.entries(vision.paired)) stats.pairedBb100[k]=v===null?null:v*scale
      stats.worst5DeltaBb100=lowerTail(samples.map(({scores})=>
        (sum(scores.vision)-sum(scores.direct))*100/(6*dims.requested*rotations)))
      stats.visionEs5BB=vision.es5
      stats.directEs5BB=direct.es5
      stats.pairedEs5BB=vision.paired_es5
    }
  }
  return {...dims,...counts(rows),...stats,blocked:[...flags]}
}

export function aggregate(blocks) {
  if (!Array.isArray(blocks)) throw Error('expected vision report array')
  const rows=Array.from(blocks,classify)
  const splits=new Map()
  for (const {valid,b,fixture} of rows) if (valid&&!fixture) {
    if (!splits.has(b.seed)) splits.set(b.seed,new Set())
    splits.get(b.seed).add(b.split)
  }
  for (const x of rows)
    if (!x.fixture&&splits.get(x.b.seed)?.size>1) x.reasons.push('split_overlap')
  const panels=antes.flatMap(ante=>modes.map(mode=>{
    const items=rows.filter(x=>x.b.ante===ante&&x.b.mode===mode)
    const grouped=new Map()
    for (const x of items) {
      const dims=describe(x.b), key=JSON.stringify([dims,x.fixture])
      if (!grouped.has(key)) grouped.set(key,{dims,rows:[]})
      grouped.get(key).rows.push(x)
    }
    return {ante,mode,items,groups:[...grouped.values()]}
  }))
  // Reserve both directions of mean and ES5 for at least six rule panels.
  const comparisons=4*sum(panels.map(p=>Math.max(1,p.groups.length)))
  const reports=panels.map(({mode,ante,items,groups})=>{
    const strata=groups.map(g=>analyse(g,comparisons))
    return {mode,ante,...counts(items),groups:strata}
  })
  const issues=rows.filter(x=>x.reasons.length).map(x=>({index:x.index,reasons:x.reasons}))
  return {method:{alpha:.05,comparisons,oneSidedAlpha:.05/comparisons,
    independentUnit:'seed',net:'vision_minus_direct',tail:'loss_bb_per_100_hand_window',
    confidence:'paired_block_t_bonferroni',tailConfidence:'delete_seed_jackknife',promoted:null},
    overall:counts(rows),panels:reports,issues}
}
