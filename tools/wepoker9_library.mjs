// Exact nine-seat, 100BB public checkpoints. The caller may select any
// subset of roots/panels. Never persist a player's hand or extrapolate stacks.
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {buildBook} from './wepoker9_book.mjs'

const folds=(lo,hi)=>Array.from({length:hi-lo+1},(_,i)=>[lo+i,'f'])
const open=[[2,'r18'],...folds(3,6)]
const three=[...open,[7,'r54']]
export const roots={
  utg:[],
  iso_btn:[[2,'c'],[3,'c'],...folds(4,7)],
  squeeze_btn:[...open,[7,'c']],
  defend_bb:[...folds(2,7),[8,'r18'],[0,'f']],
  vs_3bet:[...three,[8,'f'],[0,'f'],[1,'f']],
  cold_4bet:three,
  vs_4bet:[...three,[8,'f'],[0,'f'],[1,'f'],[2,'r132']]
}
export async function library(dir,{panels=[0],spots=Object.keys(roots),seeds=[17,29],iterations=2704}={}) {
  if (![panels,spots].every(a=>Array.isArray(a) && a.length>0 && new Set(a).size===a.length) ||
      !Array.from(panels).every(x=>Number.isInteger(x)&&x>=0&&x<=5) ||
      !Array.from(spots).every(x=>typeof x==='string'&&Object.hasOwn(roots,x))) throw Error('invalid library')
  mkdirSync(dir,{mode:0o700})
  const books=[]
  for (const panel of panels) for (const spot of spots) {
    const file=panel+'-'+spot+'.json'
    const report=await buildBook(join(dir,file),{profile:panel<3?'wpk9-each-1sb':'wpk9-each-1bb',
      mode:['flop_only','every_hand','fixed100'][panel%3],continuation:'research',
      actions:roots[spot],seeds,iterations})
    books.push({...report,panel,spot,file})
  }
  if (new Set(books.map(b=>b.engine_sha256)).size!==1) throw Error('engine changed between roots')
  const summary={schema:'wpk9-library-v4',books}
  writeFileSync(join(dir,'index.json'),JSON.stringify(summary)+'\n',{flag:'wx',mode:0o600})
  return summary
}
if (import.meta.main) {
  if (!process.argv[2]) throw Error('expected NEW_DIR [configJSON]')
  const report=await library(process.argv[2],JSON.parse(process.argv[3]??'{}'))
  console.table(report.books.map(({panel,spot,actor,supported_classes,stable_classes})=>
    ({panel,spot,actor,supported_classes,stable_classes})))
}
