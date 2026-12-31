// Separate descriptive check. No fit, simulation or model-selection imports.
// node tools/wpk9_context/external.mjs write|verify|check
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {check,freeze,hashFile,read,root,sha,sum} from '../wpk9/config.mjs'
import {encode} from '../wpk9_recalibrated/filter.mjs'
import {ContextModel} from './predict.mjs'

const here=import.meta.dirname
const target=join(root,'reports/wpk9-context-external.json')
const previous=read(join(root,'reports/wpk9-public-transfer.json'))
const prefix=read(join(root,'reports/wpk9-public-prefix.json'))
const fit=read(join(here,'fit.json'))
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const sources=['tools/wpk9_context/external.mjs','tools/wpk9_context/external.py',
  'tools/wpk9_context/fit.json','tools/wpk9_context/fit.mjs','tools/wpk9_context/predict.mjs',
  'tools/wpk9_bayes/model.mjs','tools/wepoker9_roster.mjs','tools/wpk9_recalibrated/filter.mjs',
  'reports/wpk9-public-transfer.json','reports/wpk9-public-prefix.json',
  'tools/wpk9_public_study/sample.py','tools/wpk9_public_study/replay.cpp',
  'tools/wpk9_public_study/ranges.json','src/multi_betting.cpp','include/multi/betting.hpp']
const plan={
  format:'wpk9-context-external-v1',doi:previous.plan.doi,license:previous.plan.license,
  creator:previous.plan.creator,promotion:false,training:fit.training,
  limitation:'Descriptive only. This previously studied 2009 no-ante sample is held out of fitting, not blind confirmation. No payoff or policy effects measured.',
  order:'Use each decision prefix. Update individual histories only after each hand. Never train shared parameters.',
  mask:previous.plan.history+' Reset if no prior first preflop action. No cross-hand linkage for Ongame.',
  columns:'V1 shared, V2 personal. Labels fold/check, call, raise. Log is average negative natural log. Multiclass Brier sums all three squared errors. Raise diagnostics include every scored action.',
  baseline:'First preflop only. Position uses all first actions by position, adding one per class as in public-prefix. PositionLegal additionally stratifies on call and raise legality and smooths legal classes only.',
  windows:'First preflop action for each player. Post includes all postflop actions. Multi is postflop with at least three live seats immediately before acting, including all-in contenders.',
  age:'past10 and past25 count prior consecutive hands with eligible first preflop action. sameChannel10 requires 10 previous hands with a matching priced/free postflop opportunity, at most one per hand.',
  calibration:'raiseEce10 bins predictions in ten equal width bins. raisePositionGap is the frequency-weighted absolute gap between mean raise prediction and observed raise frequency in each of nine positions.',
  sensitivity:'V2 minus V1. Report equal table-day means and the range of action-weighted differences dropping one calendar day at a time across all sites. No assumption of independent decisions or independent players. These are not confidence intervals.',
  sources:by(sources,k=>hashFile(join(root,k)))
}
const near=(a,b)=>Math.abs(a-b)<1e-9
const zero=()=>[0,0,0]
const seats=()=>Array.from({length:9},(_,i)=>i)

// Collapse the frozen development counts before any evaluation. The
// six-digit preflop path is legality, street, acted, raises, calls, position.
function positions(){
  const rows={}
  let n=0
  for(const [k,v] of Object.entries(fit.rows)){
    if(k.length!==6||k.slice(1,3)!=='00')continue
    n+=sum(v)
    for(const name of [k[5],k[0]+k[5]]){
      const mask=name.length===1?3:+name[0]
      const a=rows[name]??=[1,Number(!!(mask&2)),Number(!!(mask&1))]
      for(let i=0;i<3;i++)a[i]+=v[i]
    }
  }
  check(n===fit.first,'wrong development classes')
  for(const [name,v] of Object.entries(rows))rows[name]=v.map(x=>x/sum(v))
  return rows
}
const base=positions()
const legal=(a,pos)=>base[String(2*Number(!!a.call)+Number(a.can_raise))+pos]??
  (a.call?(a.can_raise?[1/3,1/3,1/3]:[.5,.5,0]):a.can_raise?[.5,0,.5]:[1,0,0])

