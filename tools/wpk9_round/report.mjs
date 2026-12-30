// A self-contained paired comparison with no individual hole cards and
// no embeddings from a live service. Raw and all-in-adjusted rates use
// the same original sequence of stacks.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync,writeFileSync} from 'node:fs'
import {check,read,sum} from '../wpk9/config.mjs'
import {verify} from './score.mjs'
import {names,ver} from './table.mjs'

export function payload(report){
  verify(report)
  const {summary,blocks,plan:{settings:c}}=report
  const curves=Object.fromEntries(names.map(k=>{
    const records=blocks.map(b=>b.stats[k])
    const f=100/(c.rotations*c.hands*6)
    const raw=records.map(s=>f*sum(s.net))
    const adjusted=raw.map((x,i)=>x+records[i].delta*f)
    const mean=xs=>sum(xs)/xs.length
    const p=summary.players[k]
    check(Math.abs(mean(raw)-p.absolute.mean)<1e-7&&Math.abs(mean(adjusted)-p.adjusted.mean)<1e-7,
      'curve totals changed')
    return [k,{raw,adjusted}]
  }))
  return {summary,curves,blocks:c.blocks,rotations:c.rotations,hands:c.hands}
}
export function render(x){
  const html=readFileSync(join(import.meta.dirname,'report.html'),'utf8')
  return html.replace('__TABLE_JSON__',()=>JSON.stringify(x).replaceAll('<','\\u003c')
    .replaceAll('>','\\u003e').replaceAll('&','\\u0026'))
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [out]=process.argv.slice(2)
  check(out,'report.mjs NEW_FILE.html')
  writeFileSync(resolve(out),render(payload(read(join(ver,'round/table.json')))),{flag:'wx'})
}
