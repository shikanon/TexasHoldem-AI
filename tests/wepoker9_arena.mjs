// Small, serial end-to-end trials. Only temporary files can be changed.
// At most two hands per trial panel, plus a one-deal season smoke test.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { season, assess } from '../tools/wepoker9_season.mjs'
import { scorecard } from '../tools/wepoker9_scorecard.mjs'
import { arena, config, summarize } from '../tools/wepoker9_arena.mjs'

const trainer=process.argv[2]
if (!trainer) throw Error('expected TRAINER_DIR')
const temporary=mkdtempSync(join(tmpdir(),'wpk9-arena-'))
const folder=name=>join(temporary,name)
const raw=path=>readFileSync(path,'utf8')
const load=path=>JSON.parse(raw(path))
const store=(path,data)=>writeFileSync(path,JSON.stringify(data)+'\n')
const checksum=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const serial=data=>JSON.parse(JSON.stringify(data))
const base={track:'population',seed:213,hands:1,room_ids:[0],lineups:['mix'],rest_ms:0,
  iterations:8,budget_ms:1200}
const ids=['blueprint','prior','adaptive']
const history=fileURLToPath(new URL('../build/wpk9-history/manifest.json',import.meta.url))

function validate(dir, report, policies) {
  const {blocks,hands,rotations}=report.config
  const plan=load(join(dir,'plan.json'))
  assert.deepEqual(load(join(dir,'standings.json')),serial(report))
  assert.equal(report.promoted,null)
  assert.equal(report.panels.length,1)
  const [{ladder,stats}]=report.panels
  const score=scorecard(dir)
  for (const {id,bb100} of report.ranking) {
    const s=score.marginals.all.scores[id]
    assert.ok(Math.abs(s.absolute.mean-bb100)<1e-8)
    // Marginals and individual panels use different comparison families.
    assert.equal(s.paired.mean,ladder.ratings[id].paired.mean)
    assert.equal(s.paired.se,ladder.ratings[id].paired.se)
    if (s.paired.se>0) assert.equal(s.paired.lower,
      s.paired.mean-score.marginals.all.critical_t*s.paired.se)
    else assert.equal(s.paired.lower,null)
    assert.equal(s.table_fees,stats[id].fee)
  }
  assert.equal(ladder.blocks,blocks)
  assert.equal(ladder.hands_per_policy,hands*rotations*blocks)
  assert.deepEqual(new Set(ladder.ranking),new Set(policies))
  assert.deepEqual(new Set(report.ranking.map(x=>x.id)),new Set(policies))
  const all=Array.from({length:blocks},(_,i)=>{
    const {data,digest}=load(join(dir,'block-'+i+'.json'))
    assert.equal(data.block,i)
    assert.equal(data.run,checksum(plan))
    assert.equal(checksum(data),digest)
    assert.equal(report.block_digests[i],digest)
    assert.match(data.cards,/^[a-f0-9]{64}$/)
    assert.equal(data.panels.length,1)
    for (const v of policies) {
      const runs=data.panels[0].results[v]
      assert.equal(runs.length,rotations)
      for (const [slot,run] of runs.entries()) {
        assert.equal(run.rotation,(i+slot)%9)
        assert.equal(run.cards,data.cards)
        assert.match(run.actions,/^[a-f0-9]{64}$/)
        assert.ok(Number.isSafeInteger(run.chips))
        assert.equal(run.search.timeouts,0)
      }
    }
    return data
  })
  assert.equal(new Set(all.map(b=>b.cards)).size,blocks)
  for (const id of policies) {
    const runs=all.flatMap(b=>b.panels[0].results[id])
    const net=runs.reduce((s,v)=>s+v.chips,0)
    assert.equal(ladder.ratings[id].net_chips,net)
    assert.equal(report.ranking.find(r=>r.id===id).net_chips,net)
    assert.equal(stats[id].fee,runs.reduce((s,v)=>s+v.fee,0))
    assert.equal(ladder.ratings[id].es5,null)
    if (blocks===1) assert.equal(ladder.ratings[id].absolute.se,null)
  }
  return {plan,all}
}

