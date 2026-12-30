// The earlier two rounds have their own immutable receipts. A new candidate
// changes the default only after four additional, separately seeded matches.
import {createHash} from 'node:crypto'
import {readFileSync,existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {selection as prior} from './selection.mjs'
import {populationSpec} from './population.mjs'

const file=k=>new URL('../../versions/wpk9-v2/'+k+'.json',import.meta.url)
const read=k=>JSON.parse(readFileSync(file(k),'utf8'))
const hash=k=>createHash('sha256').update(readFileSync(file(k))).digest('hex')
const check=t=>{if(!t)throw Error('invalid final practice receipt')}
const keys=['normal','current','plain','fusion']
export function finish(base,binding,result){
  const entry=binding.choice,{choice:x,records}=result
  check(binding.format==='wpk9-finalist-match-1'&&binding.family===72&&result.format==='wpk9-finalist-release-1'&&
    entry.id===x.id&&entry.style===x.style&&entry.clean===x.screenClean&&typeof entry.clean==='boolean'&&
    /^(river|memory)[12]$/.test(x.id)&&x.style===(x.id.startsWith('river')?'guarded':'population')&&
    Object.keys(x.results).length===keys.length&&new Set(keys.map(k=>binding.matches[k].seed)).size===4&&
    keys.every(k=>{
      const v=x.results[k],c=binding.matches[k],r=records[k]
      return v&&c&&r&&c.baseline===k&&c.phase==='holdout'&&c.blocks===320&&c.rotations===9&&
        c.jobs===1&&c.hands===100&&c.lineups.join()==='B,Fresh,Challenge'&&
        [r.records,r.sha256,r.adjusted].every(a=>/^[0-9a-f]{64}$/.test(a))&&
        ['pass','insufficient','reject'].includes(v.result)&&typeof v.positive==='boolean'&&typeof v.valid==='boolean'
    }))
  const yes=entry.clean&&keys.every(k=>x.results[k].result==='pass'&&x.results[k].positive&&x.results[k].valid)
  check(yes===x.promote)
  return {...base,style:yes?x.style:base.style,
    accepted:yes?[x.style,...base.accepted]:[...base.accepted],third:x}
}
export function selection(){
  const base=prior()
  if(!existsSync(file('finalist/release'))){
    check(!existsSync(file('finalist/fusion'))||!existsSync(file('fusion/release'))||
      keys.some(k=>!existsSync(file('finalist/'+k))))
    return base
  }
  const manifest=read('finalist/release'),binding=read('finalist/protocol')
  const entry=binding.choice
  check(base.challenge&&manifest.protocol===hash('finalist/protocol')&&manifest.previous===hash('fusion/release')&&
    entry.design===hash('finalist/design')&&entry.snapshots===hash('pool/snapshots')&&
    entry.pool===hash('pool/selected')&&entry.id===populationSpec(entry.style).id&&
    entry.screen===read('pool/selected').screen)
  return finish(base,binding,manifest)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(JSON.stringify(selection()))
