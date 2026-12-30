import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync,readFileSync,existsSync,mkdirSync,linkSync,unlinkSync,readdirSync } from 'node:fs'
import { dirname,join,resolve } from 'node:path'
import { styles,tables } from './opponents.mjs'

export const root=resolve(import.meta.dirname,'../..')
export const check=(ok,msg)=>{if(!ok)throw Error('WPK9: '+msg)}
export const read=f=>JSON.parse(readFileSync(f,'utf8'))
export const sha=x=>createHash('sha256').update(Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex')
export const hashFile=f=>sha(readFileSync(f))
export const sum=xs=>xs.reduce((a,b)=>a+b,0)
export function publish(file,data) {
  mkdirSync(dirname(file),{recursive:true})
  const tmp=join(dirname(file),'.'+randomUUID()+'.tmp')
  writeFileSync(tmp,data,{flag:'wx',mode:0o600})
  try { linkSync(tmp,file) } finally { unlinkSync(tmp) }
}
export function freeze(file,obj) {
  const json=JSON.stringify(obj,(_,v)=>{
    check(typeof v!=='number'||Number.isFinite(v),'non-finite data')
    return v
  })
  if(!existsSync(file))publish(file,json+'\n')
  check(sha(read(file))===sha(obj),'frozen file differs: '+file)
}
export function only(obj,keys,label) {
  check(obj && typeof obj==='object' && !Array.isArray(obj),label+' must be an object')
  for(const k of Object.keys(obj))check(keys.includes(k),'unknown '+label+' option: '+k)
}
export const int=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max
export const name=s=>typeof s==='string'&&/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(s)&&!(s in Object.prototype)
export const rooms=[3,6].flatMap(ante=>['flop_only','every_hand','fixed100'].map(mode=>({ante,mode})))
export const external=['cfr_narrow','cfr_wide','gtopen','gtopen_draw','gtopen_project','gtopen_project_draw']
export const llms=['llm','llm_memory','llm_prior']
export const agents=['adaptive','adaptive_hu',...llms]
export const engines=['blueprint','prior','research','adaptive','adaptive_hu']
export const opponentKinds=[...Object.keys(styles),...engines,...external,...llms,'switch','clone','equity_tight','equity_loose']
export const contexts=['unopened','limp','open','squeeze','3bet','4bet+','heads_up','multiway']
export const defaults={
  phase:'pilot',seed:1,blocks:1,hands:10,rotations:1,depth_bb:100,balance:'carry',
  room_ids:[0],lineups:['A','R'],custom:{},depths:{},arms:{current:{kind:'blueprint'},prior:{kind:'prior'}},
  baseline:'current',guests:{},iterations:5408,budget_ms:2400,switch_at:50,rest_ms:0,
  primary:'R',strong:[],require_blocks:40,max_fallback:.2,history:'summary',llm:null,
  clone:'tools/wpk9_imitation/synthetic.json',external:{},engine:'build/wepoker9',bootstrap:2000,jobs:1
}
export function policy(p) {
  only(p,['kind','weights','continuation','scope','bias','binary','book'],'policy')
  check(engines.includes(p.kind),'unknown policy')
  if(p.weights!==undefined)check(typeof p.weights==='string'&&p.weights&&p.kind!=='prior','invalid weights')
  if(p.binary!==undefined)check(typeof p.binary==='string'&&p.binary,'invalid binary')
  if(p.continuation!==undefined)check(p.kind==='research'&&['normal','fold','call','raise','mixed'].includes(p.continuation),'invalid continuation')
  if(p.scope!==undefined)check(p.kind==='research'&&['selective','all'].includes(p.scope),'invalid scope')
  if(p.book!==undefined)check(p.kind==='research'&&typeof p.book==='string'&&p.book&&!p.weights && !p.scope&&!p.continuation,'book needs matching unmodified search engine')
  if(p.bias!==undefined) {
    check(p.kind==='blueprint','bias requires blueprint')
    only(p.bias,contexts,'bias')
    for(const v of Object.values(p.bias))check(Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<=1.5),'bad logit weights')
  }
  return p
}
export function normalize(input) {
  only(input,Object.keys(defaults),'experiment')
  const c={...defaults,...input}
  const {phase,room_ids,lineups,custom,depths,arms,guests,llm}=c
  if(input.primary===undefined&&!lineups.includes(c.primary)) c.primary=lineups[0]
  check(['pilot','train','validation','holdout'].includes(phase),'invalid phase')
  for(const [k,min,max] of [['hands',1,500],['blocks',1,10000],['rotations',1,9],['depth_bb',2,2000],
    ['iterations',1,1000000],['budget_ms',1,2400],['seed',0,2**48-1],['switch_at',1,500],
    ['rest_ms',0,10000],['require_blocks',40,10000],['bootstrap',500,100000]]) check(int(c[k],min,max),'invalid '+k)
  check(['carry','reset','no_rebuy'].includes(c.balance)&&['summary','ledger'].includes(c.history),'bad replay options')
  check(Number.isFinite(c.max_fallback)&&c.max_fallback>=0&&c.max_fallback<=1,'bad fallback ceiling')
  check(int(c.jobs,1,8)&&(!c.llm||c.jobs===1),'jobs must be 1..8, or 1 for LLM')
  check(typeof c.clone==='string'&&c.clone,'invalid clone model')
  only(c.external,['strictStacks','timeoutMs'],'external')
  if('strictStacks' in c.external)check(typeof c.external.strictStacks==='boolean','invalid strictStacks')
  check(typeof c.engine==='string'&&c.engine,'missing engine')
  const unique=a=>Array.isArray(a)&&new Set(a).size===a.length
  check(unique(room_ids)&&room_ids.length&&room_ids.every(x=>int(x,0,5)),'invalid room_ids')
  check(unique(lineups)&&lineups.length&&lineups.length<=32&&lineups.every(name),'bad lineups')
  check(lineups.includes(c.primary)&&unique(c.strong)&&c.strong.every(x=>x!==c.primary&&lineups.includes(x)),'invalid primary/strong panels')
  for(const obj of [arms,guests,custom,depths,c.external])only(obj,Object.keys(obj),'mapping')
  check(Object.keys(arms).length>=2&&Object.keys(arms).length<=24&&Object.hasOwn(arms,c.baseline),'expected baseline and challenger')
  for(const [id,p] of Object.entries(arms)) {check(name(id),'invalid policy ID');policy(p)}
  for(const [id,p] of Object.entries(guests)) {check(name(id)&&!opponentKinds.includes(id),'invalid guest ID');policy(p)}
  for(const [id,line] of Object.entries(custom)) {
    check(name(id)&&!Object.hasOwn(tables,id)&&Array.isArray(line)&&line.length===8,'invalid custom lineup')
    for(const seat of line) check(opponentKinds.includes(seat)||Object.hasOwn(guests,seat),'invalid guest '+seat)
  }
  for(const id of lineups)check(Object.hasOwn(tables,id)||Object.hasOwn(custom,id),'unknown lineup '+id)
  for(const [id,depth] of Object.entries(depths))
    check(lineups.includes(id)&&Array.isArray(depth)&&depth.length===9&&depth.every(x=>int(x,2,2000)),'depths must be nine BB amounts, hero first')
  if(llm!==null) {
    only(llm,['model','endpoint','role','keyEnv','maxCalls','maxUsd','maxTokens','timeoutMs','temperature','freeSizing','inputUsdPerM','outputUsdPerM','structured','summarize','useSummary'],'llm')
    check(typeof llm.model==='string'&&llm.model&&int(llm.maxCalls,1,1000000)&&
      Number.isFinite(llm.maxUsd)&&llm.maxUsd>=0,'LLM requires model and explicit spending limits')
    const url=new URL(llm.endpoint)
    check(!url.username&&!url.password&&!url.search&&!url.hash,'use environment for credentials')
  }
  if(kinds(c).some(x=>llms.includes(x)))check(llm,'LLM lineup requires configured endpoint')
  return c
}
export const line=(c,k)=>c.custom[k]??tables[k]
export const kinds=c=>[...new Set(c.lineups.flatMap(k=>line(c,k)))]
export function provenance(c,trainer) {
  const paths=['tools/wepoker9_match.mjs','tools/wepoker9_worker.mjs','tools/wepoker9_trainer.mjs',
    'tools/wepoker9_roster.mjs','tools/wepoker9_stats.mjs','tools/wepoker9_rating.mjs','tools/wepoker9_book.mjs',c.engine]
  for(const p of [...Object.values(c.arms),...Object.values(c.guests)])for(const field of ['weights','binary','book'])if(p[field])paths.push(p[field])
  for(const d of ['tools/wpk9',...(kinds(c).some(x=>agents.includes(x))||[...Object.values(c.arms),...Object.values(c.guests)].some(x=>agents.includes(x.kind))?['tools/wpk9_agents']:[]),
    ...(kinds(c).some(x=>external.includes(x))?['tools/wpk9_external']:[])])
    for(const f of readdirSync(join(root,d))) if(f.endsWith('.mjs')&&(d!=='tools/wpk9'||
      ['run.mjs','play.mjs','opponents.mjs','config.mjs'].includes(f)))paths.push(join(d,f))
  for(const [pattern,subdir] of [[/^gtopen_project/,'projection'],[/^clone$/,'imitation'],[/^equity_/,'equity']]){
    if(!kinds(c).some(k=>pattern.test(k)))continue
    const d='tools/wpk9_'+subdir
    for(const file of readdirSync(join(root,d)))if(file.endsWith('.mjs'))paths.push(join(d,file))
  }
  if(kinds(c).includes('clone'))paths.push(c.clone)
  const sources=Object.fromEntries([...new Set(paths)].sort().map(f=>[f,hashFile(resolve(root,f))]))
  const trainerFiles=['server/friends/hand.ts','src/friends/model.ts','src/poker.ts','src/play/engine.ts',
    'src/play/decision.ts','src/play/rules.ts','src/play/tournament.ts']
  return {node:process.version,sources,trainer:Object.fromEntries(trainerFiles.map(f=>[f,hashFile(join(trainer,f))]))}
}
