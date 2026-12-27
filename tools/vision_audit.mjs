// Read-only cross-check of completed local Trainer suites. No room sessions,
// cards or account identifiers are exported. Arguments are the three run dirs.
import {readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {plan,qualified,assess} from '../vision/eval/suite.mjs'
import {distribution} from '../vision/run.mjs'
import {fileHash} from '../vision/server.mjs'

const dirs=process.argv.slice(2)
assert.equal(dirs.length,3,'expected pilot, validation and holdout directories')
const read=p=>JSON.parse(readFileSync(p,'utf8'))
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const digest=s=>createHash('sha256').update(s).digest('hex')
const fields=['hand','street','actor','button','hole','board','pot','stacks','bets','folded','call','canRaise','ante','bb','actions']
const report={format:'trainer-vision-audit-v1',stages:{}}
const seeds=new Set(),ids=new Set()
for(const [k,split] of ['pilot','validation','holdout'].entries()){
  const dir=dirs[k]
  const {blocks,frozen}=read(join(dir,'manifest.json'))
  assert.deepEqual(blocks,plan(split))
  report.frozen??=frozen
  assert.deepEqual(frozen,report.frozen)
  assert.equal(readdirSync(join(dir,'sessions')).length,blocks.length)
  const sessions=[],ack=[],rows=[]
  for(const [i,block] of blocks.entries()){
    const path=join(dir,String(i).padStart(3,'0')+'.json')
    const b=read(path)
    assert(!ids.has(b.id)&&!seeds.has(b.seed))
    ids.add(b.id);seeds.add(b.seed)
    assert.match(b.id,/^[0-9a-f-]{36}$/)
    const root=join(dir,'sessions',b.id)
    assert.deepEqual(b,read(join(root,'report.json')))
    const {comparison,direct,...beforePair}=b
    const visual=read(join(root,'vision.json'))
    assert.deepEqual(visual,{...beforePair,comparison:visual.comparison})
    assert(qualified(b))
    const s=b.summary,p=read(join(root,'progress.json'))
    assert(p.state==='complete'&&p.id===b.id&&!p.windowUnknown)
    assert(!b.oracleStopped&&!b.unknown&&!b.error&&!b.referenceError)
    assert.equal(b.trainer,frozen.trainer)
    assert.equal(b.engine_sha256,frozen.engine)
    assert.equal(b.comparison.engineSha256,frozen.engine)
    assert.equal(b.comparison.comparedDecisions,b.attempts)
    assert.equal(b.comparison.matchedActions,s.frames)
    assert.equal(b.receipts,block.hands)
    assert.equal(p.hands,b.receipts)
    assert.equal(p.attempts,b.attempts)
    assert.equal(p.confirmed,b.confirmed)
    assert.deepEqual(b.journal,{confirmed:s.verified})
    for(const key of ['preVisible','ack','turnToAck','engine'])assert.equal(b.timing[key].n,s.verified)
    assert.equal(b.submissionMs.length,s.opportunities)
    assert.equal(sum(b.perStreet),s.opportunities)
    assert.equal(s.opportunities,s.observedOpportunities)
    assert.equal(s.opportunities,s.verified)
    assert.equal(s.accuracy,1)
    assert.equal(s.handAccuracy,1)
    assert.deepEqual(s.fieldAccuracy,Object.fromEntries(fields.map(key=>[key,1])))
    for(const [step,action] of Object.entries({check:'x',fold:'f',call:'c',openRaise:'r',focusAmount:'r',fill:'r',confirmRaise:'r'}))
      assert.equal(b.steps[step]??0,s.byAction[action]??0)
    assert.equal(comparison.hands,b.receipts)
    assert.equal(direct.hands,b.receipts)
    assert.equal(b.direct.heroNet,s.heroNet)
    assert.equal(b.direct.fee,s.fee)
    assert.equal(b.direct.verified,s.verified)
    for(const key of ['wrongTurn','invalidReceipts','duplicates','timeouts','wrongAmount','wrongAction',
      'mismatches','unverifiedFrames','missingIntents','handsWithErrors'])assert.equal(s[key],0)
    const db=new DatabaseSync(join(root,'journal.sqlite'),{readOnly:true})
    try{
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
      const run=digest(b.id),room=digest('trainer-'+b.id)
      const log=db.prepare('SELECT run_hash,room_hash,hand,seat,turn,action,amount,status,evidence,ms FROM intents').all()
      assert.equal(log.length,s.verified)
      const seen=new Set(),counts={}
      for(const event of log){
        assert.equal(event.run_hash,run)
        assert.equal(event.room_hash,room)
        const {hand,turn,seat,action,amount,status,evidence,ms}=event
        assert(seat===b.hero&&hand>0&&hand<=b.receipts&&turn>=0)
        const key=[hand,turn].join('-')
        assert(!seen.has(key));seen.add(key)
        assert(status==='confirmed'&&evidence==='visible_action'&&Number.isInteger(ms)&&ms>=0)
        assert(action[0]==='r'?amount===Number(action.slice(1)):action==='c'?amount>0:
          (action==='f'||action==='x')&&amount===0)
        counts[action[0]]=(counts[action[0]]??0)+1
        ack.push(ms)
      }
      assert.deepEqual(counts,s.byAction)
      const notes=db.prepare("SELECT run_hash,room_hash,hand,detail FROM notes WHERE kind='decision'").all()
      const sources={}
      for(const note of notes){
        const {turn,source}=JSON.parse(note.detail)
        assert.equal(note.run_hash,run)
        assert.equal(note.room_hash,room)
        assert(seen.delete([note.hand,turn].join('-')))
        sources[source]=(sources[source]??0)+1
      }
      assert.equal(seen.size,0)
      assert.deepEqual(sources,s.bySource)
    }finally{db.close()}
    sessions.push({seed:b.seed,ante:b.ante,mode:b.mode,hero:b.hero,hands:s.hands,frames:b.frames,
      decisions:s.verified,precomputed:s.bySource.ponder??0,latency:s.latencyMs,net:s.heroNet,fee:s.fee,
      stableMiB:b.memory.stableAdditional,peakMiB:b.memory.peakAdditional,reportSha256:fileHash(path),
      journalSha256:fileHash(join(root,'journal.sqlite'))})
    rows.push(b)
  }
  const audit=assess(blocks,rows)
  assert.deepEqual(JSON.parse(JSON.stringify(audit)),read(join(dir,'summary.json')))
  assert(audit.passed)
  const total=f=>sum(rows.map(f))
  const by=field=>Object.fromEntries(Object.keys(rows[0][field]).map(name=>[name,total(b=>b[field][name])]))
  const summary=xs=>({hands:sum(xs.map(b=>b.summary.hands)),decisions:sum(xs.map(b=>b.confirmed)),
    submissionMs:distribution(xs.flatMap(b=>b.submissionMs)),
    maxStableMiB:Math.max(...xs.map(b=>b.memory.stableAdditional)),maxPeakMiB:Math.max(...xs.map(b=>b.memory.peakAdditional)),
    precomputed:sum(xs.map(b=>b.summary.bySource.ponder??0)),netDelta:sum(xs.map(b=>b.comparison.heroNetDelta)),
    rakeDelta:sum(xs.map(b=>b.comparison.feeDelta))})
  const panels=audit.panels.filter(p=>p.blocks>0).map(({mode,ante})=>{
    const xs=rows.filter(b=>b.mode===mode&&b.ante===ante)
    if(split==='holdout')for(let i=0;i<9;i++)assert.equal(xs.filter(b=>b.hero===i).length,2)
    return {mode,ante,...summary(xs)}
  })
  const maximum=f=>Math.max(...rows.map(f))
  report.stages[split]={passed:audit.passed,independent:audit.independent,...summary(rows),
    fieldAccuracy:rows[0].summary.fieldAccuracy,
    maxTreePeakMiB:maximum(b=>b.memory.peak),maxDriftMiB:maximum(b=>b.memory.drift),
    maxSessionTimingMs:Object.fromEntries(['preVisible','ack','turnToAck'].map(key=>[key,
      {p95:maximum(b=>b.timing[key].p95),max:maximum(b=>b.timing[key].max)}])),
    actualScreenshots:total(b=>b.frames),checkedStates:total(b=>b.summary.frames),
    perStreet:[0,1,2,3].map(i=>total(b=>b.perStreet[i])),actions:Object.fromEntries(
      ['f','c','x','r'].map(k=>[k,total(b=>b.summary.byAction[k]??0)])),
    special:by('observedTypes'),decisionToVisibleVerificationMs:distribution(ack),
    timeouts:audit.overall.timeouts,coverage:audit.overall.coverage,
    accuracy:audit.overall.accuracy,divergent:audit.overall.divergent,panels,sessions}
}
console.log(JSON.stringify(report,null,2))
