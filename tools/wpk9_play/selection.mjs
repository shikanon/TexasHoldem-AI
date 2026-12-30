// Resolve the earlier comparison first. The optional second-stage record
// can change the initial lineup, not the approved weights for each room.
import {existsSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual as same} from 'node:util'
import {defaults} from './defaults.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'

const file=k=>new URL('../../versions/wpk9-v2/'+k+'.json',import.meta.url)
const read=k=>JSON.parse(readFileSync(file(k),'utf8'))
const hash=k=>createHash('sha256').update(readFileSync(file(k))).digest('hex')
const check=(ok,msg)=>{if(!ok)throw Error(msg)}
export function selection(){
  const prior=defaults()
  if(!existsSync(file('fusion/release'))){
    check(!existsSync(file('practice'))||!existsSync(file('combined/status')),
      'missing final challenge receipt')
    return prior
  }
  const a=read('fusion/release'),d=read('fusion/design')
  const keys=Object.keys(d.tests)
  check(a.format==='wpk2-fusion-release-1'&&a.policy===currentMode()&&a.protocol===hash('fusion/protocol')&&
    a.plan===hash('fusion/design')&&a.previous===hash('practice')&&
    same(a.selection.verdicts,prior.verdicts)&&keys.length===5&&d.comparisons===90,'stale release')
  const {decisions,required,promote}=a.selection.challenge
  const planned=[...d.required,...prior.accepted.flatMap(k=>d.conditional[k]??[])]
  check(keys.every(k=>['pass','reject','insufficient'].includes(decisions[k].result)&&
    typeof decisions[k].clean==='boolean')&&same(planned,required),'incomplete challenge')
  const qualified=planned.every(k=>decisions[k].result==='pass')&&keys.every(k=>decisions[k].clean)
  check(qualified===promote&&a.selection.style===(qualified?'fusion':prior.style)&&
    same(a.selection.accepted,qualified?['fusion',...prior.accepted]:prior.accepted),
    'incorrect final lineup')
  return a.selection
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(JSON.stringify(selection()))
