// A separate second-stage challenge. Keep all first-stage verdicts intact.
// A new entry must independently pass against both historical baselines,
// the static foundation and every qualified adaptive version. No ranking
// or average of incomparable opponents can overrule these tests.
import {join} from 'node:path'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,hashFile,read,check,freeze,sha} from '../wpk9/config.mjs'
const dir=join(root,'versions/wpk9-v2')
export const tests=Object.freeze({normal:1172991821,current:1172992797,plain:1172993853,
  heads:1172994520,combined:1172995910})
export const design=Object.freeze({format:'wpk2-fusion-design-1',tests,room:0,
  blocks:320,comparisons:90,bootstrap:100000,
  required:['normal','current','plain'],conditional:{heads:'heads',field:'combined'},
  prohibit:['fallback','limited','timeout','invalidSequence'],
  pilot:hashFile(join(dir,'fusion/pilot.plan.json')),previous:hashFile(join(dir,'config/practice.json')),
  comparison:hashFile(join(dir,'combined/design.json')),source:hashFile(import.meta.filename)})
export function validateDesign(){
  const d=read(join(dir,'fusion/design.json'))
  check(sha(d)===sha(design),'changed challenge design')
  return sha(d)
}
export function advance(previous,decisions){
  const keys=Object.keys(tests)
  check(Object.keys(decisions).length===keys.length&&keys.every(k=>
    ['pass','reject','insufficient'].includes(decisions[k].result)&&
    typeof decisions[k].clean==='boolean'),'incomplete second-stage results')
  const required=[...design.required,...previous.accepted.flatMap(s=>design.conditional[s]??[])]
  const promote=required.every(id=>decisions[id].result==='pass')&&keys.every(id=>decisions[id].clean)
  return {style:promote?'fusion':previous.style,accepted:promote?['fusion',...previous.accepted]:
    [...previous.accepted],verdicts:previous.verdicts,challenge:{promote,required,decisions}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv[2]==='plan')freeze(join(dir,'fusion/design.json'),design)
  console.log(validateDesign())
}
