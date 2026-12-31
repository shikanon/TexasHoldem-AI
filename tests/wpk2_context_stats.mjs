import assert from 'node:assert/strict'
import {flopCount,ledgerFlop,summarizeBlocks} from '../tools/wpk9_context/stats.mjs'
import {blockMean,critical} from '../tools/wepoker9_rating.mjs'

const hero=2
const folds=[3,4,5,6,7,8].map(s=>[s,'f'])
const limp=[[2,'c'],...folds,[0,'c'],[1,'x']]
const heads=[[2,'c'],...folds,[0,'f'],[1,'x']]
const req=(actions,board='Ad8c9s')=>({profile:'wpk9-each-1sb',button:8,sb:3,bb:6,
  stack:Array(9).fill(600),actions,board})
const publicFlop=(pre,post=[])=>({saw_flop:true,actions:[pre,post].flatMap((list,street)=>
  list.map(([seat,action])=>({seat,action,street})))})

// At flop entry hero is still playing against two opponents, even though
// one folds before hero can act. Final live seats would misclassify this.
const after=[[0,'r10'],[1,'f'],[2,'f']]
assert.equal(flopCount(publicFlop(limp,after),hero),3)
assert.equal(ledgerFlop(req([...limp,...after]),hero),3)
assert.equal(ledgerFlop(req(heads),hero),2)
assert.equal(flopCount(publicFlop(heads),hero),2)
const out=[[2,'f'],...folds,[0,'c'],[1,'x']]
assert.equal(ledgerFlop(req(out),hero),0)
assert.equal(flopCount(publicFlop(out),hero),0)
assert.equal(flopCount({saw_flop:false,actions:[]},hero),0)
assert.equal(ledgerFlop(req([],''),hero),0)
const allin=[[2,'r597'],...folds,[0,'c'],[1,'c']]
const short=req(allin,'Ad8c9s7hTs')
short.stack[1]=21
assert.equal(ledgerFlop(short,hero),3)
assert.equal(flopCount(publicFlop(allin),hero),3)
const forced=req([...folds,[0,'c'],[1,'x']])
forced.stack[hero]=3
assert.equal(ledgerFlop(forced,hero),3)
const reopen=[[2,'c'],...folds,[0,'r25'],[1,'c'],[2,'f']]
assert.equal(ledgerFlop(req(reopen),hero),0)
assert.throws(()=>ledgerFlop(req(limp.slice(0,-1)),hero),/invalid preflop/)

// These micro ledger fixtures exercise only the statistics layer. Deck,
// legality and blind rotation audits run separately with verifyLedger().
const ids=['active','v1','v2','v3','full'],labels=['Abrupt','Stagger','Return','Stable']
const config={baseline:'active',lineups:labels,hands:500,blocks:3,switch_at:200,budget_ms:80,
  arms:Object.fromEntries(ids.map(id=>[id,{}])),room_ids:[0],rotations:1}
const plan={config},verified=3*500*5*4
function session(id,b,label){
  const boost=[1,2,-1][b],stable=label==='Stable'
  const live=[],history=[],times=[]
  const ledger=Array.from({length:500},(_,i)=>{
    const post=i>=200
    const chips=6*(1+(id==='v3'?(stable?-2:post?boost:0):0))
    const many=id==='v3'?i%4<2:i%2===0
    const request=req(many?limp:heads),fee=1
    const net=Array(9).fill(0)
    net[hero]=chips;net[3]=-chips-fee
    live.push(many?3:2)
    history.push([chips,fee]);times.push(1250)
    const turns=[{street:'pre',live:9}]
    if(many&&i!==0){
      turns.push({street:'flop',live:3})
      times.push(i===1?90000:3050)
    }
    return {request,fee,turns,net}
  })
  const decisions=times.length
  const observer={hands:500,decisions,trace:{changed:3},flopLive:live}
  return {rot:0,ledger,history,times,chips:history.reduce((s,[n])=>s+n,0),
    search:{decisions,fallbacks:0,timeouts:0,limited:0},stats:{adapters:{[hero]:observer}}}
}
const data=[0,1,2].map(index=>({index,panels:labels.map(label=>({label,results:
  Object.fromEntries(ids.map(id=>[id,[session(id,index,label)]]))}))}))
const run=()=>summarizeBlocks(data,plan,verified).scores
const s=run(),d=s.post.delta.v3
assert.equal(s.all.arms.active.hands,6000)
assert.equal(s.multi.arms.active.included,3000)
assert.equal(s.multi.arms.active.bb100,50)
assert.equal(s.multi.arms.active.perIncluded100,100)
assert.equal(s.post.arms.v3.hands,2700)
assert.equal(s.postMulti.arms.v3.included,1350)
assert.equal(s.stable.delta.v3.mean,-200)
assert.equal(s.stable.delta.v3.lower,null)
assert.equal(s.panels.Stable.post,undefined)
assert.deepEqual(d.diffs,[100,200,-100])
assert.deepEqual(s.post.v3MinusV2.diffs,d.diffs)
assert.equal(d.lower,blockMean(d.diffs,critical(2,.025)).lower)
assert.deepEqual(d.simultaneous95,blockMean(d.diffs,critical(2,.025/6)))
assert.equal(s.post.delta.full.simultaneous95,undefined)
assert.equal(s.panels.Return.post.delta.v3.simultaneous95,undefined)
assert.equal(s.all.delta.v1.simultaneous95,undefined)
assert.equal(s.multi.delta.v1.simultaneous95.lower,null)
assert.deepEqual(d.leaveOneOut,{min:0,max:150})
assert.equal(s.windows.early.arms.v3.hands,450)
assert.equal(s.windows.mid.arms.v3.hands,900)
assert.equal(s.windows.late.arms.v3.hands,1350)
const overlap=s.multi.delta.v3.overlap
for(const k of ['both','candidateOnly','baselineOnly'])assert.equal(overlap[k].count,1500)
assert.equal(overlap.baselineOnly.bb100,-25)
assert.equal(s.timing.v3.trace.changed,36)
assert.equal(s.timing.v3.account.multiwayHandsWithDecision,12*249)
assert.equal(s.multiTiming.v3.decisions,12*249)
assert.equal(s.timing.v3.overBudget,12)
assert.equal(s.timing.v3.p99Ms,3.05)
assert.equal(s.timing.v3.maxMs,90)
assert.equal(s.postTiming.v3.decisions,450*9)
assert.equal(s.all.arms.v3.worstSessionBB,-500)
assert.equal(s.all.arms.v3.es5LossBB,500)

const row=data[0].panels[0].results.v3[0]
row.stats.adapters[hero].flopLive[0]=2
assert.throws(run,/disagree on flop/)
row.stats.adapters[hero].flopLive[0]=3
row.ledger[0].net[5]++
assert.throws(run,/settlement mismatch/)
row.ledger[0].net[5]--
assert.throws(()=>summarizeBlocks(data,plan,verified-1),/incomplete trial/)
console.log('PASS context paired blocks, fixed multiway denominators, all-ins, windows, family intervals and diagnostics')