// Decode only numeric public streams already accepted by the native
// engine. Keep the original physical seats across button rotations.
export function hand(line){
  const [site,blind,day,...fields]=line.split(' ')
  const x={site,stake:site+'_'+blind,day:+day}
  if(fields[0]==='BAD')return {...x,bad:true}
  const [g,mask,offset,flop,turn,river,...data]=fields.map(Number)
  const symbols=data.slice(0,9),[sb,bb,...all]=data.slice(9)
  check(+blind===bb&&sb>0&&sb<bb&&offset>=0&&offset<9&&mask>=0&&mask<512,'bad hand header')
  const stack=all.slice(0,9),bets=[sb,bb,0,0,0,0,0,0,0],reopen=Array(9).fill(0)
  stack[0]-=sb;stack[1]-=bb
  const actions=[],streetLive=[0,0,0]
  let live=9,folded=0,target=bb,inc=bb,pot=sb+bb,street=0
  for(let j=9;j<all.length;j+=2){
    const i=all[j],amount=all[j+1]
    if(i===-1){
      check(amount===0&&street<3,'bad street')
      streetLive[street++]=live
      bets.fill(0);reopen.fill(0);target=0;inc=bb
      continue
    }
    const call=Math.min(stack[i],target-bets[i])
    const can_raise=bets[i]+stack[i]>target&&target>=reopen[i]&&
      stack.some((chips,s)=>s!==i&&!(folded&(1<<s))&&chips+bets[s]>target)
    const action=amount<0?'f':amount>0?'r'+amount:call?'c':'x'
    actions.push({seat:(i+offset)%9,action,street,call,pot,bet:bets[i],can_raise,live})
    if(amount<0){live--;folded|=1<<i;continue}
    const paid=amount>0?amount-bets[i]:call
    if(amount>0){inc=Math.max(inc,amount-target);target=amount}
    reopen[i]=target+inc
    bets[i]+=paid;stack[i]-=paid;pot+=paid
  }
  const encoded=encode({actions,bb})
  check(streetLive.every((v,i)=>v===[flop,turn,river][i])&&
    encoded.every((v,i)=>v===symbols[i]),'native public action disagreement')
  return {...x,g,mask,streetLive,symbols,actions,button:(offset+8)%9}
}

// A new synthetic token is minted for each unlinked seat. The next-hand
// mask determines only the NEXT roster, never a current decision input.
export function continues(h,next,i){
  return !!(next&&!h.bad&&!next.bad&&h.g===next.g&&h.symbols[i]>=0&&(next.mask&(1<<i)))
}
const forecast=()=>({log:0,brier:0,raiseBrier:0,meanRaise:0,bins:Array(10).fill(0),pos:Array(9).fill(0)})
function add(model,p,y,pos){
  check(p[y]>0&&near(sum(p),1)&&p.every(v=>v>=0),'invalid forecast')
  const log=-Math.log(p[y]),e=p[2]-Number(y===2)
  const brier=(p[0]-Number(y===0))**2+(p[1]-Number(y===1))**2+e**2
  model.log+=log
  model.brier+=brier
  model.raiseBrier+=e**2
  model.meanRaise+=p[2]
  model.bins[Math.min(9,Math.floor(10*p[2]))]+=e
  model.pos[pos]+=e
  return [log,brier]
}
function avg(m,n){
  return {log:m.log/n,brier:m.brier/n,raiseBrier:m.raiseBrier/n,meanRaise:m.meanRaise/n,
    raiseEce10:sum(m.bins.map(Math.abs))/n,raisePositionGap:sum(m.pos.map(Math.abs))/n}
}
function sample(first){
  return {n:0,classes:zero(),withHistory:0,tables:new Map(),dates:new Map(),
    v1:forecast(),v2:forecast(),...(first?{position:forecast(),positionLegal:forecast()}:{})}
}
function score(s,h,a,f){
  const pos=(a.seat+9-h.button)%9
  const y=f.y
  s.n++
  s.classes[y]++
  s.withHistory+=Number(f.n>0)
  if(s.position){
    add(s.position,base[pos],y,pos)
    add(s.positionLegal,legal(a,pos),y,pos)
  }
  const [l1,b1]=add(s.v1,f.shared,y,pos),[l2,b2]=add(s.v2,f.personal,y,pos)
  for(const [m,k] of [[s.tables,h.g],[s.dates,h.day]]){
    if(!m.has(k))m.set(k,zero())
    const v=m.get(k)
    v[0]++
    v[1]+=l2-l1
    v[2]+=b2-b1
  }
}
function finish(s){
  const {n,classes,withHistory,tables,dates}=s
  if(!n)return null
  const v1=avg(s.v1,n),v2=avg(s.v2,n)
  const gap=(k,i)=>{
    const delta=v2[k]-v1[k],each=Array.from(tables.values(),t=>t[i]/t[0])
    const drop=Array.from(dates.values(),d=>(delta*n-d[i])/(n-d[0]))
    return {delta,equalTableDay:sum(each)/tables.size,
      deleteDayRange:dates.size>1?[Math.min(...drop),Math.max(...drop)]:null}
  }
  return {n,classes,withHistory,tables:tables.size,days:dates.size,
    ...(s.position?{position:avg(s.position,n),positionLegal:avg(s.positionLegal,n)}:{}),
    v1,v2,log:gap('log',1),brier:gap('brier',2)}
}
const windows=['all','past10','past25']
const scopes=['first','post','multi']
const pool=()=>({hands:0,rejected:0,street:zero(),multi:zero(),
  scores:by(scopes,k=>by(k==='first'?windows:windows.concat('sameChannel10'),()=>sample(k==='first')))})
