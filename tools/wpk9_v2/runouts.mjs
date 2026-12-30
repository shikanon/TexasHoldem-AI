// Retrospective analysis only. Reconstruct the synthetic deck using the
// referee's public experiment seed AFTER the trial has completely finished.
// No dealer payload or undealt card goes through a decision process.
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {check,read,freeze,root,sha,sum,hashFile} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const program=join(root,'build/wpk2_runouts')
const fresh=[...'23456789TJQKA'].flatMap(r=>[...'shdc'].map(s=>r+s))
const names=['pre','flop','turn']

// Must match the independently audited physical deal in wpk9/ledger.mjs.
// The preflop pool has 34 cards. Folded players' cards remain unavailable.
export function pack(c,b,i){
  const domain=JSON.stringify(['wpk9.v1',c.phase,b])
  const key=JSON.stringify([domain,c.seed,'deck',i+1])
  const a=fresh.slice()
  let at=32,n=0,buf
  for(let k=52;k>1;--k){
    let v
    do {
      if(at===32){
        buf=createHash('sha256').update(key).update(String(n++)).digest()
        at=0
      }
      v=buf.readUInt32LE(at)
      at+=4
    }while(v>=Math.floor(2**32/k)*k)
    const t=v%k
    ;[a[t],a[k-1]]=[a[k-1],a[t]]
  }
  return a.slice(0,23).join('')
}

export function evaluate(batch,slow=false){
  return JSON.parse(execFileSync(program,slow?['--slow-check']:[],
    {input:JSON.stringify(batch)+'\n',maxBuffer:64*1024*1024,encoding:'utf8'}))
}
function summarize(c,b){
  const deals=Array.from({length:c.hands},(_,i)=>pack(c,b.index,i))
  const digest=createHash('sha256').update(deals.join('')).digest('hex')
  const batch=[],labels=[]
  const results={}
  for(const p of b.panels){
    const cell=results[p.label]={}
    for(const [k,rows] of Object.entries(p.results)){
      const t=cell[k]={chips:0,adjustment:0,exposures:0,
        streets:names.map(()=>({count:0,runouts:0,adjustment:0}))}
      for(const row of rows){
        const hero=(row.rot+2)%9
        check(row.cards===digest&&row.history.length===c.hands,'deck mismatch')
        t.chips+=row.chips
        for(const [i,e] of row.ledger.entries()){
          if(!row.history[i][7])continue
          const q=e.request
          const cards=deals[i]
          check(q.show[hero]&&q.board.length===10&&cards.slice(36)===q.board&&
            q.show.every((hand,s)=>hand===null||hand===cards.slice(4*s,4*s+4))&&
            e.net[hero]===row.history[i][0],'showdown mismatch')
          batch.push([p.room,hero,q.button,q.stack,q.actions,cards,e.net[hero],e.fee])
          labels.push(t)
          t.exposures++
        }
      }
    }
  }
  const replies=evaluate(batch)
  check(replies.length===batch.length,'missing conditional payoffs')
  for(const [i,r] of replies.entries())if(r){
    const [street,n,total,actual,worst,best]=r
    check(n===[278256,465,30][street]&&Number.isSafeInteger(total)&&actual===batch[i][6]&&
      worst<=total/n&&total/n<=best&&worst<=actual&&actual<=best,'invalid conditional payoff')
    const diff=total/n-actual
    const t=labels[i],s=t.streets[street]
    s.count++;s.runouts+=n;s.adjustment+=diff
    t.adjustment+=diff
  }
  return results
}

export function analyze(dir,out,report){
  const plan=read(join(dir,'plan.json')),c=plan.config
  check(report.plan===sha(plan)&&c.history==='ledger'&&c.room_ids.length===1&&
    c.hands===100&&c.blocks>1&&c.rotations===9&&c.balance==='carry','need a completed nine-seat study')
  if(c.phase==='holdout')check(report.receipt==='OK '+report.replayed+' 手已复算结算 '+report.records,
    'finish full independent receipt verification first')
  const source=hashFile(program),script=hashFile(join(root,'tools/wpk9_v2/runouts.mjs'))
  const stamp=sha([script,source,report.records,report.plan])
  const data=[],hashes=[]
  for(const b of blocks(dir,plan)){
    const hash=sha(b)
    hashes.push(hash)
    const f=join(out+'.parts',String(b.index)+'.json')
    if(!existsSync(f))freeze(f,{stamp,hash,values:summarize(c,b)})
    const v=read(f)
    check(v.stamp===stamp&&v.hash===hash,'incompatible partial summary')
    data.push(v.values)
    if(data.length%10===0||data.length===c.blocks)console.error(data.length+'/'+c.blocks)
  }
  check(sha(hashes)===report.records&&hashFile(program)===source,'changed ledger or executable')
  const base=c.baseline,norm=c.rotations*6
  const panels=c.lineups.map((label,i)=>{
    const originals=report.panels[i].arms
    check(report.panels[i].label===label,'lineup order changed')
    const arms={}
    const t=critical(c.blocks-1,.025)
    for(const k of Object.keys(c.arms)){
      const records=data.map(row=>row[label][k])
      const chips=sum(records.map(r=>r.chips))
      const showdowns=sum(records.map(r=>r.exposures))
      check(chips===originals[k].chips&&showdowns===originals[k].showdowns,'wrong archived totals')
      const streets=Object.fromEntries(names.map((name,i)=>{
        const subset=records.map(r=>r.streets[i])
        return [name,{locked:sum(subset.map(r=>r.count)),runouts:sum(subset.map(r=>r.runouts)),
          adjustment:sum(subset.map(r=>r.adjustment))/(norm*c.blocks)}]
      }))
      const corrected=records.map(v=>(v.chips+v.adjustment)/norm)
      const diffs=records.map((v,j)=>corrected[j]-
        (data[j][label][base].chips+data[j][label][base].adjustment)/norm)
      arms[k]={showdowns,streets,observed:originals[k].bb100,absolute95:blockMean(corrected,t),
        delta95:blockMean(diffs,t),blocks:corrected}
    }
    return {label,arms}
  })
  const v={format:'wpk2-runouts-1',key:report.key??null,plan:report.plan,records:report.records,
    source,script,baseline:base,replayed:report.replayed,panels}
  freeze(out,v)
  return v
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [dir,out,report]=process.argv.slice(2)
  check(dir&&out,'runouts.mjs FINISHED_RUN OUT.json [VERIFIED_REPORT.json]')
  const r=analyze(dir,out,read(report||join(dir,'results.json')))
  for(const p of r.panels)for(const [k,t] of Object.entries(p.arms))
    console.log(p.label,k,'observed',t.observed.toFixed(2),'adjusted',t.absolute95.mean.toFixed(2))
}
