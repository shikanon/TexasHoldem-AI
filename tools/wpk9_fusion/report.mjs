// Generates a portable report using only archived statistical evidence,
// Excludes raw hands, commands, credentials or names.
import {readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,read,sha,hashFile,sum,root} from '../wpk9/config.mjs'
import {panel,verifyRunouts,references} from '../wpk9_v2/checks.mjs'
import {judge} from '../wpk9_v2/evidence.mjs'
import {selection} from '../wpk9_play/selection.mjs'
import {dir,selectedResponse} from './pilot.mjs'
import {tests} from './select.mjs'
import {assess as forecast} from '../wpk9_phh/forecast.mjs'

const path=key=>join(dir,key+'.json')
const get=key=>read(path(key))
export function trialData(k,r,runouts){
  const c=r.config
  return {k,blocks:c.blocks,record:r.records,replayed:r.replayed,decision:r.decision,
    peak:r.profile.peakKiB/1024,panels:r.panels.map((p,i)=>{
      const a=p.arms.champion,b=p.arms[c.baseline]
      return {name:p.label,hero:a.bb100,base:b.bb100,net:a.absolute95,delta:a.delta95,
        low:a.delta.lower,adjusted:runouts[i].arms.champion.delta95,es:a.es5,controlEs:b.es5,
        risk:Math.max(a.bootstrap.upper,a.tailChange.upper),cash:a.profit100,handWin:a.handWin,
        p95:a.latencyMs.p95,max:a.latencyMs.max,searched:a.profiles.tags.searched,
        observation:a.profiles.observation,search:a.search}
    })}
}
export function assemble(){
  const source=get('release'),protocol=get('protocol'),shortlist=get('pilot').outcome
  const winner=selection()
  const ref=references(join(root,'versions/wpk9-v2/evidence'))
  check(sha(source.selection)===sha(winner)&&selectedResponse()===source.policy,'different release')
  const studies=Object.keys(tests).map(k=>{
    const r=get(k)
    check(r.key===k&&r.config.seed===tests[k]&&r.comparisons===90&&r.replayed===1728000&&
      source.evidence[k].sha256===hashFile(path(k))&&r.protocol===sha(protocol)&&
      r.exam===ref.exams[0]&&sha(judge(r,0,ref,r.profile))===sha(r.decision),'changed score')
    for(const p of r.panels)panel(p,r.chips[p.label],r.config,r.comparisons,false)
    return trialData(k,r,verifyRunouts(dir,r))
  })
  const long=get('endurance'),trace=get('trace'),circuit=get('circuit')
  const histories=get('../phh/forecast')
  check(sha(histories.summary)===sha(forecast(histories)),'different prediction records')
  execFileSync(process.execPath,[join(root,'tools/wpk9_defense/inspect.mjs'),'verify'],{cwd:root})
  const draws=get('defense')
  check(draws.mode===source.policy&&draws.rows.length===80,'wrong defense profile')
  const defense={summary:draws.summary,rows:draws.rows.map(({label,block,completed,view,out})=>
    ({label,block,completed,board:view.board,seat:view.seat,button:view.button,out}))}
  execFileSync(process.execPath,[join(root,'tools/wpk9_defense/three.mjs'),'verify'],{cwd:root})
  const triples=get('three')
  check(triples.mode===source.policy&&triples.rows.length===56,'wrong three-way profile')
  const three={summary:triples.summary,rows:triples.rows.map(({label,completed,view,out})=>
    ({label,completed,board:view.board,seat:view.seat,button:view.button,out}))}
  for(const name of ['measure','trial'])
    execFileSync(process.execPath,[join(root,'tools/wpk9_balance/'+name+'.mjs'),'verify'],{cwd:root})
  const safety=get('../balance/measure'),sweep=get('../balance/trial')
  check(sweep.inputs.policy===source.policy&&sweep.replayed===1036800,'other balance research')
  const balance={certificates:safety.rows,summary:safety.summary,trial:sweep.outcome}
  check(trace.trace.length===401&&trace.records===long.records&&trace.policy===source.policy&&
    circuit.protocol.mode===source.policy&&circuit.summary.deals===162000&&
    long.replayed===1382400&&sum(studies.map(t=>t.replayed))===8640000,'different experiment')
  return {winner,policy:source.policy,shortlist,studies,trace,windows:long.windows,forecast:histories.summary,defense,
    circuit:circuit.summary,steady:protocol.combined,three,balance}
}
export function render(data){
  const html=readFileSync(join(import.meta.dirname,'report.html'),'utf8')
  const json=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
  return html.replace('__FUSION_JSON__',()=>json)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const file=resolve(process.argv[2])
  const data=assemble()
  writeFileSync(file,render(data),{flag:'wx'})
  console.log('PASS',data.studies.length,'comparisons,',data.trace.trace.length,'history snapshots',file)
}