function report(p){
  return {...p,scores:by(scopes,k=>by(Object.keys(p.scores[k]),window=>finish(p.scores[k][window])))}
}

function replay(){
  const p=spawnSync('python3',['-B',join(here,'external.py')],{cwd:root,maxBuffer:64*1024*1024,encoding:'utf8'})
  check(p.status===0,p.stderr||p.error?.message||'PHH projection failed')
  const lines=p.stdout.trim().split('\n')
  const total=pool(),sites=by(Object.keys(previous.sites),pool),stakes=by(Object.keys(previous.stakes),pool)
  let roster=seats().map(i=>'first-'+i),h=hand(lines[0]),sequence=0
  const model=new ContextModel({hero:null,roster})
  const ages=seats().map(zero)
  for(const [index,line] of lines.entries()){
    const groups=[total,sites[h.site],stakes[h.stake]]
    const next=index+1<lines.length?hand(lines[index+1]):null
    if(h.bad){
      for(const g of groups)g.rejected++
      h=next
      continue
    }
    for(const g of groups){
      g.hands++
      for(const [j,x] of h.streetLive.entries()){
        g.street[j]+=Number(x>=2)
        g.multi[j]+=Number(x>=3)
      }
    }
    const link=seats().map(i=>continues(h,next,i))
    const nextRoster=roster.map((id,i)=>link[i]?id:'new-'+index+'-'+i)
    const seen=seats().map(zero)
    let t=0
    model.observe({...h,sequence:++sequence},nextRoster,f=>{
      const a=h.actions[t++],i=f.seat
      check(a.seat===i&&a.street===f.street,'forecast order')
      if(!a.street&&f.acted)return
      const channel=a.street?(a.call?1:2):0
      check((f.n>0)===(ages[i][channel]>0),'person or channel carried across a break')
      if(a.call||a.can_raise)seen[i][channel]=1
      else return
      const criteria=['all']
      if(ages[i][0]>=10)criteria.push('past10')
      if(ages[i][0]>=25)criteria.push('past25')
      if(a.street&&ages[i][channel]>=10)criteria.push('sameChannel10')
      const metrics=a.street?(a.live>=3?['post','multi']:['post']):['first']
      for(const g of groups)for(const k of metrics)for(const w of criteria)score(g.scores[k][w],h,a,f)
    })
    check(t===h.actions.length,'missing decision')
    for(const i of seats())for(let c=0;c<3;c++)ages[i][c]=link[i]?ages[i][c]+seen[i][c]:0
    h=next
    roster=nextRoster
  }
  return {plan,total:report(total),sites:by(Object.keys(sites),k=>report(sites[k])),
    stakes:by(Object.keys(stakes),k=>report(stakes[k]))}
}

export function validate(result){
  check(sha(result.plan)===sha(plan),'diagnostic provenance mismatch')
  function audit(p,ref,pos){
    const first=p.scores.first
    for(const k of ['hands','rejected','street','multi'])check(sha(p[k])===sha(ref[k]),'replay total '+k)
    check(sha(first.all.classes)===sha(ref.classes),'first class totals')
    for(const w of windows)check((first[w]?.n??0)===(ref[w]?.online.n??0),'prior opportunity ages')
    check((first.past10?.tables??0)===ref.matchedTableDays,'prior table-days')
    if(pos)check(pos.n===first.all.n&&near(pos.log[1],first.all.position.log)&&
      near(pos.raiseBrier[1],first.all.position.raiseBrier),'position prior disagreement')
    for(const k of scopes)for(const s of Object.values(p.scores[k]))if(s){
      check(sum(s.classes)===s.n&&s.n>=s.withHistory&&s.tables>0&&s.days>0,'sample counts')
      for(const field of ['log','brier'])check(near(s.v2[field]-s.v1[field],s[field].delta),'bad delta')
      for(const m of [s.v1,s.v2])check(m.log>0&&m.brier>=m.raiseBrier&&m.raiseEce10>=0&&
        m.raisePositionGap>=0&&m.meanRaise>0&&m.meanRaise<1,'bad prediction scores')
    }
  }
  audit(result.total,previous.total,prefix.scores.all)
  for(const key of ['sites','stakes'])for(const [k,ref] of Object.entries(previous[key]))
    audit(result[key][k],ref,key==='sites'?prefix.scores[k]:null)
  check(!result.sites.ong.scores.first.all.withHistory&&!result.sites.ong.scores.post.all.withHistory,
    'Ongame identity linkage')
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const op=process.argv[2]
  check(['write','check','verify'].includes(op),'external.mjs write|verify|check')
  const result=op==='check'?read(target):replay()
  validate(result)
  if(op==='write')freeze(target,result)
  if(op==='verify')check(sha(result)===sha(read(target)),'different external results')
  console.log('PASS descriptive PHH context transfer',result.total.hands,sha(result))
}
