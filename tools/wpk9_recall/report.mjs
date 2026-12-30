// Render a portable, network-free report with only anonymous aggregates.
import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {root,read,check} from '../wpk9/config.mjs'
import {verify as verifyFirst} from './study.mjs'
import {verify as verifySecond} from './retest.mjs'
import {confirm} from './trace.mjs'
const [out,smoke]=process.argv.slice(2)
const dir=join(root,'versions/wpk9-v2/recall')
const get=k=>read(join(dir,k+'.json'))
const first=get('result'),second=get('retest')
check(!verifyFirst(first)&&verifySecond(second),'unexpected temporal test results')
const duel=smoke?read(join(resolve(smoke),'result.json')):get('duel')
const trace=smoke?read(join(resolve(smoke),'trace.json')):get('trace')
check(Boolean(smoke)===Boolean(duel.inputs.smoke),'unmatched trial type')
confirm(trace,duel)
const {seats,roles,events,readings}=trace
const payload={preview:Boolean(smoke),sets:[first,second].map(r=>({
  simulated:r.evaluation.summary,real:r.heldout,deals:r.shards.hands,
  early:r.evaluation.decided.changes20,files:r.external.counts.files
})),hands:duel.replayed,model:duel.inputs.id,duel:duel.outcome,
  trace:{seats,roles,readings,events:events.map(row=>seats.map(i=>row[i].slice(0,4)))}}
const page=readFileSync(new URL('report.html',import.meta.url),'utf8')
check(page.split('__STUDY__').length===2,'broken template')
writeFileSync(resolve(out),page.replace('__STUDY__',()=>JSON.stringify(payload).replaceAll('<','\\u003c')),{flag:'wx'})
console.log('PASS',duel.replayed,'paired hands and',readings.length*8,'control comparisons',out)
