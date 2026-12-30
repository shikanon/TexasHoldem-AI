import {existsSync,mkdirSync,readFileSync,appendFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {normalize,provenance,read,sha,freeze,check,root,sum,rooms,kinds} from './config.mjs'
import {play,runtime,roster} from './play.mjs'
export {verifyLedger} from './ledger.mjs'

export const blockPath=(path,b)=>join(path,'block-'+b+'.json')
const seq=n=>Array.from({length:n},(_,i)=>i)
const ids=c=>Object.keys(c.arms)
export function lock(dir) {
  mkdirSync(dir,{recursive:true})
  const f=join(dir,'.running')
  if(existsSync(f)){
    const pid=Number(readFileSync(f))
    check(Number.isSafeInteger(pid)&&pid>0,'invalid lock '+f)
    try {process.kill(pid,0);throw Error('active WPK9 run '+pid)}
    catch(e){if(e.code!=='ESRCH')throw e}
    unlinkSync(f)
  }
  writeFileSync(f,String(process.pid),{flag:'wx'})
  return ()=>unlinkSync(f)
}

// Record each reservation *before* the API call. Interrupted requests count
// against a resumed run's ceiling, even when no completed block was written.
async function budgetJournal(dir,c) {
  if(!c.llm)return
  const {createBudget}=await import('../wpk9_agents/index.mjs')
  const path=join(dir,'calls.jsonl'), budget=createBudget(c.llm)
  const pending=new Map()
  let serial=0
  if(existsSync(path))for(const line of readFileSync(path,'utf8').trim().split('\n').filter(Boolean)){
    const e=JSON.parse(line)
    if('reserve' in e){
      const end=budget.reserve(e.reserve)
      check(end&&e.id===++serial,'invalid previous LLM reservation')
      pending.set(e.id,end)
    }else {pending.get(e.id)(e.actual);pending.delete(e.id)}
  }
  for(const end of pending.values())end(null)
  const log=e=>appendFileSync(path,JSON.stringify(e)+'\n',{mode:0o600,flush:true})
  return {stats:budget.stats,reserve(usd){
    const end=budget.reserve(usd)
    if(!end)return null
    const id=++serial;log({id,reserve:usd})
    return actual=>{const x=end(actual);log({id,actual});return x}
  }}
}
export function validateBlock(plan,b,block) {
  const c=plan.config
  check(['wpk9-1.0','wpk9-1.1'].includes(plan.version),'unknown run format')
  check(block.index===b&&block.plan===sha(plan)&&block.panels.length===c.room_ids.length*c.lineups.length,'mismatched block '+b)
  const hashes=new Map()
  let i=0
  for(const room of c.room_ids)for(const label of c.lineups){
    const p=block.panels[i++]
    check(p.room===room&&p.label===label&&sha(p.roster)===sha(roster(c,label,b))&&
      sha(Object.keys(p.results))===sha(ids(c)),'panel mismatch')
    for(const [arm,rows] of Object.entries(p.results)){
      check(rows.length===c.rotations,'missing rotation')
      for(const [j,r] of rows.entries()){
        const n=r.history.length
        check(r.rot===(j+b)%9&&n>0&&(c.balance==='no_rebuy'?n<=c.hands:n===c.hands)&&
          r.history.every(h=>h.length===12&&[0,1,2,3,6,7,8,9,10,11].every(k=>Number.isSafeInteger(h[k]))&&
            h[1]>=0&&h[1]<=h[3]&&h[2]>=0&&h[2]<=h[1]&&h[8]>=0&&h[9]>=1&&h[10]+h[0]>=0&&[0,1].includes(h[11]))&&
          sum(r.history.map(h=>h[0]))===r.chips&&sum(r.history.map(h=>h[1]))===r.fees&&
          r.times.every(x=>Number.isSafeInteger(x)&&x>=0)&&r.search.decisions===r.times.length&&
          r.search.timeouts===(r.search.reasons.timeout??0)&&sum(Object.values(r.search.reasons))===r.search.fallbacks&&r.search.decisions===r.search.adopted+r.search.fallbacks&&
          (c.history!=='ledger'||r.ledger?.length===n),'incomplete replay '+arm)
        check(/^[a-f0-9]{64}$/.test(r.cards)&&(!hashes.has(n)||hashes.get(n)===r.cards),'unpaired cards')
        hashes.set(n,r.cards)
      }
    }
  }
  return [...hashes.values()]
}
export function loadBlock(dir,plan,i) {
  const {hash,data}=read(blockPath(dir,i))
  check(sha(data)===hash,'block digest mismatch '+i)
  validateBlock(plan,i,data)
  return data
}
export function *blocks(dir,plan) {
  const seen=new Set()
  for(let b=0;b<plan.config.blocks;b++){
    const data=loadBlock(dir,plan,b)
    const hash=data.panels[0].results[plan.config.baseline][0].cards
    check(!seen.has(hash),'duplicate deck block')
    seen.add(hash)
    yield data
  }
}
export async function run(input,dir,trainer,progress=()=>{}) {
  const c=normalize(input)
  const release=lock(dir)
  const lanes=[]
  try{
    const budget=await budgetJournal(dir,c)
    for(let i=0;i<Math.min(c.jobs,c.rotations);i++)lanes.push(await runtime(c,trainer,{budget}))
    const rt=lanes[0]
    const external=rt.extras?structuredClone(rt.extras.identity):null
    if(external) {
      const loaded=external.gtopen
      external.gtopen={}
      if(kinds(c).some(x=>x.startsWith('gtopen')))for(const i of c.room_ids){
        const {ante,mode}=rooms[i],key=ante+'-'+mode
        if(mode==='fixed100')continue
        check(loaded[key]&&!loaded[key].missing,'missing GTOpen table '+key)
        external.gtopen[key]=loaded[key]
      }
    }
    const plan={version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),external,
      projection:rt.projection?.identity??null}
    freeze(join(dir,'plan.json'),plan)
    const stamp=sha(plan)
    for(let b=0;b<c.blocks;b++){
      const f=blockPath(dir,b)
      if(existsSync(f)){loadBlock(dir,plan,b);continue}
      const data={index:b,plan:stamp,panels:[]}
      for(const room of c.room_ids)for(const label of c.lineups){
        const p={room,label,roster:roster(c,label,b),results:Object.fromEntries(ids(c).map(id=>[id,[]]))}
        const rotations=seq(c.rotations)
        await Promise.all(lanes.map(async lane=>{
          while(rotations.length){
          const j=rotations.shift()
          // Rotate execution order as well, to balance transient load.
          const names=ids(c)
          for(const i of seq(names.length)){
            const id=names[(b+j+i)%names.length]
            p.results[id][j]=await play(lane,c,trainer,b,room,label,(b+j)%9,id)
          }
          }
        }))
        data.panels.push(p)
      }
      validateBlock(plan,b,data)
      freeze(f,{hash:sha(data),data})
      progress({block:b+1,total:c.blocks,dir})
      if(c.rest_ms&&b+1<c.blocks)await delay(c.rest_ms)
    }
    check(sha(provenance(c,trainer))===sha(plan.inputs),'runtime changed during run')
    if(rt.extras)for(const x of Object.values({...plan.external.gtopen,
      narrow:plan.external.cfr_narrow,wide:plan.external.cfr_wide})) {
      check(sha(readFileSync(x.path))===x.sha256&&(!x.binary||sha(readFileSync(x.binary))===x.binary_sha256),'external opponent changed')
    }
    if(budget)freeze(join(dir,'usage.json'),budget.stats())
    return plan
  }finally{for(const lane of lanes)lane.close();release()}
}
