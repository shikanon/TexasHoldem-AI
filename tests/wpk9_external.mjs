// Requires "make build/wepoker9 build/wepoker9_replay" and the external CLI.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createExternal } from '../tools/wpk9_external/index.mjs'

const root = {profile:'wpk9-each-1sb',sb:3,bb:6,button:8,stack:Array(9).fill(600),actions:[]}
const q = {...root,op:'decide',board:'',mode:'flop_only',rounding:'floor',allocation:'proportional',
  seat:2,hole:'AhAd',budget_ms:900,iterations:1,seed:11,continuation:'blueprint'}
const legal = {call:6,raise:true,min:12,max:597}
const cards = [...'cdhs'].flatMap(s => [...'23456789TJQKA'].map(r => r+s))
const holes = cards.flatMap((a,i) => cards.slice(i+1).map(b => a+b))
const replay = fileURLToPath(new URL('../build/wepoker9_replay',import.meta.url))
const ext = createExternal()
const manifest = readFileSync(new URL('../tools/wpk9_external/data/SHA256SUMS',import.meta.url),'utf8')
const frozen = Object.fromEntries(manifest.trim().split('\n').map(line => {
  const [sha,file] = line.split('  ')
  return [file,sha]
}))
function frozenAsset(info) {
  const filename = info.path.split('/').at(-1)
  assert.match(info.sha256,/^[a-f0-9]{64}$/)
  assert.equal(info.sha256,frozen[filename],filename+' checksum')
}
function normalized(r) {
  assert.equal(new Set(r.actions).size,r.actions.length)
  assert(r.actions.includes(r.action))
  assert.equal(r.actions.length,r.prob.length)
  assert(r.prob.every(p => Number.isFinite(p) && p>=0 && p<=1))
  assert(Math.abs(r.prob.reduce((s,x)=>s+x,0)-1)<1e-8)
}
async function checkCfr(kind,wide) {
  const info = ext.identity[kind]
  frozenAsset(info)
  const policy = JSON.parse(readFileSync(info.path))
  assert.equal(policy.solver_version,'2.0.2')
  assert.equal(policy.seed,wide?719977:719663)
  assert.equal(policy.iterations,wide?50000:40000)
  assert.equal(policy.traversals,9*policy.iterations)
  assert.equal(policy.rows,Object.keys(policy.table).length)
  assert.equal(policy.pre.length,169)
  for (const [k,[support,p]] of Object.entries(policy.table)) {
    assert(support>0 && p.every(x=>x>=0 && x<=1) && Math.abs(p.reduce((s,x)=>s+x,0)-1)<1e-8)
    const packed = Math.floor(Number(k)/(wide?15:11))
    const mask = packed%(wide?8:2)
    const pressure = Math.floor(packed/(wide?8:2))%(wide?4:3)
    assert.equal(p.length,1+Number(pressure>0)+[1,2,4].filter(flag=>mask&flag).length)
  }
  const call = (input,limits=legal,u=.5) => ext.decide(kind,input,limits,u)
  const rootActions = wide?['f','c','r20','r37','r597']:['f','c','r34']
  for (const hole of holes) {
    const r = await call({...q,hole})
    normalized(r)
    assert.deepEqual(r.actions,rootActions)
    assert(r.seen && !r.fallback)
    assert.deepEqual(policy.table[r.infoset],[r.average_updates,r.prob])
  }
  const a = await call(q)
  assert.deepEqual(a,await call({...q,hole:'AdAh',opponentHoles:['KsKd'],futureBoard:'2c3d4h'}))
  assert.deepEqual(a,await call({...q,seed:19}))
  assert.equal(a.infoset,(await call({...q,button:0,seat:3})).infoset)
  assert(a.action.startsWith('r'))
  assert.equal((await call({...q,hole:'7c2d'})).action,'f')
  assert.equal((await call(q,legal,0)).action,'f')
  await assert.rejects(call({...q,hole:'AdAd'}))
  await assert.rejects(call({...q,seat:4}))
  await assert.rejects(call({...q,board:'QsJsKs'}))
  await assert.rejects(call(q,{...legal,min:99}))
  const other = await call({...q,profile:'wpk9-each-1bb',mode:'fixed100'},{...legal,max:594})
  assert(other.out_of_room && other.pot===63)
  const callers = [2,3,4,5,6,7,8,0].map(i=>[i,'c']).concat([[1,'x']])
  const sizes = [['r27','r60'],['r40','r81'],['r40','r121']]
  for (const [idx,board] of ['KsAd2c','KsAd2c7s','KsAd2c7s3h'].entries()) {
    const actions = callers.concat(Array.from({length:idx*9},(_,j)=>[j%9,'x']))
    const r = await call({...q,hole:'TdJc',board,seat:0,actions},{call:0,raise:true,min:6,max:591})
    normalized(r)
    assert.deepEqual(r.actions,wide?['x',...sizes[idx],'r591']:['x','r54'])
  }
  const stack = [600,660,16,600,300,900,700,600,300]
  const short = await call({...q,stack},{...legal,max:13})
  assert.deepEqual(short.actions,['f','c','r13'])
  assert(short.stack_projection)
  if (wide) assert(!short.seen && short.fallback==='unseen' && short.average_updates===0)
  const two = await call({...q,seat:4,actions:[[2,'r17'],[3,'r51']]},{...legal,call:51,min:85})
  assert.equal(two.actions.length>2,wide)
  const three = await call({...q,seat:5,actions:[[2,'r17'],[3,'r51'],[4,'r102']]},{...legal,call:102,min:153})
  assert.deepEqual(three.actions,['f','c'])
  console.log(kind,policy.rows,'rows and',holes.length,'starting hands verified')
}