try {
  for (const bad of [{blocks:0},{rotations:10},{room_ids:[6]},{room_ids:[1,1]},
                     {lineups:['mix','mix']},{lineups:['unknown']},{track:'unknown'},{phase:'unknown'},
                     {track:['history']},{lineups:Array(1)},{room_ids:Array(1)}])
    assert.throws(()=>config({...base,...bad}))

  // Two correlated rotations use exactly the same deck. With no completed
  // history the adaptive arm must behave like its unmodified blueprint.
  const rotated=folder('rotated')
  const options={...base,rotations:2}
  const report=await arena(trainer,rotated,options)
  const {plan,all}=validate(rotated,report,ids)
  const first=all[0].panels[0].results
  assert.deepEqual(first.blueprint.map(v=>v.actions),first.adaptive.map(v=>v.actions))
  assert.equal(report.panels[0].stats.adaptive.changed_actions,0)
  assert.equal(report.panels[0].stats.adaptive.max_weight,0)
  const missing=structuredClone(all)
  missing[0].panels.length=0
  assert.throws(()=>summarize(plan,missing))
  const extraPanel=structuredClone(all)
  extraPanel[0].panels.push(extraPanel[0].panels[0])
  assert.throws(()=>summarize(plan,extraPanel),/duplicate panel/)
  const repeated=structuredClone(all)
  repeated[0].panels[0].results.adaptive[1].rotation=0
  assert.throws(()=>summarize(plan,repeated),/unpaired rotations/)
  const wrongDeck=structuredClone(all)
  wrongDeck[0].panels[0].results.prior[1].cards='0'.repeat(64)
  assert.throws(()=>summarize(plan,wrongDeck))
  const missingSeat=structuredClone(all)
  missingSeat[0].panels[0].results.blueprint.pop()
  assert.throws(()=>summarize(plan,missingSeat))

  // A completed run is read-only. A changed plan, phase or damaged checkpoint
  // cannot be silently merged with the original held-out population panel.
  assert.deepEqual(serial(await arena(trainer,rotated,options)),serial(report))
  for (const change of [{phase:'holdout'},{seed:214},{room_ids:[1]},{hands:2},{lineups:['reg']}])
    await assert.rejects(arena(trainer,rotated,{...options,...change}))
  const checkpoint=join(rotated,'block-0.json')
  const original=load(checkpoint)
  rmSync(checkpoint)
  await assert.rejects(arena(trainer,rotated,options),/missing completed checkpoint/)
  assert.equal(existsSync(checkpoint),false)
  store(checkpoint,original)
  const planFile=join(rotated,'plan.json')
  rmSync(planFile)
  await assert.rejects(arena(trainer,rotated,options),/missing plan/)
  assert.equal(existsSync(planFile),false)
  store(planFile,plan)
  const damaged=structuredClone(original)
  damaged.data.panels[0].results.prior[0].chips++
  store(checkpoint,damaged)
  await assert.rejects(arena(trainer,rotated,options),/checkpoint/)
  assert.deepEqual(load(checkpoint),damaged)
  store(checkpoint,original)
  const target=join(rotated,'standings.json')
  const changed=load(target)
  changed.ranking[0].net_chips++
  store(target,changed)
  await assert.rejects(arena(trainer,rotated,options))
  assert.deepEqual(load(target),changed)

  // A run interrupted after its first complete block must reuse that byte
  // stream, regenerate the missing block and arrive at the same ledger.
  const resumed=folder('resumed')
  const two={...base,blocks:2,room_ids:[5],lineups:['fit_or_fold']}
  const previous=await arena(trainer,resumed,two)
  const {plan:twoPlan,all:before}=validate(resumed,previous,ids)
  assert.throws(()=>summarize(twoPlan,before.slice(0,1)))
  const duplicate=structuredClone(before)
  duplicate[1].cards=duplicate[0].cards
  for (const arm of Object.values(duplicate[1].panels[0].results)) arm[0].cards=duplicate[1].cards
  assert.throws(()=>summarize(twoPlan,duplicate))
  const firstBytes=raw(join(resumed,'block-0.json'))
  rmSync(join(resumed,'standings.json'))
  rmSync(join(resumed,'block-1.json'))
  const current=await arena(trainer,resumed,two)
  const {all:after}=validate(resumed,current,ids)
  assert.equal(raw(join(resumed,'block-0.json')),firstBytes)
  assert.deepEqual(previous.ranking,current.ranking)
  for (const v of ids)
    assert.equal(before[1].panels[0].results[v][0].actions,after[1].panels[0].results[v][0].actions)

  // Historical engines are optional. A missing registry is always an error.
  const legacy={...base,track:'history',iterations:2,lineups:['reg']}
  await assert.rejects(arena(trainer,folder('missing'),legacy,folder('absent.json')))
  if (existsSync(history)) {
    const dir=folder('history')
    const result=await arena(trainer,dir,legacy,history)
    validate(dir,result,['v0.3.0','v0.2.0','research'])
    assert.equal(result.panels[0].ladder.baseline,'v0.3.0')
    const registry=load(history)
    for (const id of ['v0.2.0','v0.3.0'])
      assert.equal(result.versions.history[id].sha256,registry.engines[id].sha256)
    registry.engines['v0.2.0'].commit='0'.repeat(40)
    const forged=folder('bad-manifest.json')
    store(forged,registry)
    await assert.rejects(arena(trainer,folder('bad-version'),legacy,forged))
    console.log('WPK9 Arena history OK — pinned v0.2/v0.3 vs research')
  } else console.log('WPK9 Arena history skipped — local manifest absent')
  const seasonDir=folder('season')
  const cfg={train_blocks:1,holdout_blocks:1,hands:1,rest_ms:0,seed:229}
  const trial=await season(trainer,seasonDir,cfg)
  assert.equal(trial.promoted,null)
  assert.deepEqual(trial,await season(trainer,seasonDir,cfg))
  assert.equal(assess(scorecard(join(seasonDir,'holdout')),'adaptive').checks.tail,null)
  await assert.rejects(season(trainer,seasonDir,{...cfg,seed:230}),/mismatch/)
  rmSync(join(seasonDir,'selection.json'))
  await assert.rejects(season(trainer,seasonDir,cfg),/unfrozen/)
  console.log('WPK9 Arena OK — paired decks, rotations, checkpoint integrity, resume and plan isolation')
} finally {
  rmSync(temporary,{recursive:true,force:true})
}
