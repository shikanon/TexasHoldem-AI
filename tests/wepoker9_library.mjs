// Optional offline audit of the locally generated six-panel library.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {BookWorker} from '../tools/wepoker9_book.mjs'
import {roots} from '../tools/wepoker9_library.mjs'
const dir=process.argv[2]
if (!dir) throw Error('expected LIBRARY_DIR')
function read(path){return JSON.parse(readFileSync(join(dir,path),'utf8'))}
const {schema,books}=read('index.json')
assert.equal(schema,'wpk9-library-v4')
const files=Array.from({length:6},(_,i)=>Object.keys(roots).map(k=>i+'-'+k+'.json')).flat()
assert.deepEqual(books.map(b=>b.file),files)
const worker=new BookWorker(files.map(name=>join(dir,name)))
const ranks='23456789TJQKA'
const codes=[]
for (let i=0;i<13;i++) for (let j=0;j<=i;j++) {
  const r=ranks[i]+ranks[j]
  if (i===j) codes.push(r)
  else codes.push(r+'s',r+'o')
}
let hits=0
try {
  for (const book of books) {
    const {config,runs}=read(book.file).data
    assert.deepEqual(config,book.config)
    assert.deepEqual(config.actions,roots[book.spot])
    assert.equal(config.continuation,'research')
    assert.equal(config.profile,book.panel<3?'wpk9-each-1sb':'wpk9-each-1bb')
    assert.equal(config.mode,['flop_only','every_hand','fixed100'][book.panel%3])
    assert.equal(runs.length,config.seeds.length)
    const {actor,call,raise_to:[min,max],actions}=runs[0].result
    const {seeds,...settings}=config
    for (const code of codes) {
      const hole=code[0]+'c'+code[1]+(code[2]==='s'?'c':'d')
      const q={...settings,op:'decide',board:'',seat:actor,hole,seed:37}
      const result=worker.lookup(q,{call,raise:true,min,max})
      assert.equal(!!result,book.stable.includes(code))
      if (result) {
        hits++
        assert.equal(result.class,code)
        assert.ok(result.effective_visits>=24 && actions.includes(result.action))
        assert.equal(worker.lookup({...q,continuation:'multiway'},{call,raise:true,min,max}),undefined)
      }
    }
  }
  assert.equal(worker.stats.stable_classes,hits)
  console.log(JSON.stringify({roots:books.length,queries:books.length*codes.length,hits,
    coverage:hits/(books.length*codes.length),rejected_cross_mode:hits}))
} finally {worker.close()}
