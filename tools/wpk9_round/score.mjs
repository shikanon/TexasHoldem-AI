import {createHash} from 'node:crypto'
import {check,sha,sum} from '../wpk9/config.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {spec,names,ids,sources,seats,verifyRequest,verifySettlement} from './table.mjs'

const make=fn=>Object.fromEntries(names.map(k=>[k,fn(k)]))
const zero=()=>({net:[],delta:0,early:0,vpip:0,pfr:0,showdown:0,positive:0,topups:0,actions:0,
  limited:0,failed:0,timeout:0,routes:{},ms:{},maxUs:0})
const inc=(x,k,n=1)=>{x[k]=(x[k]||0)+n}
const seatsPerBlock=c=>c.rotations*c.hands
export async function audit(c,index,rows,judge,integrate){
  const stats=make(zero)
  const decks=Array.from({length:c.hands},(_,i)=>pack(c,index,i))
  const cards=createHash('sha256').update(decks.join('')).digest('hex')
  let fees=0,runs=0
  const batch=[],labels=[]
  check(rows.length===c.rotations,'partial block')
  for(const [rot,w] of rows.entries()){
    check(w.index===index&&w.rot===rot&&w.cards===cards&&w.ledger.length===c.hands&&
      sha(w.keys)===sha(seats(c,index,rot)),'wrong table')
    let stack=ids.map(()=>600)
    for(const k of names)stats[k].net.push(0)
    for(const [i,h] of w.ledger.entries()){
      const q=h.request,d=decks[i]
      verifyRequest(q,d,stack,i)
      const r=await judge.request(q)
      verifySettlement(q,r)
      check(r.fee===h.fee&&sha(r.net)===sha(h.net)&&
        sha(q.actions)===sha(h.turns.map(t=>t.slice(0,2))),'inconsistent replay')
      for(const [seat,action,us,route,error,limited] of h.turns){
        const player=w.keys[seat],s=stats[player]
        check(action&&Number.isSafeInteger(us)&&us>=0&&
          ['base','static','heads','multi','table','limited'].includes(route)&&
          (error===null||typeof error==='string')&&(limited===0||limited===1),'invalid response')
        s.actions++
        s.limited+=limited
        s.failed+=Number(error!==null)
        s.timeout+=Number(error==='timeout')
        s.maxUs=Math.max(us,s.maxUs)
        inc(s.routes,route)
        inc(s.ms,Math.ceil(us/1000))
      }
      fees+=r.fee
      for(const a of ids){
        const s=stats[w.keys[a]]
        s.net[rot]+=r.net[a]
        s.positive+=Number(r.net[a]>0)
        s.topups+=Number(q.stack[a]>stack[a])
        const pre=r.actions.filter(t=>t.street===0&&t.seat===a)
        s.vpip+=Number(pre.some(t=>t.action==='c'||t.action[0]==='r'))
        s.pfr+=Number(pre.some(t=>t.action[0]==='r'))
        if(r.live.length>1&&r.live.includes(a)){
          s.showdown++
          if(integrate){
            batch.push([0,a,q.button,q.stack,q.actions,d,r.net[a],r.fee])
            labels.push(w.keys[a])
          }
        }
      }
      stack=r.next_stack
    }
  }
  if(batch.length){
    const adjusted=evaluate(batch)
    check(batch.length===adjusted.length,'missing conditional results')
    for(const [i,x] of adjusted.entries())if(x){
      const [street,n,net,actual,worst,best]=x
      check(n===[278256,465,30][street]&&net/n>=worst&&net/n<=best&&Number.isSafeInteger(net)&&
        actual===batch[i][6],'wrong postmortem')
      const s=stats[labels[i]]
      s.delta+=net/n-actual
      s.early++
      runs+=n
    }
  }
  check(sum(names.map(k=>sum(stats[k].net)))===-fees&&Math.abs(sum(names.map(k=>stats[k].delta)))<1e-6,
    'chips do not balance')
  return {index,ledger:sha(rows),fees,runs,stats}
}
const upperQ=(obj,n,p)=>{
  let left=Math.ceil(p*n)
  for(const value of Object.keys(obj).map(Number).sort((a,b)=>a-b)){
    left-=obj[value]
    if(left<=0)return value
  }
  throw Error('missing timing data')
}
export function summarize(c,blocks){
  const n=blocks.length,deals=n*seatsPerBlock(c),factor=100/(6*seatsPerBlock(c))
  const t=n>1?critical(n-1,.025):null
  const simultaneous=n>1?critical(n-1,.025/36):null
  const value=make(k=>blocks.map(b=>sum(b.stats[k].net)*factor))
  const adjusted=make(k=>blocks.map((b,i)=>value[k][i]+b.stats[k].delta*factor))
  const delta=(a,b)=>a.map((v,i)=>v-b[i])
  const players=make(k=>{
    const x=blocks.map(b=>b.stats[k])
    const add=key=>sum(x.map(s=>s[key]))
    const chips=x.flatMap(w=>w.net).sort((a,b)=>a-b)
    const ms={},routes={}
    for(const r of x){
      for(const [k,v] of Object.entries(r.ms))inc(ms,k,v)
      for(const [k,v] of Object.entries(r.routes))inc(routes,k,v)
    }
    const m=chips.length*.05
    const es5=-sum(chips.map((v,i)=>v*Math.min(1,Math.max(0,m-i))))/(6*m)
    return {absolute:blockMean(value[k],t),adjusted:blockMean(adjusted[k],t),
      rawBB:sum(chips)/6,es5,positive:chips.filter(v=>v>0).length/chips.length,
      vpip:add('vpip')/deals,pfr:add('pfr')/deals,showdown:add('showdown')/deals,
      win:add('positive')/deals,topups:add('topups'),early:add('early'),actions:add('actions'),routes,
      limited:add('limited'),failed:add('failed'),timeout:add('timeout'),p95:upperQ(ms,add('actions'),.95),
      p99:upperQ(ms,add('actions'),.99),maxMs:Math.max(...x.map(s=>s.maxUs))/1000,
      pairs:make(b=>({ordinary:blockMean(delta(value[k],value[b]),t),
        simultaneous:blockMean(delta(value[k],value[b]),simultaneous),
        adjusted:blockMean(delta(adjusted[k],adjusted[b]),t)}))}
  })
  const ranking=names.slice().sort((a,b)=>players[b].absolute.mean-players[a].absolute.mean)
  const best=players[ranking[0]]
  const leads=ranking.slice(1).filter(k=>best.pairs[k].simultaneous.lower>0)
  return {deals,rankedPlayerHands:deals*9,fees:sum(blocks.map(b=>b.fees)),runs:sum(blocks.map(b=>b.runs)),
    actions:sum(names.map(k=>players[k].actions)),ranking,leads,players}
}
export function verify(r){
  const c=spec(false)
  check(r.format==='mixed-table-comparison-1'&&sha(c)===sha(r.plan.settings)&&
    sha(sources())===sha(r.plan.sources)&&r.blocks.length===c.blocks&&
    r.blocks.every((b,i)=>b.index===i&&/^[0-9a-f]{64}$/.test(b.ledger)&&b.fees>=0&&
    sum(names.map(k=>sum(b.stats[k].net)))===-b.fees&&Math.abs(sum(names.map(k=>b.stats[k].delta)))<1e-6&&
    names.every(k=>{
      const s=b.stats[k]
      return s.net.length===9&&s.net.every(Number.isSafeInteger)&&s.actions===sum(Object.values(s.routes))&&
        sum(Object.values(s.ms))===s.actions&&s.vpip>=s.pfr&&s.vpip<=900&&s.showdown<=900&&
        s.limited>=0&&s.failed>=s.timeout&&s.timeout>=0&&s.early<=s.showdown
    }))&&r.summary.deals===216000&&r.summary.runs>0&&sha(summarize(c,r.blocks))===sha(r.summary),
    'altered same-table experiment')
  const a=r.summary.players
  for(const k of ['heads','field','full','joint','jointFull'])
    check(a[k].routes.heads>0&&((a[k].routes.multi>0)===(k!=='heads'))&&
      ((a[k].routes.table>0)===['full','jointFull'].includes(k)),'wrong observation path')
  console.log('PASS nine policies in the same game',r.summary.deals,'deals',r.summary.actions,'decisions')
  for(const k of r.summary.ranking)console.log(k,a[k].absolute.mean.toFixed(2),a[k].adjusted.mean.toFixed(2),
    a[k].failed,a[k].limited,a[k].maxMs)
}
