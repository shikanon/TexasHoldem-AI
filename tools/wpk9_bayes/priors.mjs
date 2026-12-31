// Offline calibration only. The sole input is an existing, frozen development
// pilot. Neither the public worker nor the estimator takes cards or payouts.
import {writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {root,read,check,sha} from '../wpk9/config.mjs'
import {layout,others,tables} from '../wpk9/opponents.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {handEvents} from './events.mjs'

const source='.local/wpk2/fusionPilot'
const output='reports/wpk9-bayes-priors.json'
const planHash='e9022c31c1f6d1365b097751964e47b6071c79c7d1d52f19495b82c21b5ea21e'
const styles=['tag','nit','lag','passive','maniac','station']
const keys=['vpip','pfr','threeBet','wtsd','foldCbet','fold3bet','af','gap']
const legacy=['preFirstPaid','preFirstRaised','preUnopenedRaise','preFacingRaiseFold',
  'preFacingRaiseRaise','preAggressionAtLeast97Pct','postNoCallBet','postFacingFold',
  'postFacingRaise','postAggressionAtLeast97Pct','postAggressionAtMost40Pct','postHalfPotRatioCapped']
const blank=()=>({seatHands:0,metrics:Object.fromEntries(keys.map(k=>[k,{n:0,hits:0}])),
  legacy:legacy.map(key=>({key,n:0,hits:0}))})
function accumulate(group,{counts,gap},network){
  group.seatHands++
  for(const key of keys){
    const [n,hits]=key==='gap'?gap:counts[key]
    group.metrics[key].n+=n
    group.metrics[key].hits+=hits
  }
  group.legacy.forEach((row,i)=>{
    row.n+=network[i*2]
    row.hits+=network[2*i+1]
  })
}
function finish(group){
  for(const row of [...Object.values(group.metrics),...group.legacy]){
    check(row.n>=0&&row.hits>=0&&row.hits<=row.n,'invalid empirical count')
    row.mean=row.n?row.hits/row.n:null
  }
  const {n,hits}=group.metrics.af
  group.aggressionFactor=n>hits?hits/(n-hits):null
}

async function fit(){
  const load=file=>read(join(root,source,file+'.json'))
  const plan=load('plan'),c=plan.config
  check(sha(plan)===planHash&&c.phase==='pilot'&&c.baseline==='plain'&&c.blocks===16&&
    c.hands===100&&c.rotations===9&&c.lineups.join()==='R,Swaps,Peers,Past,Attack','wrong development source')
  const overall=blank(),panels=Object.fromEntries(c.lineups.map(label=>[label,blank()]))
  const examples=Object.fromEntries(styles.map(style=>[style,blank()]))
  const digest=createHash('sha256')
  const referee=new Worker({binary:join(root,'build/wpk2_public')})
  let hands=0
  try{
    for(let b=0;b<c.blocks;b++){
      const {data}=load('block-'+b)
      check(data.index===b&&data.plan===planHash&&data.panels.length===c.lineups.length,'wrong pilot block')
      for(const [j,p] of data.panels.entries()){
        const label=c.lineups[j]
        check(p.room===0&&p.label===label,'unexpected lineup')
        const roles=layout(c.custom[label]??tables[label],b)
        check(others.every((seat,i)=>p.roster.byId[seat]===roles[i]),'unexpected opponent roster')
        // Rotations are not stored in numeric order. Take exactly one,
        // leaving hero in physical seat 2 throughout the 100-hand session.
        const chosen=p.results.plain.filter(x=>x.rot===0)
        check(chosen.length===1&&chosen[0].ledger.length===c.hands,'incomplete rotation zero')
        for(const {request} of chosen[0].ledger){
          const {button,stack,actions,sb,bb}=request
          check(request.op==='settle'&&sb===3&&bb===6,'expected settled 3/6 public line')
          const projection={op:'complete',button,stack,actions}
          digest.update(JSON.stringify(projection)+'\n')
          const receipt=await referee.request(projection)
          const hand=handEvents(receipt),network=countEvents(receipt)
          hands++
          for(const [i,seat] of others.entries()){
            accumulate(overall,hand[seat],network[seat])
            accumulate(panels[label],hand[seat],network[seat])
            // Synthetic roles are used only to describe development examples.
            // No role labels enter the referee or either event extractor.
            if(Object.hasOwn(examples,roles[i]))accumulate(examples[roles[i]],hand[seat],network[seat])
          }
        }
      }
    }
  }finally{referee.close()}
  check(hands===8000&&overall.seatHands===64000&&others.join()==='3,4,5,6,7,8,0,1','incomplete development set')
  for(const group of [overall,...Object.values(panels),...Object.values(examples)])finish(group)
  return {
    format:'wpk9-bayes-priors-1',
    source:{directory:source,planSha256:planHash,phase:c.phase,blocks:[0,15],lineups:c.lineups,
      arm:'plain',rotation:0,excludedSeat:2,opponents:others,sessions:c.blocks*c.lineups.length,
      handsPerSession:c.hands,hands,opponentSeatHands:overall.seatHands,
      publicLinesSha256:digest.digest('hex')},
    reproduce:{prerequisite:'Local fusionPilot plan.json and block-0.json through block-15.json',
      build:'make build/wpk2_public',write:'node tools/wpk9_bayes/priors.mjs --write',
      check:'node tools/wpk9_bayes/priors.mjs --check',
      order:'Block, lineup, then ledger order. Hash one JSON line per {op:complete,button,stack,actions} projection.',
      method:'Replay public actions with wpk2_public, then pool hits and opportunities across non-hero seats only.'},
    notes:[
      'Development distribution, not observed human frequencies. Seat-hands are not independent players or prior strengths.',
      'Each mean is hits / n. Null means no opportunity. Gap counts voluntary payments without a raise on shared VPIP/PFR opportunities.',
      'AF mean is the aggressive fraction among postflop bets, raises and calls. aggressionFactor is (bets + raises) / calls.',
      'Legacy rows follow countEvents order. Index 11 sums fractional min(1, size / 2) observations.',
      'Examples use fixed simulator roles only. They are subsets of the pooled data, not independent validation sets.'
    ],
    overall,panels,examples
  }
}

const mode=process.argv[2]
check(process.argv.length===3&&['--write','--check'].includes(mode),'usage: priors.mjs --write | --check')
const report=await fit(),path=join(root,output)
if(mode==='--write')writeFileSync(path,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
check(sha(read(path))===sha(report),'public calibration mismatch')
console.log('PASS',report.source.hands,'completed pilot hands,',report.overall.seatHands,'opponent seat-hands')
