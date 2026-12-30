// Optional carry-over for practice against the same eight simulated seats.
// Export only manual, settled public lines. The digest detects accidental
// changes. Always revalidate closed-hand legality separately on import.
import {createHash} from 'node:crypto'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {populationStyle,populationSpec,populationModes} from './population.mjs'

const MAX_HANDS=1024
export const limit=2*1024*1024
const cap=limit-2048
const format='wpk9-practice-public-1'
const check=b=>{if(!b)throw Error('invalid practice history')}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const seat=x=>Number.isInteger(x)&&x>=0&&x<9
const depthOk=x=>[25,100,250].includes(x)
const policy=style=>(style==='balance'?'balance1-':'')+currentMode()
function header(depth,style){
  if(populationStyle(style)){
    const {policy,model}=populationSpec(style)
    return {format,room:0,depth,policy,model}
  }
  return {format,room:0,depth,policy:policy(style),model:loadRoom(0).spec.sha256}
}
function valid(line){
  check(Array.isArray(line)&&line.length===3)
  const [button,stack,actions]=line
  check(seat(button)&&Array.isArray(stack)&&stack.length===9&&stack.every(x=>Number.isInteger(x)&&x>=3&&x<=1000000))
  check(Array.isArray(actions)&&actions.length>0&&actions.length<=2048&&
    actions.every(a=>Array.isArray(a)&&a.length===2&&seat(a[0])&&typeof a[1]==='string'&&
      /^(?:[fxc]|r[1-9][0-9]{0,8})$/.test(a[1]))&&actions.some(a=>a[0]===0))
  return line
}
export class Notebook {
  #rows=[]
  #bytes=0
  #depth
  #style
  constructor(depth,style='fusion'){
    check(depthOk(depth)&&(['fusion','balance'].includes(style)||populationStyle(style)))
    this.#depth=depth
    this.#style=style
  }
  get length(){return this.#rows.length}
  append({button,stack,actions}){
    const line=valid([button,stack,actions])
    const n=JSON.stringify(line).length+1
    this.#rows.push({line:structuredClone(line),n})
    this.#bytes+=n
    while(this.#rows.length>MAX_HANDS||this.#bytes>cap)this.#bytes-=this.#rows.shift().n
  }
  dump(){
    check(this.length>0)
    const payload={...header(this.#depth,this.#style),rows:this.#rows.map(r=>r.line)}
    return structuredClone({...payload,digest:digest(payload)})
  }
  static style(input){
    const key=input?.policy
    if(key===policy('fusion'))return 'fusion'
    if(key===policy('balance'))return 'balance'
    for(const k of Object.keys(populationModes()??{}))if(key===populationSpec(k).policy)return k
    throw Error('unknown notebook policy')
  }
  static async reload(input,engine){
    check(input&&typeof input==='object'&&depthOk(input.depth)&&Array.isArray(input.rows)&&
      input.rows.length>0&&input.rows.length<=MAX_HANDS)
    const style=Notebook.style(input)
    check(engine.style===style)
    const payload={...header(input.depth,style),rows:input.rows}
    check(Object.keys(input).length===Object.keys(payload).length+1&&
      Object.keys(payload).every(k=>payload[k]===input[k]))
    const book=new Notebook(input.depth,style)
    for(const row of input.rows){
      const [button,stack,actions]=valid(row)
      book.append({button,stack,actions})
    }
    check(book.length===input.rows.length&&digest(payload)===input.digest)
    // Only after the whole shape and check sum pass, feed a fresh observer.
    // The native public referee rejects partial lines and out-of-turn actions.
    for(const {line:[button,stack,actions]} of book.#rows)
      await engine.complete({button,stack,actions},engine.observed+1)
    check(engine.observed===book.length)
    return book
  }
}
