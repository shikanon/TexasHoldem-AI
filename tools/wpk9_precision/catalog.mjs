// Bind the small showdown table to its implementation and exact integers.
// Verifying a published table does not need a compiler or any network call.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {readFileSync} from 'node:fs'
import {check,root,read,freeze,hashFile,sha} from '../wpk9/config.mjs'

const dir=join(root,'versions/wpk9-v2/precision')
export const artifact=join(dir,'preflop.wpo')
const report=join(dir,'table.json')
function inspect(){
  const b=readFileSync(artifact)
  const u=i=>b.readUInt32LE(i)
  const n=47008,d=1712304
  check(b.length===16+n*12+8&&u(0)===0x31455148&&u(4)===1&&u(8)===n&&u(12)===d,
    'incorrect showdown table header')
  let key=0,stamp=14695981039346656037n
  for(let i=0;i<n;++i){
    const j=16+i*12
    check(u(j)>key&&u(j+4)+u(j+8)<=d,'invalid conditional counts')
    key=u(j)
    for(let k=0;k<3;++k)stamp=BigInt.asUintN(64,(stamp^BigInt(u(j+4*k)))*1099511628211n)
  }
  check(stamp===b.readBigUInt64LE(b.length-8),'showdown table checksum')
  const sources=['tools/wpk9_precision/table.cpp','include/wpk9_precision/equity.hpp','include/hu/game.hpp','src/game.cpp']
  return {format:'wpk2-showdown-1',physical_pairs:812175,classes:n,boards_per_class:d,boards:n*d,
    bytes:b.length,sha256:hashFile(artifact),stamp:String(stamp),
    sources:Object.fromEntries(sources.map(x=>[x,hashFile(join(root,x))]))}
}

export function verify(){
  const data=read(report)
  check(sha(data)===sha(inspect()),'changed showdown table or generation code')
  return data
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [mode]=process.argv.slice(2)
  check(['attach','verify'].includes(mode),'catalog.mjs attach | verify')
  if(mode==='attach')freeze(report,inspect())
  const data=verify()
  console.log('PASS',data.classes,data.boards,data.sha256)
}
