import {readFileSync} from 'node:fs'
import {bindings} from '../wpk9_bayes/model.mjs'
import {HybridBook} from '../wpk9_hybrid/belief.mjs'
import {Filter,model,encode} from './filter.mjs'

const spec=model(JSON.parse(readFileSync(new URL('./fit.json',import.meta.url))).params)
export class RecalibratedBook{
  #history=new HybridBook('initiative')
  #members=new Map()
  #reserve
  constructor(mode){
    if(!['direct','reserve'].includes(mode))throw Error('unknown calibration mode')
    this.#reserve=mode==='reserve'
  }
  get completed(){return this.#history.completed}
  begin({hand,roster}){
    const ids=bindings(hand,roster)
    const view=this.#history.begin({hand,roster:ids})
    const members=ids.map(id=>this.#members.get(id)??{filter:new Filter(spec),last:0})
    const cache=[]
    const project=q=>{
      const base=view.project(q)
      const forecast=members.map(({filter},i)=>{
        if(!base.trust[i])return [0,0,0]
        const {paid,raise,uncertainty}=cache[i]??=filter.forecast(hand)
        return [paid,raise,uncertainty]
      })
      return {...base,forecast,reserve:this.#reserve}
    }
    const commit=receipt=>{
      const events=encode(receipt)
      view.commit(receipt)
      for(const [i,id] of ids.entries())if(id!==null){
        const m=members[i]
        m.filter.update(hand,events[i])
        m.last=hand
        this.#members.set(id,m)
      }
      if(this.#members.size>128){
        const order=[...this.#members].sort((a,b)=>a[1].last-b[1].last)
        for(const [id] of order.slice(0,-128))this.#members.delete(id)
      }
    }
    return Object.freeze({project,profile:view.profile,commit})
  }
}
