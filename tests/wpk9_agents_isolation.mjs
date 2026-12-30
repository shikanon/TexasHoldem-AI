// One deliberately fixed counterfactual, never a holdout strength test.
// Each forced first action gets the same N decks and actor-addressed draws.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {openTrainerHand} from '../tools/wepoker9_trainer.mjs'
import {createAgent} from '../tools/wpk9_agents/index.mjs'
import {rule} from '../tools/wpk9/opponents.mjs'

if (!process.argv[2]) throw Error('expected TRAINER_DIR [decks]')
const n=Number(process.argv[3]??300)
assert.ok(Number.isSafeInteger(n) && n>0 && n<=10000)
const trainer=pathToFileURL(resolve(process.argv[2])+'/')
const {begin}=await import(new URL('server/friends/hand.ts',trainer))
const {defaults}=await import(new URL('src/friends/model.ts',trainer))
const {act,legal}=await import(new URL('src/play/engine.ts',trainer))
const {decisionView}=await import(new URL('src/play/decision.ts',trainer))
const {deck,evaluate}=await import(new URL('src/poker.ts',trainer))
const worker=new Worker()
const cfg={...defaults,mode:'holdem',capacity:9,blind:6,ante:3,depth:100,straddle:false,twice:false}
const fees={mode:'flop_only',rounding:'floor',allocation:'proportional'}
const room={profile:'wpk9-each-1sb',sb:3,bb:6,button:8,stack:Array(9).fill(600),...fees}
const prefix=[[2,'c'],[3,'c'],[4,'f'],[5,'f'],[6,'f'],[7,'f']]
const members=Array.from({length:9},(_,id)=>({id,seat:id}))
const lineup=members.map(({id})=>({id,stack:600}))
const hero=8, hole=['Qh','Js']
const limits={iterations:1,budget_ms:120,continuation:'blueprint'}
const spot={...room,...limits,op:'decide',board:'',seat:hero,hole:hole.join(''),seed:1,actions:prefix}
const word=(...keys)=>createHash('sha256').update(JSON.stringify(['wpk9.isolation.v1',...keys])).digest().readUInt32LE()
function cards(index) {
  const pool=deck().filter(c=>!hole.includes(c))
  return Array.from({length:21},(_,j)=>{
    let draw=0,r
    do { r=word('deck',index,j,draw++) } while (r>=2**32-(2**32%pool.length))
    return pool.splice(r%pool.length,1)[0]
  })
}

// Make completed public histories with the same two occasionally limping
// seats. Only the frequency of the two blinds re-raising differs.
async function train(blinds,base) {
  const agent=createAgent({kind:'adaptive',seat:hero})
  try {
    for (let sequence=1;sequence<=100;sequence++) {
      const limp=sequence%20===0
      const pressure=sequence%10<(blinds==='nit'?1:6)
      const actions=[...(limp?prefix:prefix.map(([s])=>[s,'f'])),[8,'r15'],
        ...(pressure?[[0,'r45'],[1,'r90']]:[[0,'f'],[1,'f']]),
        ...(limp?[[2,'f'],[3,'f']]:[]),...(pressure?[[8,'f'],[0,'f']]:[])]
      const r=await worker.request({...room,op:'settle',actions,board:'',show:Array(9).fill(null)})
      agent.observe({sequence,button:8,bb:6,actions:r.actions,live:r.live,saw_flop:r.saw_flop})
    }
    const [min,max]=base.raise_to
    return await agent.decide({q:spot,base,sequence:101,seat:hero,u:.5,legal:{call:6,raise:true,min,max}})
  } finally { agent.close() }
}

async function branch(blinds,action,index) {
  let {game}=begin(cfg,lineup,101,6)
  const deal=cards(index)
  game.seats.forEach((s,i)=>{s.hole=i===hero?[...hole]:deal.slice(2*i,2*i+2)})
  game.board=deal.slice(16)
  const hand=openTrainerHand({game,cfg,members,fees,legal,act:(current,move)=>(game=act(current,move))})
  for (const [s,a] of [...prefix,[hero,action]]) {
    assert.equal(game.actor,s)
    hand.play(a)
  }
  const turns=members.map(()=>[0,0,0,0])
  while (!hand.closed) {
    const s=game.actor, street=game.street
    const raw=word('turn',index,s,street,turns[s][street]++)
    const q=hand.decide({...limits,seed:raw&0x7fffffff})
    if (s===hero) {
      const reply=await worker.decide(q,hand.legal())
      assert.equal(reply.fallback,undefined)
      hand.apply(q,reply)
    } else {
      const move=rule(s<=1?blinds:'station',q,decisionView(game),raw/2**32,evaluate)
      hand.play(move)
    }
  }
  const request=hand.settle()
  const receipt=await worker.request(request)
  hand.balances(receipt)
  const pre=receipt.actions.filter(e=>!e.street)
  const squeezed=action.startsWith('r') && pre.some(e=>e.seat<=1 && e.action.startsWith('r'))
  const folds=pre.filter(e=>e.action==='f')
  const multi=receipt.saw_flop && 9-folds.length>=3 && !folds.some(e=>e.seat===hero)
  return {squeezed,multi,net:receipt.net[hero]}
}

function summarize(rows,prob) {
  const parts=rows.map(({action,squeezed,multi,net},i)=>({action,prob:prob[i],
    squeezed_p:squeezed*prob[i]/n,multi_p:multi*prob[i]/n,net_bb:net*prob[i]/(6*n)}))
  const sum=k=>parts.reduce((s,b)=>s+b[k],0)
  const isolate=parts.filter(b=>b.action.startsWith('r')).reduce((s,b)=>s+b.prob,0)
  return {isolate,squeezed_given_isolate:isolate?sum('squeezed_p')/isolate:null,
    hero_multiway_flop:sum('multi_p'),net_bb:sum('net_bb'),parts}
}
try {
  const base=await worker.request(spot)
  const out={decks:n,seat:'BTN',hole:spot.hole,ante:3,bb:6,mode:room.mode}
  for (const blinds of ['nit','maniac']) {
    const tuned=await train(blinds,base)
    assert.equal(tuned.signal,blinds==='nit'?'isolate':'avoid_squeeze')
    const rows=[],differences=new Float64Array(n)
    for (const [j,action] of base.actions.entries()) {
      let squeezed=0,multi=0,net=0
      for (let i=0;i<n;i++) {
        const r=await branch(blinds,action,i)
        squeezed+=Number(r.squeezed)
        multi+=Number(r.multi)
        net+=r.net
        differences[i]+=(tuned.prob[j]-base.prob[j])*r.net/6
      }
      rows.push({action,squeezed,multi,net})
    }
    const delta=differences.reduce((a,b)=>a+b,0)/n
    const se=n===1?null:Math.sqrt(differences.reduce((s,x)=>s+(x-delta)**2,0)/n/(n-1))
    out[blinds]={signal:tuned.signal,weight:tuned.weight,paired_delta_bb:delta,paired_se_bb:se,
      base:summarize(rows,base.prob),adaptive:summarize(rows,tuned.prob)}
    assert.ok(Math.abs(out[blinds].adaptive.net_bb-out[blinds].base.net_bb-delta)<1e-10)
  }
  console.log(JSON.stringify(out,null,2))
} finally { worker.close() }
