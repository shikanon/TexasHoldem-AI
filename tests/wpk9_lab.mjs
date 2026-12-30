// End-to-end with a disposable league, a mock LLM endpoint, no network beyond loopback.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,existsSync,rmSync,mkdtempSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {execFileSync} from 'node:child_process'
import {check,read,sha,normalize,root,freeze,sum} from '../tools/wpk9/config.mjs'
import {cycle,latest,config} from '../tools/wpk9/cycle.mjs'
import {run,verifyLedger,blocks,lock} from '../tools/wpk9/run.mjs'
import {review,saveReport,dashboard} from '../tools/wpk9/report.mjs'
import {chart,tables,handClass} from '../tools/wpk9/opponents.mjs'
import {roster,adjust} from '../tools/wpk9/play.mjs'

const trainer=resolve(process.argv[2]??join(root,'../TexasHoldem-Trainer'))
const here=mkdtempSync(join(tmpdir(),'wpk9-'))
const cli=(...args)=>execFileSync(process.execPath,[join(root,'tools/wpk9.mjs'),...args],{
  cwd:root,env:{...process.env,TRAINER_DIR:trainer},encoding:'utf8',stdio:'pipe'})
function rejectEdit(file,alter,verify){
  const contents=readFileSync(file)
  try{
    const d=JSON.parse(contents)
    alter(d)
    writeFileSync(file,JSON.stringify(d))
    assert.throws(verify)
  }finally{writeFileSync(file,contents)}
}
try{
  const odds=[.1,.115,.13,.15,.18,.22,.425,.35,0]
  const charts=chart()
  for(const [idx,rows] of Object.values(charts).entries()){
    assert.equal(new Set(rows.map(r=>r.hand)).size,169)
    assert.equal(sum(rows.map(r=>r.combos)),1326)
    assert.ok(Math.abs(sum(rows.map(r=>r.combos*r.open))/1326-odds[idx])<1e-12)
    assert.ok(rows.every(r=>r.open+r.complete<=1))
  }
  assert.equal(handClass('2sAs'),'A2s')
  assert.equal(handClass('QcQh'),'QQ')
  assert.equal(handClass('9dAd'),'A9s')
  const base={actions:['f','c','r13','r28'],prob:[.5,.4,0,.1]}
  for(let i=0;i<100;i++)assert.notEqual(adjust(base,[1,1,-1],i/100),'r13')
  for(const a of [{jobs:0},{room_ids:[1,1]},{lineups:['G']},{custom:{T:tables.B}},
    {arms:{current:{kind:'prior',weights:'x'},a:{kind:'prior'}}},{depths:{A:[30]}},
    {strong:['R']},{lineups:['<tag>']},{max_fallback:-.1},{blocks:0},{phase:'test'},
    {llm:{endpoint:'https://host/x?key=test',model:'m',maxCalls:2,maxUsd:0}}])assert.throws(()=>normalize(a))
  const cfg=normalize({lineups:['B','D','E','Efull']})
  for(let i=0;i<8;i++){
    const styles=k=>[3,4,5,6,7,8,0,1].map(s=>roster(cfg,k,i).byId[s])
    assert.deepEqual(styles('D'),styles('B').reverse())
    assert.deepEqual(styles('E'),styles('Efull'))
    assert.equal(roster(cfg,'E',i).depths.filter(x=>x===18).length,2)
    assert.equal(roster(cfg,'E',i).depths[2],100)
  }
  const dir=join(here,'run')
  const input={history:'ledger',hands:5,blocks:2,rotations:2,lineups:['B','P','I','E','F','Fadapt','R','J'],
    arms:{current:{kind:'blueprint'},same:{kind:'blueprint'}},jobs:2,switch_at:2}
  let n=0
  await assert.rejects(()=>run(input,dir,trainer,()=>{n++;throw Error('simulated stop')}),/simulated stop/)
  const saved=readFileSync(join(dir,'block-0.json'))
  const unlock=lock(dir)
  await assert.rejects(()=>run(input,dir,trainer),/active WPK9/)
  unlock()
  const plan=await run(input,dir,trainer,()=>n++)
  assert.equal(n,2)
  assert.deepEqual(saved,readFileSync(join(dir,'block-0.json')))
  await assert.rejects(()=>run({...input,seed:55},dir,trainer),/frozen/)
  for(const b of blocks(dir,plan))for(const p of b.panels)
    assert.deepEqual(p.results.current.map(r=>r.actions),p.results.same.map(r=>r.actions))
  const result=saveReport(dir,'重复对照',plan)
  assert.ok(result.panels.every(p=>p.arms.same.delta95.mean===0&&p.arms.same.delta95.lower===null))
  assert.equal(await verifyLedger(dir,plan),320)
  assert.match(cli('verify',dir,'--inputs','--ledger'),/OK 320/)
  assert.equal(sha(result),sha(review(dir)))
  rejectEdit(join(dir,'block-0.json'),x=>x.data.panels[0].results.current[0].chips++,()=>review(dir))
  rejectEdit(join(dir,'results.json'),x=>x.replayed--,()=>review(dir))
  const path=join(here,'table.json')
  cli('chart',path)
  assert.deepEqual(read(path),charts)
  assert.throws(()=>freeze(path,{changed:true}))

  const server=createServer((req,res)=>{req.resume();res.writeHead(500);res.end()})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  try{
    const llmDir=join(here,'mock')
    const opts={hands:2,blocks:2,lineups:['G'],llm:{maxCalls:1,maxUsd:0,model:'local',
      endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions'}}
    await assert.rejects(()=>run(opts,llmDir,trainer,()=>{throw Error('stop')}),/stop/)
    await run(opts,llmDir,trainer)
    const mock=review(llmDir)
    assert.equal(read(join(llmDir,'usage.json')).calls,1)
    rejectEdit(join(llmDir,'usage.json'),x=>x.calls++,()=>review(llmDir))
    assert.equal(mock.panels[0].arms.current.profiles.usage.llm.decisions,
      mock.panels[0].arms.current.profiles.usage.llm.fallback)
  }finally{server.close()}
  const z=read(join(root,'versions/wpk9-v1/config/quick-league.json'))
  assert.throws(()=>config({...z,calibrated:['T']}))
  assert.throws(()=>config({...z,validation:['R','T']}))
  assert.throws(()=>config({...z,calibration_size:[4,100,9]}))
  const league=join(here,'league')
  const first=await cycle(z,league,trainer,1)
  const second=await cycle(z,league,trainer,2)
  assert.equal(second.parent,sha(first))
  assert.equal(second.training.cfg.parent,first.training.checkpoint)
  assert.equal(second.rooms[0].decision.result,'insufficient')
  assert.deepEqual(first.rooms[0].champion,second.rooms[0].champion)
  assert.equal(latest(league).history.length,2)
  assert.deepEqual(second,await cycle(z,league,trainer,2,()=>assert.fail('replayed')))
  await assert.rejects(()=>cycle({...z,deals:z.deals+1},league,trainer,2),/frozen/)
  for(const [file,alter] of [
    ['training/training.json',x=>x.cfg.deals++],
    ['room-0/holdout/results.json',x=>x.multiple++],
    ['room-0/validation/ranking.json',x=>x.reverse()],
    ['room-0/selection.json',x=>x.focus.reverse()],
    ['room-0/decision.json',x=>x.decision.result='pass'],
    ['complete.json',x=>x.parent=null]
  ])rejectEdit(join(league,'generation-0002',file),alter,()=>latest(league))
  assert.match(cli('status',league),/insufficient/)
  const season=join(here,'season.html')
  cli('season',league,season)
  assert.match(readFileSync(season,'utf8'),/第 2 代/)
  const out=join(here,'export.json')
  cli('export',league,out,'1')
  assert.equal(read(out).head,sha(first))
  const page=join(here,'report.html')
  dashboard([{title:'</script><script>alert(1)',dir}],page,league)
  const html=readFileSync(page,'utf8')
  assert.ok(!html.includes('</script><script>alert(1)')&&!html.includes('/*DATA*/null'))
  check(existsSync(join(dir,'results.csv')),'missing CSV')
  console.log('WPK9 integration OK · paired deals, opponents, resumption, LLM limits, promotion, evidence and export')
}finally{rmSync(here,{recursive:true,force:true})}
