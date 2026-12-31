// Synthetic fixtures only. No evaluation decks or player records.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {loadRoom,rules} from '../tools/wpk9_v2/engine.mjs'
import {root} from '../tools/wpk9/config.mjs'

const binary=join(root,'build/wpk2_focus')
const env={WPK9_PREFLOP_FILE:loadRoom(0).file,
  WPK9_HISTORY_FILE:join(root,'versions/wpk9-v2/history/history.wph')}
const w=new Worker({binary,env,timeoutMs:2650})
const request={op:'focus',...rules[0],seat:2,hole:'AsAd',button:8,stack:Array(9).fill(600),
  actions:[],board:'',seed:995,iterations:5408,budget_ms:2400,modeAction:'c',
  trust:Array(9).fill(0),change:Array(9).fill(0),counts:Array.from({length:9},()=>Array(24).fill(0))}
const run=overrides=>w.request({...request,...overrides})
const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-9,x+' != '+y)
try{
  const cold=performance.now(),first=await run(),startup=performance.now()-cold
  assert.deepEqual(first.actions,['c','r12','r18','r37','r63','f'])
  assert.ok(!first.limited&&first.samples===384&&first.scores.every(Number.isFinite))
  assert.ok(first.errors.every(v=>v>=0&&Number.isFinite(v)))
  assert.equal(first.scores.at(-1),0)
  assert.equal(first.errors[0],0)
  assert.deepEqual(await run({seed:2137483647}),first)
  const flipped=await run({modeAction:'f'})
  assert.deepEqual(flipped.scores,first.scores)
  assert.equal(flipped.errors.at(-1),0)
  close(flipped.errors[0],first.errors.at(-1))
  assert.ok(first.errors.at(-1)>0)
  assert.deepEqual(await run({iterations:15}),{limited:true})
  assert.deepEqual(await run({budget_ms:1}),{limited:true})
  const limited=await run({iterations:16})
  assert.equal(limited.samples,16)
  const limp=await run({seat:1,actions:[2,3,4,5,6,7,8,0].map(i=>[i,'c']),modeAction:'x'})
  assert.equal(limp.actions[0],'x')
  assert.ok(!limp.actions.includes('f')&&!limp.limited)

  // Two all-ins to 21 and 90, six folded opponents. BB calls 84 more.
  // Main pot 93, side pot 138. Fee of 6 split 2/4 leaves 91 and 134.
  // BB has priority for odd chips. Compare successive nested sample sums
  // to every legal single-deal incremental net, including shared pots.
  const side={seat:1,actions:[[2,'r21'],[3,'r90'],...[4,5,6,7,8,0].map(i=>[i,'f'])],
    stack:[600,140,24,93,600,600,600,600,600]}
  const seen=new Set()
  let previous
  for(let n=16;n<=64;n++){
    const r=await run({...side,iterations:n})
    assert.equal(r.samples,n)
    assert.deepEqual(r.actions,['c','f'])
    const total=r.scores[0]*n*231
    close(total,Math.round(total))
    if(previous!==undefined){
      const increment=Math.round(total-previous)
      assert.ok([-84,-17,14,29,50,96,141].includes(increment),'unexpected settlement '+increment)
      seen.add(increment)
    }
    previous=total
  }
  assert.ok(seen.has(141)&&seen.has(-84)&&seen.has(50))
  // Card ranks are hidden. Public counts can affect the model only while
  // trusted. Full change evidence must erase all old conditioning.
  const noisy=structuredClone(request)
  noisy.counts[3].splice(0,4,20,18,20,16)
  noisy.trust[3]=.9
  assert.notDeepEqual((await run(noisy)).scores,first.scores)
  noisy.change[3]=1
  assert.deepEqual(await run(noisy),first)
  const times=[]
  for(let i=0;i<10;i++){
    const start=performance.now()
    assert.deepEqual(await run({seed:i}),first)
    times.push(performance.now()-start)
  }
  times.sort((a,b)=>a-b)
  console.log('Focus 384 worlds, ms including IPC, first/median/max warm',
    [startup,(times[4]+times[5])/2,times.at(-1)].map(v=>v.toFixed(2)).join('/'))
}finally{w.close()}

// Send malformed requests in a single batch to check native validation
// independently of the host's private-field projection.
const bad=[
  {op:'guard'},{board:'As2h3d'},{seat:1},{actions:[[2,'x']]},{hole:'AsAs'},
  {modeAction:'r13'},{mode:'every_hand'},{allocation:'main_first'},
  {future:[]},{show:['AsAc']},{counts:[]},{change:Array(9).fill(2)},
  {counts:request.counts.map((a,k)=>k===2?Array(24).fill(1):a)},
  {trust:Array(9).fill(.1)},{stack:Array(9).fill(4)}
].map((v,k)=>JSON.stringify({...request,...v,request_id:k+1}))
const out=spawnSync(binary,[],{env,input:bad.join('\n')+'\n',encoding:'utf8',timeout:5000})
assert.equal(out.status,0)
const rows=out.stdout.trim().split('\n')
assert.equal(rows.length,bad.length)
for(const line of rows)assert.deepEqual(JSON.parse(line),{error:'invalid field decision'})
console.log('PASS V6 legal preflop menus, common draws, paired errors, change discount, side pots and deadlines')
