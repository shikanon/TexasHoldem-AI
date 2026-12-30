import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {fit,parseModel,predict} from '../tools/wpk9_imitation/frequencies.mjs'
import {authorizedPublic,publicReplay,train} from '../tools/wpk9_imitation/train.mjs'
import {loadClone} from '../tools/wpk9_imitation/index.mjs'
import {ordinal} from '../tools/wpk9_imitation/strength.mjs'

const rows=[]
for (let period=0;period<10;period++) for (let s=0;s<5;s++) {
  rows.push({period,player:'p'+s,position:'UTG',call:6,to_call:6,pot:36,street:0,
    live:9,can_raise:true,action:['f','c','r15','f','c'][s]})
  rows.push({period,player:'p'+s,position:'BTN',call:0,to_call:0,pot:54,street:1,
    live:3,can_raise:true,action:s%2?'x':'r36'})
}
const {model,report}=fit(rows)
assert.equal(report.split.training,64)
assert.equal(report.temporal.n,16)
assert.equal(report.unseen.n,4)
assert.equal(report.split.excluded,16)
assert.ok(report.unseen.conditional.brier>=0 && report.unseen.conditional.brier<2)
assert.ok(report.temporal.conditional.log_loss>0)
assert.equal(report.temporal.conditional.bins.reduce((a,b)=>a+b.n,0),16)
assert.doesNotMatch(JSON.stringify({model,report}),/\bp[0-4]\b|hole|board|net|profit/)
const altered=rows.map(r=>r.period>=8 || r.player==='p4'?{...r,action:r.call?'c':'x'}:r)
assert.deepEqual(fit(altered).model,model)
assert.deepEqual(fit([...rows].reverse()).model,model)
assert.throws(()=>fit(rows.filter(r=>r.period===0)),/players and periods/)
assert.throws(()=>fit(rows.map(r=>({...r,player:'some-name'}))),/anonymous/)
assert.throws(()=>fit(rows.map(r=>({...r,action:'f'}))),/action/)
assert.throws(()=>fit(rows.map(r=>({...r,can_raise:false}))),/action/)
assert.throws(()=>fit(rows.map(r=>({...r,show:['AdAs']}))),/columns/)
const table=parseModel(model)
const {probs}=predict(table,rows[0])
assert.ok(Math.abs(probs.reduce((a,b)=>a+b,0)-1)<1e-12)
assert.equal(predict(table,rows[1]).probs[0],0)
const bad=structuredClone(model)
bad.counts['3'][0]++
assert.throws(()=>parseModel(bad),/inconsistent/)
assert.throws(()=>parseModel({...model,untrusted:'x'}),/format/)

const replay=publicReplay({op:'settle',profile:'wpk9-each-1sb',sb:3,bb:6,button:8,mode:'flop_only',
  stack:Array(9).fill(600),actions:[[2,'r15'],[3,'c']],board:'AsAhKsJsTs',
  get show(){throw Error('private')},get net(){throw Error('private')},get players(){throw Error('identity')}})
assert.equal(replay.board,'2c3c4c5c6c')
assert.equal(replay.show[0],'2d2h')
assert.equal(replay.net,undefined)

