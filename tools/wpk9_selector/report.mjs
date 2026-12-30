import {readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {read,check} from '../wpk9/config.mjs'
import {dir,file,verify as weights} from './fit.mjs'
import {verify} from './trial.mjs'
import {verifyRunouts} from '../wpk9_v2/checks.mjs'
const [out,mode]=process.argv.slice(2)
const preview=Boolean(mode&&mode!=='--check')
const r=preview?read(join(resolve(mode),'result.json')):read(file('match'))
const {group,rows,swaps,deltas}=verify(r,preview)
const corrected=preview?null:verifyRunouts(dir,r)
const panels=r.panels.map((p,i)=>({
  label:p.label,example:p.example,summary:rows[i],
  arms:Object.fromEntries(Object.entries(p.arms).map(([k,a])=>[k,{
    net:a.bb100,es:a.es5,p95:a.latencyMs.p95,max:a.latencyMs.max,limited:a.search.limited,
    timeout:a.search.timeouts,fallback:a.search.fallbacks,
    corrected:corrected?.[i].arms[k].absolute95.mean??null
  }]))}))
const data={preview,total:r.verified,per:r.verified/(panels.length*4),group,panels,swaps,
  pairs:deltas.filter(z=>z.id==='selector'),check:weights().check.overall,records:r.records}
const source=readFileSync(new URL('report.html',import.meta.url),'utf8')
check(source.split('__TABLES__').length===2,'invalid report template')
const result=source.replace('__TABLES__',()=>JSON.stringify(data).replaceAll('<','\\u003c'))
if(mode==='--check')check(readFileSync(out,'utf8')===result,'different summary')
else writeFileSync(resolve(out),result,{flag:'wx'})
console.log('PASS selection report',r.verified,'hands')
