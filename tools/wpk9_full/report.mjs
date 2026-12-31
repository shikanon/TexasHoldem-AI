// Publish anonymous aggregates. The examination ledgers, SQLite database,
// fitted candidate and per-player histories stay in the local workspace.
import {join} from 'node:path'
import {blocks} from '../wpk9/run.mjs'
import {root,read,freeze,check,name,hashFile,sha,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const ids=['active','trained','full'],panels=['Transfer','Novel']
const by=(keys,f)=>Object.fromEntries(keys.map(key=>[key,f(key)]))
const source=f=>hashFile(join(import.meta.dirname,f+'.mjs'))
const file=k=>join(root,'reports','wpk9-full-'+k+'.json')
const near=(a,b)=>a===b||Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-8
function summarize(logs){
  const count=k=>sum(logs.map(x=>x[k]))
  const quality=k=>sum(logs.map(x=>x.quality[k]))
  const n=quality('samples')
  return {tables:logs.length,tablesUsed:logs.filter(x=>x.accepted>0).length,
    activatedHands:quality('handsActive'),trained:count('trained'),accepted:count('accepted'),
    rejected:count('rejected'),failures:count('failures'),rolledBack:count('rolledBack'),
    opportunities:n,used:quality('used'),onlineBrier:quality('baseline')/n,actualBrier:quality('model')/n,
    decisionsUsingModel:sum(logs.map(x=>x.signals.active))}
}
function collect(lab,exam){
  check(name(lab)&&name(exam),'expected lab, exam')
  const dir=join(root,'.local/wpk2',exam),get=k=>read(join(dir,k+'.json'))
  const fromLab=k=>read(join(root,'.local/wpk2',lab,k+'.json'))
  const design=get('plan'),result=get('result'),audit=get('audit'),snapshot=get('seed')
  const timing={...fromLab('timing'),stress:fromLab('stress')}
  check(sha(snapshot)===design.extension.seedHash&&sha(design)===result.planHash,'changed plan or seed')
  const logs=by(['trained','full'],()=>[]),last=[]
  for(const b of blocks(dir,design)){
    check(sha(b)===result.digests[b.index],'altered block')
    const chips=by(ids,()=>0)
    for(const panel of b.panels){
      for(const id of ids){
        const r=panel.results[id][0]
        chips[id]+=sum(r.history.slice(300).map(h=>h[0]))
        if(id==='active')continue
        const a=r.stats.adapters[(2+r.rot)%9],l=a.learning
        check(l.signals.active===sum(a.modelThrough.map((v,i)=>v?r.ledger[i].turns.length:0)),
          'different hand version and decision count')
        if(id==='full')check(l.accepted+l.rejected===1&&l.events[0].at===50&&
          l.quality.handsActive===(l.accepted?(l.events[1]?.at??400)-50:0),'invalid validation or rollback')
        logs[id].push(l)
      }
    }
    last.push(chips)
  }
  const hands=last.length*200
  const final100={hands,bb100:by(ids,k=>sum(last.map(r=>r[k]))*100/(6*hands)),
    delta:by(ids.slice(0,2),k=>blockMean(last.map(x=>(x.full-x[k])/12),critical(last.length-1,.025)))}
  const match={format:'wpk9-full-match-v1',plan:result.planHash,design,...result,audit,
    eligibleForPromotion:false,learning:by(Object.keys(logs),id=>summarize(logs[id])),
    final100,description:'Final 100 hands after all four switches is exploratory. Brier compares predictions on identical observed actions within each arm. No selection or promotion.'}
  return {match,timing,replay:fromLab('replay')}
}
function verify({timing:t,match:m,replay:r}){
  const {design,digests,scores,audit,learning}=m,c=design.config,e=design.extension
  check(sha(design)===m.plan&&m.plan===m.planHash&&m.verified===43200&&m.eligibleForPromotion===false&&
    e.eligibleForPromotion===false&&c.seed===156874093&&c.blocks===18&&c.hands===400&&
    c.lineups.join()===panels.join()&&Object.keys(c.arms).join()===ids.join()&&
    digests.length===18&&new Set(digests).size===18,'changed design')
  for(const [path,h] of Object.entries({...design.inputs.sources,...e.code}))
    if(!path.startsWith('build/'))check(hashFile(join(root,path))===h,'fingerprint '+path)
  check(audit.verified===m.verified&&audit.planHash===m.plan&&audit.distinctDeals===7200&&
    audit.allPrefixesIdentical&&audit.pairedChecks>0&&Object.keys(audit.disjointFrom).length>=2,'missing audit')
  for(const k of ['all','post']){
    for(const group of [null,...panels]){
      const a=group?scores.panels[group][k]:scores[k]
      const n=18*(group?1:2)*(k==='all'?400:350)
      for(const key of ids)check(a.arms[key].hands===n&&a.arms[key].sessions===18,'bad denominator')
      for(const key of ['active','trained']){
        const d=a.delta[key]
        check(near(a.arms.full.bb100-a.arms[key].bb100,d.mean)&&d.diffs.length===18&&
          d.wins===d.diffs.filter(v=>v>0).length&&d.losses===d.diffs.filter(v=>v<0).length&&
          d.wins+d.losses+d.ties===18,'unpaired contrast')
        if(!group)check(d.diffs.every((v,i)=>near(v,sum(panels.map(p=>scores.panels[p][k].delta[key].diffs[i]))/2)),
          'wrong panel aggregation')
        for(const [p,actual] of [[.025,d],[.025/4,d.simultaneous95]]){
          const expected=blockMean(d.diffs,critical(17,p))
          for(const j of ['mean','se','lower','upper'])check(near(expected[j],actual[j]),'different interval')
        }
      }
    }
  }
  check(learning.full.accepted+learning.full.rejected===36&&learning.full.tables===36&&
    learning.full.activatedHands<=350*learning.full.accepted&&m.final100.hands===3600,'wrong gate')
  for(const id of ['trained','full']){
    const a=learning[id],s=scores.timing[id]
    check(a.used<=a.opportunities&&a.decisionsUsingModel<=s.decisions&&s.decisions===s.pre+s.post&&
      Number.isFinite(a.actualBrier)&&Number.isFinite(a.onlineBrier),'different learning totals')
  }
  const x=t.stress,last=t.timings[11800]
  check(t.data.hands===11800&&t.data.opportunities===94212&&t.data.distinctDeals===3400&&
    t.data.sources.map(s=>s.source).join()==='HybridDev2,CalDev1'&&t.repetitions===10&&
    t.data.script===source('dataset')&&last.seedHash===e.seedHash&&last.fitHands===e.seedThrough&&
    last.fitRows===t.data.opportunities&&last.validation.loss<last.validation.baseline,'wrong training data')
  for(const row of Object.values(t.timings)){
    const v=row.validation
    check(row.fitHands===v.trainHands+v.holdHands&&v.trainHands===Math.floor(.8*row.fitHands)&&
      row.fitRows===v.trainRows+v.holdRows&&v.loss===Math.min(...v.scores.map(r=>r.loss))&&
      row.wallMs.min>0&&row.wallMs.min<=row.wallMs.median&&row.wallMs.median<=row.wallMs.max,
      'truncated fit or wrong selection')
  }
  check(x.script===source('stress')&&x.synthetic&&!x.smoke&&x.hands===100000&&x.opportunities===800000&&
    x.cold.samples.length===3&&x.cold.seedHash===x.concurrent.seedHash&&x.concurrent.fitRows===x.opportunities&&
    x.decisions.matched&&x.decisions.busy.n>0&&x.decisions.busy.n===x.decisions.idle.n,'invalid stress run')
  for(const code of [t.code,x.code])for(const [k,h] of Object.entries(code))check(source(k)===h,'changed '+k)
  check(r.script===source('replay')&&r.runs.length===118&&r.status.trained===118&&
    r.status.hands===t.data.hands&&r.status.trainedRows===t.data.opportunities&&!r.status.failures&&
    r.restarts.join()==='337,5157,10033'&&r.runs.every((v,i)=>v.through===100*(i+1)&&
      v.rows>(r.runs[i-1]?.rows??0)&&v.wallMs>0&&v.seedHash.length===64&&v.activeThrough<v.through)&&
    Object.values(t.timings).every(v=>r.runs[v.fitHands/100-1].seedHash===v.seedHash),'bad chronological replay')
}
const [cmd,lab,exam]=process.argv.slice(2)
check(['write','verify','check'].includes(cmd),'report.mjs write|verify FullLab1 FullExam1 | check')
const out=cmd==='check'?by(['timing','match','replay'],k=>read(file(k))):collect(lab,exam)
verify(out)
if(cmd==='write')for(const [k,v] of Object.entries(out))freeze(file(k),v)
console.log('PASS full-history report, 43,200 settlements, matched blocks, sample counts, models and timings')