const dir=mkdtempSync(join(tmpdir(),'wpk9-anonymous-'))
try {
  const input=join(dir,'events.jsonl'),file=join(dir,'clone.json')
  const config={source:'public',directory:dir,authorized:true,out:file}
  assert.throws(()=>authorizedPublic({...config,authorized:false}),/authorization/)
  writeFileSync(input,JSON.stringify({...rows[0],hole:'AsAh'}))
  assert.throws(()=>authorizedPublic(config),/columns/)
  writeFileSync(input,rows.map(x=>JSON.stringify(x)).join('\n')+'\n')
  const fitted=await train(config)
  assert.deepEqual(fitted.split,report.split)
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),model)
  await assert.rejects(train(config),/EEXIST/)
  symlinkSync(input,join(dir,'redirect.jsonl'))
  assert.throws(()=>authorizedPublic(config),/bounded local file/)
  const policy=loadClone(file)
  const q={seat:2,button:8,board:'',actions:[],hole:'AsAh',
    get seed(){throw Error('seed')},get cards(){throw Error('future')}}
  const view={legal:{call:6,raise:true,min:12,max:597},bet:6,pot:36,
    get seats(){throw Error('roster')},get history(){throw Error('private')}}
  assert.match(policy(q,view,.2).action,/^r/)
  assert.equal(policy({seat:2,button:8,board:'',actions:[],hole:'7s2h'},view,.2).action,'f')
  assert.deepEqual(policy(q,{pot:36,bet:6,legal:{call:6,raise:false}},.5),
    {action:'f',fallback:'unseen_legal_pattern'})
  assert.throws(()=>policy(q,view,1),/decision/)
  for (const hole of ['AsAh','Ks5d','2h3d','KdQd']) for (let i=0;i<100;i++) {
    const $q={seat:2,button:8,board:'',actions:[],hole}
    const $v={pot:36,bet:6,legal:{call:6,raise:true,min:10,max:10}}
    const move=policy($q,$v,i/100)
    assert.match(move.action,/^(r10|f|c)$/)
    assert.deepEqual(move,policy($q,$v,i/100))
  }
  if (process.argv[2]) {
    const trainer=resolve(process.argv[2])
    const {evaluate}=await import(pathToFileURL(join(trainer,'src/poker.ts')).href)
    // Verify independent scoring on random and edge-case made hands.
    const deck=Array.from('23456789TJQKA',(rank,i)=>Array.from('cdhs',suit=>
      ({rank:i+2,suit,card:rank+suit}))).flat()
    const cards=hand=>hand.match(/../g).map(code=>deck.find(c=>c.card===code))
    const checkRank=([a,b,...board])=>assert.equal(ordinal(a,b,board),evaluate([a,b,...board].map(c=>c.card)))
    for (const h of ['As2s3s4s5s','2d2h2sKdKhKsAc','2c2h2s3d3c3h3s','JsJhTsTh9s9h7c'])
      checkRank(cards(h))
    let state=8347
    for (let i=0;i<5000;i++) {
      const pool=[...deck], hand=[]
      for (let j=0;j<5+i%3;j++) {
        state=(Math.imul(1664525,state)+1013904223)>>>0
        hand.push(pool.splice(state%pool.length,1)[0])
      }
      checkRank(hand)
    }
    const {openMatches}=await import('../tools/wepoker9_match.mjs')
    const {Worker}=await import('../tools/wepoker9_worker.mjs')
    const worker=new Worker()
    const tested=process.argv[3]?loadClone(process.argv[3]):policy
    const counters={decisions:0,fallbacks:0,hands:0}
    const bench={
      async opponent(q,view,random) {
        const {action,fallback}=tested(q,view,random())
        counters.decisions++
        if (fallback) counters.fallbacks++
        return action[0]==='r'?{type:'raise',to:Number(action.slice(1))}:
          {type:action==='f'?'fold':'call'}
      },
      decide:({q,legal})=>worker.decide(q,legal),
      async settle({request}) {
        const r=await worker.request(request)
        assert.equal(r.net.reduce((n,v)=>n+v,0)+r.fee,0)
        counters.hands++
        return {...r,total_net:r.net}
      }
    }
    try {
      const {run}=await openMatches(trainer,{seed:173,hands:40,mode:'flop_only'},worker,
        {domain:'wpk9.imitation-test.v1',bench})
      const first=await run(0,'blueprint'),repeat=await run(0,'blueprint')
      assert.deepEqual(first.audit,repeat.audit)
      assert.equal(counters.hands,80)
      console.log('paired replay (40 repeated twice)',counters)
    } finally { worker.close() }
  }
} finally { rmSync(dir,{recursive:true,force:true}) }
console.log('ok: anonymous columns, group splits, held-out isolation, calibration and legal sampling')
