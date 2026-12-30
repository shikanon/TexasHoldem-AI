import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {BookWorker} from '../wepoker9_book.mjs'
import {openMatches} from '../wepoker9_match.mjs'
import {observations,positionOf} from '../wepoker9_stats.mjs'
import {root,check,sum,sha,rooms,kinds,line,external,engines,agents,llms} from './config.mjs'
import {others,layout,rule,spot} from './opponents.mjs'

function add(o,k,n=1){o[k]=(o[k]??0)+n}
const total=x=>x.filter(v=>v[1]==='f').length
export const context=q=>q.board?(total(q.actions)===7?'heads_up':'multiway'):spot(q).path
function draw(actions,prob,u) {
  check(prob.length===actions.length&&prob.every(x=>Number.isFinite(x)&&x>=0)&&Math.abs(sum(prob)-1)<1e-6,'invalid engine policy')
  let last
  for(let i=0;i<actions.length;i++)if(prob[i]>0){
    last=actions[i];u-=prob[i];if(u<0)return last
  }
  return last
}

// A genome learns bounded shifts among existing legal actions at a given
// public node. Optimized by paired tournament payoffs, never test data.
export function adjust(base,bias,u) {
  if(!bias)return draw(base.actions,base.prob,u)
  const [defend,raise,size]=bias
  const totals=base.actions.filter(x=>x.startsWith('r')).map(a=>Number(a.slice(1)))
  const min=Math.min(...totals),spread=Math.max(...totals)-min
  const p=base.prob.map((x,i)=>{
    const a=base.actions[i],big=spread?(Number(a.slice(1))-min)/spread-.5:0
    return x*Math.exp(a==='f'?0:defend+(a.startsWith('r')?raise+size*big:0))
  })
  const mass=sum(p)
  return draw(base.actions,p.map(x=>x/mass),u)
}

export function valid(action,legal) {
  if(action==='x')return !legal.call
  if(action==='c'||action==='f')return legal.call>0
  if(typeof action!=='string'||!/^r[1-9]\d*$/.test(action)||!legal.raise)return false
  const n=Number(action.slice(1))
  return Number.isSafeInteger(n)&&n>=legal.min&&n<=legal.max
}

export async function runtime(c,trainer,shared={}) {
  const {evaluate}=await import(pathToFileURL(join(trainer,'src/poker.ts')).href)
  const all=kinds(c), policies=[...Object.values(c.arms),...Object.values(c.guests)]
  const extras=all.some(x=>external.includes(x))?
    await (await import('../wpk9_external/index.mjs')).createExternal(c.external):null
  const projection=all.some(x=>x.startsWith('gtopen_project'))?
    (await import('../wpk9_projection/index.mjs')).createProjection(extras):null
  const clone=all.includes('clone')?(await import('../wpk9_imitation/index.mjs')).loadClone(resolve(root,c.clone)):null
  const equity=all.some(x=>x.startsWith('equity_'))?(await import('../wpk9_equity/index.mjs')).equityRule:null
  const api=all.some(x=>agents.includes(x))||policies.some(x=>agents.includes(x.kind))?
    await import('../wpk9_agents/index.mjs'):null
  if(c.llm&&api&&!shared.budget)shared.budget=api.createBudget({maxCalls:c.llm.maxCalls,maxUsd:c.llm.maxUsd})
  const workers=new Map()
  function worker(p={}) {
    const binary=resolve(root,p.binary??c.engine),env={WPK9_PREFLOP_FILE:undefined,
      WPK9_CONTINUATION:p.continuation,WPK9_SEARCH_SCOPE:p.scope}
    if(p.weights)env.WPK9_PREFLOP_FILE=resolve(root,p.weights)
    const key=sha([binary,env,p.book])
    if(!workers.has(key))workers.set(key,p.book?
      new BookWorker(resolve(root,p.book),{binary}):new Worker({binary,env}))
    return workers.get(key)
  }
  return {evaluate,api,extras,projection,clone,equity,worker,budget:shared.budget,
    close(){for(const x of workers.values())x.close(); extras?.close()}}
}

export function roster(c,group,b) {
  const styles=layout(line(c,group),b,group==='D')
  const byId=Object.fromEntries(others.map((id,i)=>[id,styles[i]]))
  const depths=c.depths[group]??(group==='E'?[c.depth_bb,...styles.map(s=>s==='short'?18:c.depth_bb)]:null)
  return {byId,depths:depths&&Array.from({length:9},(_,i)=>depths[(i+7)%9])}
}

