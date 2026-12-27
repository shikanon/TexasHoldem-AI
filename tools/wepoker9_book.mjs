// Local preflop root. Store public samples to revalidate all gates on reload.
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { Worker, decisionInput, defaultBinary } from './wepoker9_worker.mjs'

const schema = 'wpk9-public-book-v1'
const method = 'wpk9_multiway_v3'
const defaults = {profile:'wpk9-each-1sb',sb:3,bb:6,button:8,stack:Array(9).fill(600),
  mode:'flop_only',rounding:'floor',allocation:'proportional',actions:[],
  seeds:[17,29],iterations:2704,budget_ms:2400}
const ranks = '23456789TJQKA'
const integer = n=>Number.isInteger(n) && n>=0 && n<=2147483647
const seat = n=>integer(n) && n<9
const amount = n=>integer(n) && n>0
const total = xs=>xs.reduce((a,b)=>a+b,0)
const sha = x=>createHash('sha256').update(x).digest('hex')
const checksum = x=>sha(JSON.stringify(x))
function check(ok, why) { if (!ok) throw Error('WPK9 book: '+why) }

function publicRoot(q) {
  const {profile,sb,bb,button,mode,rounding,allocation,stack,actions} = q
  check(['wpk9-each-1sb','wpk9-each-1bb'].includes(profile) && amount(sb) && amount(bb) &&
    sb<bb && seat(button) && ['fixed100','flop_only','every_hand'].includes(mode) &&
    ['floor','nearest','ceil'].includes(rounding) && ['proportional','main_first'].includes(allocation),
    'bad room')
  check(Array.isArray(stack) && stack.length===9 && Array.from(stack).every(amount) && integer(total(stack)) &&
    Array.isArray(actions) && actions.length<=2048,'bad public state')
  const history = Array.from(actions,p=>{
    check(Array.isArray(p) && p.length===2 && seat(p[0]) && typeof p[1]==='string' &&
      /^(?:f|x|c|r[1-9][0-9]{0,9})$/.test(p[1]),'bad action')
    return [p[0],p[1]]
  })
  return {op:'solve',profile,sb,bb,button,mode,rounding,allocation,stack:Array.from(stack),
    actions:history,board:'',continuation:'multiway'}
}

function config(input) {
  check(input && typeof input==='object' && !Array.isArray(input) &&
    Object.keys(input).every(k=>Object.hasOwn(defaults,k)),'unknown or private field')
  const q = {...defaults,...input}
  const {iterations,budget_ms,seeds} = q
  check(amount(iterations) && iterations<=1000000 && amount(budget_ms) && budget_ms<=2400 &&
    Array.isArray(seeds) && seeds.length>=2 && seeds.length<=32 && Array.from(seeds).every(integer) &&
    new Set(seeds).size===seeds.length,'invalid search or duplicate seeds')
  const {op,board,continuation,...room} = publicRoot(q)
  return {...room,iterations,budget_ms,seeds:Array.from(seeds)}
}

function clean(result, iterations) {
  const {actor,pot,call,actions,raise_to:bounds} = result
  check(result.method===method && result.leaf==='multiway' && result.limited===false &&
    result.iterations===iterations && seat(actor) && amount(pot) && integer(call),'incomplete solve')
  const raises = bounds!==undefined
  if (raises) check(Array.isArray(bounds) && bounds.length===2 && bounds.every(amount) &&
    bounds[0]<=bounds[1],'bad raise bounds')
  check(Array.isArray(actions) && actions.length>0 && actions.length<=64 &&
    new Set(actions).size===actions.length && actions.includes(call ? 'f' : 'x') &&
    (!raises || (actions.includes('r'+bounds[0]) && actions.includes('r'+bounds[1]))),'bad menu')
  for (const a of actions) {
    if (call ? a==='f' || a==='c' : a==='x') continue
    check(raises && typeof a==='string' && /^r[1-9][0-9]*$/.test(a) &&
      +a.slice(1)>=bounds[0] && +a.slice(1)<=bounds[1],'illegal action')
  }
  const rows = {}
  let visits = 0
  for (const [key,row] of Object.entries(result.rows)) {
    check(ranks.includes(key[0]) && ranks.includes(key[1]) && (key[0]===key[1] ? key.length===2 :
      key.length===3 && ranks.indexOf(key[0])>ranks.indexOf(key[1]) && ['s','o'].includes(key[2])),
      'invalid hand class')
    const {prob,visits:n} = row
    check(amount(n) && Array.isArray(prob) && prob.length===actions.length &&
      prob.every(p=>Number.isFinite(p) && p>=0 && p<=1) && Math.abs(total(prob)-1)<1e-9,'bad policy')
    rows[key] = {visits:n,prob:[...prob]}
    visits+=n
  }
  check(visits===iterations,'missing visits')
  return {method,leaf:'multiway',limited:false,iterations,actor,pot,call,
    ...(raises ? {raise_to:[...bounds]} : {}),actions:[...actions],rows}
}