async function checkGtopen(ante,mode) {
  const info = ext.identity.gtopen[ante+'-'+mode]
  frozenAsset(info)
  const table = JSON.parse(readFileSync(info.path))
  assert.equal(table.iterations,46)
  assert.equal(table.gaps.length,9)
  assert(table.gaps.every(Number.isFinite) && table.evs.every(Number.isFinite))
  const profile = ante===3 ? 'wpk9-each-1sb' : 'wpk9-each-1bb'
  const base = {...q,profile,mode}
  const l = {...legal,max:600-ante}
  const ask = (input,limits=l) => ext.decide('gtopen',input,limits,.5)
  const aa = await ask(base)
  assert(aa?.approximate && aa.seen && !aa.stack_projection)
  assert.deepEqual(aa.actions,['f','r18'])
  assert.equal(aa.hand_class,168)
  assert.equal((await ask({...base,hole:'AsKs'})).hand_class,12*13+11)
  assert.equal((await ask({...base,hole:'KsAh'})).hand_class,11*13+12)
  assert.deepEqual(aa,await ask({...base,hole:'AdAh',futureBoard:'2c3d4h'}))
  assert.deepEqual(aa.prob,(await ask({...base,button:0,seat:3})).prob)
  assert.equal(await ask({...base,mode:'fixed100'}),null)
  assert.equal(await ask({...base,board:'Ah7cKs'}),null)
  assert.equal(await ask({...base,seat:3,actions:[[2,'r21']]}),null)
  assert.equal(await ask({...base,seat:3,actions:[[2,'c']]}),null)
  const shifted = {...base,stack:[590,...base.stack.slice(1)]}
  assert((await ask(shifted)).stack_projection)
  const strict = createExternal({strictStacks:true})
  try { assert.equal(await strict.decide('gtopen',shifted,l,.5),null) } finally { strict.close() }
  const paths = Object.entries(table.rows)
  const queries = paths.map(([path]) => ({...root,profile,
    actions:path.split('.').filter(Boolean).map(step=>[(Number(step[0])+2)%9,step.slice(1)])}))
  const results = execFileSync(replay,[],{input:queries.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8',maxBuffer:1<<23})
    .trim().split('\n').map(line=>JSON.parse(line))
  assert.equal(results.length,paths.length)
  for (const [i,{actor,street,call,raise_to}] of results.entries()) {
    const [key,[position,actions,cdf]] = paths[i]
    assert.equal(street,0)
    assert.equal(actor,(position+2)%9)
    const r = await ask({...base,actions:queries[i].actions,seat:actor},
      {call,raise:!!raise_to,min:raise_to?.[0],max:raise_to?.[1]})
    assert.equal(r?.infoset,key)
    normalized(r)
    assert.deepEqual(r.actions,actions)
    const width = actions.length-1
    assert.equal(cdf.length,169*width)
    assert(cdf.every((x,j)=>Number.isInteger(x) && x>=0 && x<=65535 && (j%width===0 || x>=cdf[j-1])))
  }
  console.log(ante,mode,paths.length,'GTOpen paths and',paths.length*169,'distributions verified')
}

try {
  await checkCfr('cfr_narrow',false)
  await checkCfr('cfr_wide',true)
  if (process.argv.includes('--main-only')) await checkGtopen(3,'flop_only')
  else if (!process.argv.includes('--cfr-only')) {
    for (const ante of [3,6]) for (const mode of ['flop_only','every_hand']) await checkGtopen(ante,mode)
  }
} finally { ext.close() }
await assert.rejects(ext.decide('cfr_narrow',q,legal,.5))