function shadowFee(r,button,hero) {
  let gross=0
  for(const p of r.pots)if(p.winners.includes(hero)){
    const first=p.winners.map(s=>(s-button+8)%9).sort((a,b)=>a-b)
    gross+=Math.floor(p.gross/first.length)+Number(first.indexOf((hero-button+8)%9)<p.gross%first.length)
  }
  return gross-r.won[hero]
}
export function auditReceipt(r,req) {
  check(r.net.length===9&&sum(r.net)===-r.fee&&sum(r.paid)===r.pot&&
    r.net.every((x,i)=>Number.isSafeInteger(x)&&x===r.won[i]-r.paid[i]&&r.next_stack[i]===req.stack[i]+x)&&
    sum(r.pots.map(x=>x.fee))===r.fee&&sum(r.pots.map(x=>x.gross))===r.pot,'unbalanced settlement')
}

// Only this referee sees all nine receipts. Agents receive their own projected
// decision and, once settled, the public action history with no hole cards.
export async function play(rt,c,trainer,b,room,group,rot,id) {
  const candidate=c.arms[id],hero=(2+rot)%9
  const {byId,depths}=roster(c,group,b)
  const bySeat=Array.from({length:9},(_,s)=>s===hero?'hero':byId[(s+9-rot)%9])
  const agent=new Map(),history=[],audit=[],ledger=[]
  const stats={hero:{},rivals:{},usage:{},tags:{},reasons:{},adapters:{}}
  const usage=label=>stats.usage[label]??={decisions:0,fallback:0,lookup:0,hit:0}
  let sequence=1,turns=[]
  const policyOf=kind=>c.guests[kind]??{kind}
  for(let s=0;s<9;s++){
    const kind=s===hero?candidate.kind:policyOf(bySeat[s]).kind
    if(agents.includes(kind)){
      const opts=llms.includes(kind)?{...c.llm,budget:rt.budget,audit:event=>audit.push({sequence,s,event})}:{}
      agent.set(s,rt.api.createAgent({...opts,kind,seat:s}))
    }
  }
  async function engine(q,legal,p,u) {
    const continuation=['prior','research'].includes(p.kind)?p.kind:'blueprint'
    const r=await rt.worker(p).decide({...q,continuation},legal)
    if(!r.method){
      check(r.fallback==='timeout','engine unavailable: '+r.fallback)
      return r
    }
    check(r.actor===q.seat&&valid(r.action,legal),'invalid engine reply')
    if(!q.board&&p.weights)check(r.refinement,'engine ignored refinement')
    if(!q.board&&(p.scope||p.continuation))check(r.experiment,'engine ignored search settings')
    // Use the same common draw on matching probabilities. A selective
    // search that skipped the node must choose exactly the blueprint move.
    if(continuation==='research'&&r.experiment&&r.prob)r.action=draw(r.actions,r.prob,u)
    if(continuation!=='research'){
      const original=draw(r.actions,r.prob,u)
      r.action=adjust(r,p.bias?.[context(q)],u)
      if(agents.includes(p.kind)){
        const a=await agent.get(q.seat).decide({q,legal,base:r,u,seat:q.seat,sequence})
        r.action=a.action
        if(a.fallback) r.fallback=a.fallback
      }
      if(r.action!==original)r.adjusted=true
    }
    return r
  }
  const bench={
    async opponent(input,view,random) {
      const q=decisionInput(input),s=q.seat,label=bySeat[s],legal=view.legal
      const kind=label==='switch'?(sequence<=c.switch_at?'nit':'maniac'):label
      const u=random(),use=usage(label)
      use.decisions++
      let response
      if(engines.includes(kind)||c.guests[kind]) response=await engine(q,legal,policyOf(kind),u)
      else if(kind==='clone')response=rt.clone(q,view,u)
      else if(kind.startsWith('equity_'))response={action:rt.equity(kind,q,view,u,rt.evaluate)}
      else if(llms.includes(kind)){
        const base=await engine(q,legal,{kind:'blueprint'},u)
        check(base.method,'no LLM fallback policy')
        response=await agent.get(s).decide({q,legal,base,u,seat:s,sequence})
      } else if(external.includes(kind)){
        const pre=kind.startsWith('gtopen')
        if(!pre||!q.board){
          use.lookup++
          if(kind.startsWith('gtopen_project')){
            response=await rt.projection.resolve(q,legal,u,v=>
              rule(kind.endsWith('_draw')?'guide_draw':'guide',q,view,v,rt.evaluate))
            add(use,response.source)
          }else response=await rt.extras.decide(pre?'gtopen':kind,q,legal,u)
          if(response&&!response.fallback)use.hit++
          if(response?.stack_projection)add(use,'stack_projection')
          if(response?.out_of_room)add(use,'out_of_room')
        }
        if(!response){
          check(pre,'CFR opponent unavailable')
          response={action:rule(kind.endsWith('_draw')?'guide_draw':'guide',q,view,u,rt.evaluate),
            fallback:q.board?null:'uncovered_preflop'}
        }
      } else response={action:rule(kind,q,view,u,rt.evaluate)}
      const {action,fallback}=response
      check(valid(action,legal),'illegal move from '+kind)
      if(fallback){use.fallback++;add(stats.reasons,label+'/'+fallback)}
      if(action[0]==='r')return {type:'raise',to:+action.slice(1)}
      return {type:action==='f'?'fold':'call'}
    },
    async decide({q,legal,sequence:n}) {
      check(sequence===n&&q.seat===hero,'wrong turn')
      const r=await engine(decisionInput(q),legal,candidate,q.seed/2**31)
      check(valid(r.action,legal),'invalid candidate move')
      const street=['pre','flop','turn','river'][[0,6,8,10].indexOf(q.board.length)]
      add(stats.tags,street)
      add(stats.tags,r.method??'missing')
      if(r.limited)add(stats.tags,'limited_'+street)
      if(r.fallback)add(stats.tags,'fallback_'+street)
      if(r.adjusted)add(stats.tags,'adjusted')
      if(r.refinement)add(stats.tags,'source_'+r.refinement.source)
      if(r.experiment){
        add(stats.tags,'trigger_'+r.experiment.trigger)
        for(const k of ['searched','adopted','changed'])if(r.experiment[k])add(stats.tags,k)
        for(const [i,n] of (r.experiment.rollout_actions??[]).entries())add(stats.tags,'rollout_'+i,n)
      }
      if(r.training_visits_capped<8)add(stats.tags,'low_support')
      turns.push({street,path:context(q),live:9-total(q.actions),action:r.action,method:r.method??'missing',
        fallback:r.fallback??null,limited:!!r.limited,visits:r.visits??null,ess:r.effective_visits??null})
      return r
    },
    async settle({request,sequence:n,adjustments}){
      check(n===sequence,'out of sequence')
      const r=await rt.worker().request(request)
      auditReceipt(r,request)
      const {button,bb}=request
      const receipt={button,bb,sequence,actions:r.actions,live:r.live,saw_flop:r.saw_flop}
      for(const a of agent.values())a.observe(structuredClone(receipt))
      for(const x of observations(receipt)){
        const record=x.seat===hero?stats.hero:stats.rivals[bySeat[x.seat]]??={}
        add(record,x.metric,x.hit);add(record,x.metric+'_n')
        if(x.metric==='rfi'){
          add(record,'rfi_'+x.position,x.hit);add(record,'rfi_'+x.position+'_n')
        }
      }
      const path=turns[0]?.path??'forced', post=turns.find(t=>t.street!=='pre')
      const played=r.live.includes(hero)&&r.live.length>1
      const outcome=!played?0:r.pots.some(p=>p.winners.includes(hero)&&p.winners.length>1)?2:
        r.pots.some(p=>p.winners.includes(hero))?1:-1
      history.push([r.net[hero],r.fee,shadowFee(r,button,hero),r.pot,positionOf(hero,button),path,
        post?.live??0,outcome,adjustments[hero],r.pots.length,request.stack[hero],
        turns.some(t=>t.fallback)?1:0])
      if(c.history==='ledger')ledger.push({request,adjustments,turns,net:r.net,fee:r.fee})
      sequence++;turns=[]
      return {...r,total_net:r.net}
    }
  }
  try {
    const {seed,hands,depth_bb,iterations,budget_ms,balance}=c
    const domain=JSON.stringify(['wpk9.v1',c.phase,b])
    const {run,allTimes}=await openMatches(trainer,{seed,hands,depth_bb,iterations,budget_ms,...rooms[room]},
      rt.worker(),{bench,domain,depths:depths??undefined,balance})
    const r=await run(rot,candidate.kind==='research'?'research':candidate.kind==='prior'?'prior':'blueprint')
    check(history.length===(r.ended_after??hands)&&sum(history.map(x=>x[0]))===r.hero_net_chips,'missing hands')
    for(const [s,a] of agent)stats.adapters[s]=a.stats()
    return {rot,chips:r.hero_net_chips,cards:r.audit.cards,actions:r.audit.actions,topups:r.topups,
      fees:r.table_fee_chips,search:r.search,stats,history,times:allTimes.map(t=>Math.ceil(t*1000)),
      ...(audit.length?{audit}:{}),...(ledger.length?{ledger}:{})}
  } finally { for(const a of agent.values())a.close?.() }
}
