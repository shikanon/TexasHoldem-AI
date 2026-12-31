// Check sources, split boundaries and summaries without the private ledgers.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const load=file=>readFileSync(new URL('../'+file,import.meta.url))
const read=path=>JSON.parse(load(path))
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-10)
const fit=read('tools/wpk9_bayes/adaptive_priors.json')
const source=read('reports/wpk9-bayes-priors.json')
const result=read('reports/wpk9-adaptive-eval.json')
assert.equal(fit.source,source.source.publicLinesSha256)
assert.equal(fit.playerSessions,source.source.sessions*8)
assert.equal(fit.hands,source.source.hands)
assert.equal(fit.metrics.vpip.mean,result.prior)
for(const [i,m] of fit.features.entries()){
  assert.equal(m.key,source.overall.legacy[i].key)
  assert.ok(Math.abs(m.mean-source.overall.legacy[i].mean)<.00000051)
}
for(const m of [...Object.values(fit.metrics),...fit.features]){
  assert.ok(m.strength>0&&m.strength<10000&&m.sessions<=640&&m.opportunities>=m.sessions)
}
for(const [file,hash] of Object.entries(result.code))
  assert.equal(createHash('sha256').update(load('tools/wpk9_bayes/'+file)).digest('hex'),hash,file)
assert.equal(result.primary,'synthetic.macro.brier.adaptiveMinusBook')
const {groups,macro}=result.synthetic
const {replicates,length}=result.settings
assert.equal(macro.blocks,replicates)
assert.equal(macro.events,4*length*replicates)
const scenarios=['stable','abrupt','gradual','rapid']
for(const scenario of [...scenarios,'neutral']){
  const g=groups[scenario]
  assert.equal(g.all.events,length*replicates)
  near(g.all.speed.fast+g.all.speed.stable+g.all.speed.slow,1)
  for(const key of ['brier','logLoss'])near(g.all[key].adaptive-g.all[key].book,g.all[key].adaptiveMinusBook.mean)
  if(g.response){
    assert.equal(g.first10.events,10*g.response.transitions)
    for(const arm of ['book','adaptive']){
      const delay=g.response.direction[arm]
      assert.ok(delay.by10<=delay.by20&&delay.by20<=1)
    }
  }
}
for(const key of ['brier','logLoss']){
  for(const arm of ['prior','book','adaptive'])
    near(macro[key][arm],scenarios.reduce((v,k)=>v+groups[k].all[key][arm],0)/scenarios.length)
  near(macro[key].adaptive-macro[key].book,macro[key].adaptiveMinusBook.mean)
}
const old=read('reports/wpk9-bayes-shift.json')
assert.equal(result.reused.records,old.records)
for(const [key,group] of Object.entries(result.reused.results))
  for(const [window,r] of Object.entries(group))
    near(r.brier.book,old.results[key][window].brier.person)
console.log('PASS calibration, prediction sources, matched macro scores and legacy shift control')
