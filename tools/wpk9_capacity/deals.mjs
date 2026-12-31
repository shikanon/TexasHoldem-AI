// One active-policy trajectory per table, shared by every forecast head.
// node tools/wpk9_capacity/deals.mjs run|verify CapacityExam1
import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,normalize,policy,provenance,check,read,sha,hashFile,freeze,name} from '../wpk9/config.mjs'
import {lock,blockPath,loadBlock,validateBlock,blocks} from '../wpk9/run.mjs'
import {roster,runtime,play} from '../wpk9/play.mjs'
import {rule,others,styles,tables} from '../wpk9/opponents.mjs'
import {engineFusion,memory,fusedSeat} from '../wpk9_fusion/controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const labels=['Known','Unseen'],marker='equity_tight',slots=[0,2,4,6]
const change=(from,to)=>({from,to,first:101})
const familiar=()=>change('nit','maniac')
// Swaps' four fixed seats and four changing seats, interleaved so both
// tables have the same designated slots. Every Unseen role is held out.
const schedules={
  Known:[familiar(),'guide_draw',familiar(),'trap',familiar(),'fit',familiar(),'station'],
  Unseen:[change('guide','lag'),'odd',change('lag','short'),'guide',
    change('short','pressure'),'lag',change('pressure','guide'),'short']
}
const seen=[...new Set([...tables.R,'trap'])].sort()
const files=['tools/wpk9_capacity/deals.mjs','tools/wpk9_fusion/controller.mjs',
  'tools/wpk9_combined/controller.mjs','tools/wpk9_session/controller.mjs','tools/wpk9_v2/engine.mjs',
  'tools/wepoker9_session.mjs','build/wpk2_memory','versions/wpk9-v2/release.json',
  'versions/wpk9-v2/session/policy.json','versions/wpk9-v2/history/history.wph',
  'versions/wpk9-v2/table/table.wpt','versions/wpk9-v2/table/paired.json']

function prepare(){
  for(const label of labels)for(const [i,role] of schedules[label].entries()){
    const dynamic=slots.includes(i)
    check(dynamic?role.from!==role.to&&role.first===101:typeof role==='string','invalid schedule')
    for(const kind of dynamic?[role.from,role.to]:[role])
      check(styles[kind]&&seen.includes(kind)===(label==='Known'),'wrong development split')
  }
  // normalize() normally sets up a comparative match. Validate common
  // fields there, then install a single validated recording policy.
  const common=normalize({phase:'holdout',engine:'build/wpk9_search',history:'ledger',balance:'carry',
    seed:891275316,blocks:18,rotations:1,hands:200,jobs:6,room_ids:[0],
    primary:'Known',lineups:labels,switch_at:100,
    custom:by(labels,l=>schedules[l].map(x=>typeof x==='string'?x:marker))})
  const active=policy({kind:'adaptive_hu',weights:'versions/wpk9-v2/models/t7pd.wpk',binary:'build/wpk2_fusion'})
  const config={...common,baseline:'active',arms:{active}}
  return {version:'wpk9-1.1',config,inputs:provenance(config,trainer),external:null,projection:null,
    extension:{stage:'capacity',eligibleForPromotion:false,code:by(files,f=>hashFile(join(root,f))),
      schedules,slots,seen,sources:['HybridDev2','CalDev1'],
      design:'One active policy, two lineups per independent deck block. All forecasts see the same public actions. No forecasts affect play. Each lineup starts with new memory. Four stable identities switch from hand 101. Slots start left of hero and advance by the block index modulo eight.'}}
}