function merge(data) {
  check(data.schema===schema,'wrong version')
  const settings = config(data.config)
  const samples = new Map()
  let header
  for (const {seed,result} of data.runs) {
    check(settings.seeds.includes(seed) && !samples.has(seed),'unknown or duplicate seed')
    const {rows,...meta} = clean(result,settings.iterations)
    header ??= meta
    check(same(meta,header),'inconsistent engine replies')
    samples.set(seed,rows)
  }
  const rows = new Map()
  let supported = 0
  for (const key of new Set([...samples.values()].flatMap(Object.keys))) {
    const draws = [...samples.values()].map(r=>r[key]).filter(r=>r?.visits>=8)
    const visits = total(draws.map(r=>r.visits))
    if (draws.length<2 || visits<32) continue
    supported++
    let tv = 0
    for (const a of draws) for (const b of draws)
      tv = Math.max(tv,total(a.prob.map((p,i)=>Math.abs(p-b.prob[i])))/2)
    if (tv>.20+1e-12) continue
    const prob = header.actions.map((_,i)=>total(draws.map(r=>r.visits*r.prob[i]))/visits)
    rows.set(key,{visits,prob,max_tv:tv,seeds:draws.length})
  }
  return {root:publicRoot(settings),header,rows,supported}
}

export async function buildBook(file, input={}, {binary=defaultBinary}={}) {
  binary = resolve(binary)
  const settings = config(input)
  const digest = sha(readFileSync(binary))
  const data = {schema,engine_sha256:digest,config:settings,runs:[]}
  const worker = new Worker({binary})
  const attempts = []
  try {
    for (const seed of settings.seeds) {
      const {iterations,budget_ms} = settings
      const q = {...publicRoot(settings),iterations,budget_ms,seed}
      try {
        const r = await worker.request(q)
        if (r.limited===true) {
          attempts.push({seed,status:'limited',iterations:integer(r.iterations) ? r.iterations : null})
          continue
        }
        const result = clean(r,iterations)
        data.runs.push({seed,result})
        attempts.push({seed,status:'accepted',iterations})
      } catch (e) {
        attempts.push({seed,status:e.message==='timeout' ? 'timeout' : 'invalid'})
      }
    }
  } finally {
    worker.close()
  }
  check(sha(readFileSync(binary))===digest,'binary changed')
  const {header,rows,supported} = merge(data)
  const text = JSON.stringify({data,sha256:checksum(data)})+'\n'
  writeFileSync(file,text,{flag:'wx',mode:0o600})
  return {schema,file,engine_sha256:digest,config:settings,attempts,actor:header?.actor,
    supported_classes:supported,stable_classes:rows.size,stable:[...rows.keys()],bytes:Buffer.byteLength(text)}
}

function handClass(hole) {
  check(typeof hole==='string' && /^(?:[23456789TJQKA][cdhs]){2}$/.test(hole) &&
    hole.slice(0,2)!==hole.slice(2),'invalid hand')
  const [hi,lo] = [hole[0],hole[2]].sort((a,b)=>ranks.indexOf(b)-ranks.indexOf(a))
  return hi+lo+(hi===lo ? '' : hole[1]===hole[3] ? 's' : 'o')
}

function stamp(binary) {
  try {
    const {dev,ino,size,mtimeNs,ctimeNs} = statSync(binary,{bigint:true})
    return [dev,ino,size,mtimeNs,ctimeNs].join('/')
  } catch { return null }
}

export class BookWorker {
  #binary
  #stamp
  #book
  #worker
  #closed=false
  #hits=0
  #misses=0
  constructor(file,{binary=defaultBinary}={}) {
    this.#binary=resolve(binary)
    this.#stamp=stamp(this.#binary)
    this.#worker=new Worker({binary:this.#binary})
    try {
      check(statSync(file).size<=16*1024*1024,'book too large')
      const {data,sha256} = JSON.parse(readFileSync(file,'utf8'))
      check(checksum(data)===sha256 && data.engine_sha256===sha(readFileSync(this.#binary)),'stale book')
      this.#book=merge(data)
    } catch { this.#book=undefined }
  }
  get stats() {
    return {stable_classes:this.#book?.rows.size??0,hits:this.#hits,misses:this.#misses}
  }
  #refresh() {
    const now=stamp(this.#binary)
    if (now!==this.#stamp && !this.#closed) {
      this.#stamp=now
      this.#book=undefined
      this.#worker.close()
      this.#worker=new Worker({binary:this.#binary})
    }
  }
  request(q) {
    this.#refresh()
    return this.#worker.request(q)
  }
  lookup(q, legal) {
    this.#refresh()
    const book=this.#book
    if (!this.#closed && book?.rows.size) {
      try {
        const v=decisionInput(q)
        const h=book.header
        check(v.continuation==='multiway' && v.board==='' && v.seat===h.actor &&
          amount(v.iterations) && v.iterations<=1000000 && amount(v.budget_ms) && v.budget_ms<=2400 &&
          same(publicRoot(v),book.root),'other root')
        check(legal.call===h.call && legal.raise===!!h.raise_to &&
          (!legal.raise || same([legal.min,legal.max],h.raise_to)),'other menu')
        const name=handClass(v.hole)
        const row=book.rows.get(name)
        if (row) {
          const word=checksum([schema,book.root,v.seed]).slice(0,13)
          let u=parseInt(word,16)/2**52, i=0
          while (i+1<row.prob.length && u>=row.prob[i]) u-=row.prob[i++]
          this.#hits++
          return structuredClone({...h,method:'wpk9_book_v1',class:name,...row,action:h.actions[i]})
        }
      } catch { /* The ordinary engine checks input and legality on a miss. */ }
    }
    this.#misses++
    return undefined
  }
  async decide(q, legal) {
    return this.lookup(q,legal) ?? this.#worker.decide(q,legal)
  }
  close() {
    this.#closed=true
    this.#worker.close()
  }
}

if (import.meta.main) {
  check(process.argv[2] && process.argv.length<=4,'expected NEW_FILE [configJSON]')
  console.log(JSON.stringify(await buildBook(process.argv[2],JSON.parse(process.argv[3]??'{}')),null,2))
}
