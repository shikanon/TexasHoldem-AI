import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync,writeFileSync} from 'node:fs'
import {read,check,sha,hashFile,sum} from '../wpk9/config.mjs'
import {selection} from '../wpk9_play/graduation.mjs'
import {verify} from '../wpk9_transfer/trial.mjs'
import {verify as confirmTable} from '../wpk9_generations/study.mjs'
import {grade,keys,v,nominee,file} from './design.mjs'

const numbers=a=>({
  n:a.hands,net:a.bb100,win:a.profit100,tail:a.es5,seconds:a.latencyMs,
  decisions:a.search.decisions,fallbacks:a.search.fallbacks,limited:a.search.limited,
  timeouts:a.search.timeouts,disabled:a.profiles.observation?.signals.disabled??0,
  river:a.profiles.observation?.signals.balance?.solved??0,
  failed:a.profiles.observation?.signals.balance?.failed??0
})
export function payload(){
  const resolved=selection(),x=resolved.third,n=nominee()
  const transfer=read(join(v,'transfer/result.json')),release=read(file('release'))
  const league=read(join(v,'generations/table.json'))
  confirmTable(league)
  verify(transfer)
  check(x.id===n.id&&x.id===transfer.assets.id&&sha(x)===sha(release.choice),'candidate changed')
  let count=0
  const tests=keys.map(k=>{
    const r=read(file(k)),adj=read(file(k+'.runouts'))
    check(r.replayed===1728000&&r.config.baseline===k&&r.records===adj.records&&
      hashFile(file(k))===release.records[k].sha256&&hashFile(file(k+'.runouts'))===release.records[k].adjusted&&
      sha(grade(r))===sha(x.results[k]),'unmatched result '+k)
    count+=r.replayed
    const trials=r.panels.map((p,i)=>{
      const b=p.arms[k],a=p.arms.champion,adjA=adj.panels[i].arms.champion
      return {id:p.label,b:numbers(b),a:numbers(a),paired:a.delta,ordinary:a.delta95,
        cost:Math.max(a.bootstrap.upper,a.tailChange.upper),netLower:a.absolute.lower,
        corrected:adjA.delta95.mean,runouts:adjA.absolute95.mean}
    })
    return {k,grade:x.results[k],peak:r.profile.peakKiB/1024,
      uncertain:Object.entries(r.decision.checks).filter(([,v])=>v!==true).map(([k,v])=>[k,v]),trials}
  })
  const pack=r=>({effects:r.effects,n:r.replayed,cells:r.panels.map(p=>({label:p.label,
    arms:Object.fromEntries(Object.entries(p.arms).map(([k,a])=>{
      const s=a.profiles.observation.signals,t=s.transfer
      const steps=[10,15,25,50].map((len,j)=>
        100*sum(p.sections.map(w=>w[k][j]))/(6*len*r.config.blocks*r.config.rotations))
      return [k,{...numbers(a),steps,confidence:t.prior/t.tables,react:t.resetsLater/t.tables,
        changed:s.changed,weight:s.count?s.weight/s.count:0}]
    }))}))})
  check(count===6912000&&transfer.prior.verified+transfer.resume.verified===1512000,'missing matches')
  return {id:x.id,style:resolved.style,approved:resolved.accepted.length>0,third:x.promote,table:league.total,
    order:n.order,score:n.quality,clean:n.clean,tests,prior:pack(transfer.prior),resume:pack(transfer.resume)}
}
export function render(data){
  const source=readFileSync(join(import.meta.dirname,'report.html'),'utf8')
  return source.replace('__FINALIST_DATA__',()=>JSON.stringify(data)
    .replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026'))
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const out=resolve(process.argv[2])
  const data=payload(),text=render(data)
  if(process.argv[3]==='--check')check(readFileSync(out,'utf8')===text,'different report')
  else writeFileSync(out,text,{flag:'wx'})
  console.log('PASS reviewed finalist and resumed games',data.style,data.id)
}
