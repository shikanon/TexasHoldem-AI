import {readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'
import {root,read,check,sha,sum} from '../wpk9/config.mjs'
import {summarize} from './trial.mjs'

const v=join(root,'versions/wpk9-v2')
const json=name=>read(join(v,name+'.json'))
const avg=a=>sum(a)/a.length
export function payload(){
  const test=json('pool/exam'),screen=json('pool/screen'),audit=json('pool/exam.runouts')
  check(test.records===audit.records&&test.replayed===1036800&&screen.replayed===630000&&
    sha(summarize(test))===sha(test.outcome)&&sha(summarize(screen))===sha(screen.outcome),
    'population results mismatch')
  const cols=Object.keys(test.config.arms)
  const pay=Object.fromEntries(cols.map(k=>{
    const rows=test.panels.map((p,i)=>{
      const a=p.arms[k],obs=a.profiles.observation,z=obs.signals
      return {name:p.label,net:a.bb100,adjusted:audit.panels[i].arms[k].absolute95.mean,win:a.profit100,
        tail:a.es5,actions:a.search.decisions,failures:a.search.fallbacks,limited:a.search.limited,
        timeout:a.search.timeouts,disabled:z.disabled??0,modified:z.changed??0,
        considered:z.count??0,resets:z.resets??0,river:z.balance?.solved??0}
    })
    check(rows.every(x=>Number.isFinite(x.net)&&x.win>=0&&x.win<=1&&Number.isFinite(x.tail))&&
      Math.abs(avg(rows.map(x=>x.net))-test.outcome.group[k].net.mean)<1e-7,'invalid table totals')
    return [k,rows]
  }))
  const a=json('pool/distill'),b=json('pool/response'),c=json('pool/histories'),d=json('retry/audit')
  const score=k=>json('pool/'+k).test.all.gain_nats
  const sample=Object.values(d.summary).flatMap(a=>Object.values(a))
  return {test:test.outcome,screen:screen.outcome,cols,pay,
    teacher:{n:a.generation.deals,tv:a.cpu.search_tv,
      value:b.value.training.hands,actor:b.actor.training.hands,observations:c.records.rows,
      nll:[score('first'),score('second')]},
    retry:{total:sum(sample.map(x=>x.n)),old:sum(sample.map(x=>x.rejected)),
      updated:sum(sample.map(x=>x.remaining)),worst:Math.max(...sample.map(x=>x.max))}}
}

export function render(data){
  const page=readFileSync(join(import.meta.dirname,'report.html'),'utf8')
  return page.replace('__POOL_DATA__',()=>JSON.stringify(data)
    .replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026'))
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [out]=process.argv.slice(2)
  check(out,'report.mjs OUTPUT.html')
  for(const k of ['screen','exam'])execFileSync(process.execPath,
    ['tools/wpk9_pool/trial.mjs','verify',k],{cwd:root,stdio:'inherit'})
  writeFileSync(resolve(out),render(payload()),{flag:'wx'})
}