// Reuse the simulator's plug-in callback for changing seats. A new solver
// and observer are constructed for each live table. No seat changes identity.
function session(rt,c,b,label,recorded){
  const rot=b%9,seat=(rot+2)%9
  const solver=recorded?null:engineFusion(),reader=recorded?null:memory()
  const agent=recorded?null:fusedSeat(seat,solver,reader,'active')
  const routed=by(slots,()=>({from:0,to:0}))
  const trace={mixed:0,changed:0,weight:0,riskScale:0,correction:0,
    raises:0,preRaises:0,pre:0,postRaises:0,post:0}
  let next=1,turn=0,decisions=0
  const primary={async decide(q,legal){
    check(q.seat===seat,'wrong hero')
    decisions++
    if(recorded){
      // Feed only the previously played hero action into the host. Opponent
      // actions, stacks, deck, turn contexts and settlements are regenerated.
      const t=recorded.ledger[next-1].turns[turn++]
      check(t&&t.fallback===null,'missing or failed recorded decision')
      return {actor:seat,action:t.action,actions:[t.action],prob:[1],method:t.method,
        limited:t.limited,visits:t.visits,effective_visits:t.ess,refinement:{source:'replay'}}
    }
    const r=await agent.decide(q,legal),f=r.fusion
    check(!r.fallback&&f?.observed===next-1,'active policy error: '+r.fallback)
    const pre=!q.board
    trace.mixed+=Number(f.weight>0)
    trace.changed+=Number(f.base!==r.action)
    trace.weight+=f.weight
    trace.riskScale+=f.riskScale??1
    trace.correction+=f.correction??0
    trace[pre?'pre':'post']++
    if(r.action.startsWith('r')){trace.raises++;trace[pre?'preRaises':'postRaises']++}
    return r
  }}
  const observer={
    async decide({q,base,sequence}){
      check(sequence===next&&q.seat===seat&&base.actor===seat,'unsynchronized action')
      return {action:base.action}
    },
    observe(receipt){
      check(receipt.sequence===next,'unsynchronized hand')
      if(recorded)check(turn===recorded.ledger[next-1].turns.length,'missing recorded action')
      else agent.observe(receipt)
      next++
      turn=0
    },
    stats(){
      if(agent){
        const a=agent.stats()
        check(a.hands===next-1&&a.decisions===decisions&&a.changed===trace.changed&&
          !a.fallbacks&&trace.pre+trace.post===decisions,'inconsistent active trace')
      }
      return {seat,hands:next-1,decisions,fallbacks:0,trace,routed}
    },
    close(){agent?.close();reader?.close();solver?.close()}
  }
  return {...rt,worker:p=>p===c.arms.active?primary:rt.worker(p),
    api:{createAgent(opts){check(opts.seat===seat,'unexpected policy');return observer}},
    equity(kind,q,view,u,evaluate){
      const j=others.indexOf((q.seat+9-rot)%9),i=(j+b)%8
      check(j>=0&&slots.includes(i)&&kind===marker,'unexpected route')
      const role=schedules[label][i],side=next<role.first?'from':'to'
      routed[i][side]++
      return rule(role[side],q,view,u,evaluate)
    }}
}

async function runLane({dir,lane,plan}){
  const c=plan.config,rt=await runtime(c,trainer)
  try{
    for(let b=lane;b<c.blocks;b+=c.jobs){
      const file=blockPath(dir,b)
      if(existsSync(file)){loadBlock(dir,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of labels){
        const row=await play(session(rt,c,b,label),c,trainer,b,0,label,b%9,'active')
        data.panels.push({room:0,label,roster:roster(c,label,b),results:{active:[row]}})
      }
      validateBlock(plan,b,data)
      freeze(file,{hash:sha(data),data})
      console.error('completed capacity block',b)
    }
  }finally{rt.close()}
}

// The generic paired ledger verifier requires multiple arms. Replay the single
// arm with the original simulator and native dealer instead. This also checks
// every rule player's move against the scheduled style, seat and random draw.
async function verify(dir,plan){
  const c=plan.config,rt=await runtime(c,trainer),digests=[]
  let verified=0
  try{
    for(const block of blocks(dir,plan)){
      const b=block.index,hero=(b+2)%9
      for(const {label,results} of block.panels){
        const row=results.active[0],local=session(rt,c,b,label,row)
        const replay=await play(local,c,trainer,b,0,label,b%9,'active')
        for(const key of ['rot','cards','actions','chips','fees','topups','history','ledger'])
          check(sha(replay[key])===sha(row[key]),'replay mismatch '+[b,label,key].join('/'))
        const actual=row.stats.adapters[hero],expected=replay.stats.adapters[hero]
        check(actual.seat===hero&&actual.hands===c.hands&&actual.decisions===expected.decisions&&
          row.search.decisions===expected.decisions&&!actual.fallbacks&&!row.search.fallbacks&&
          row.search.limited===replay.search.limited&&sha(actual.routed)===sha(expected.routed)&&
          slots.every(i=>actual.routed[i].from>0&&actual.routed[i].to>0),'incomplete route or decisions')
        verified+=row.ledger.length
      }
      digests.push(sha(block))
    }
    check(verified===c.blocks*c.hands*labels.length,'missing hands')
    return {planHash:sha(plan),digests,verified}
  }finally{rt.close()}
}

async function main(){
  const [action,folder,...extra]=process.argv.slice(2)
  check(!extra.length&&name(folder)&&['run','verify'].includes(action),'run|verify NAME')
  const dir=join(root,'.local/wpk2',folder),result=join(dir,'result.json'),path=join(dir,'plan.json')
  if(action==='verify')check(existsSync(result),'missing completed capacity experiment')
  const release=lock(dir)
  try{
    const plan=prepare()
    if(action==='run')freeze(path,plan)
    check(sha(read(path))===sha(plan),'different frozen plan')
    if(action==='run'){
      const jobs=Array.from({length:plan.config.jobs},(_,lane)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{dir,lane,plan}})
        w.once('error',fail)
        w.once('exit',status=>status?fail(Error('worker exit '+status)):ok())
      }))
      for(const r of await Promise.allSettled(jobs))if(r.status==='rejected')throw r.reason
    }
    const summary=await verify(dir,plan)
    check(sha(prepare())===sha(plan)&&sha(read(path))===sha(plan),'changed capacity inputs')
    if(action==='run')freeze(result,summary)
    check(sha(read(result))===sha(summary),'different capacity results')
    console.log(JSON.stringify(summary))
  }finally{release()}
}
if(isMainThread)await main()
else await runLane(workerData)
