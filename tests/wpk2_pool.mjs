import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {summarize} from '../tools/wpk9_pool/trial.mjs'
import {options,settings,seatPlayer,selected} from '../tools/wpk9_pool/controller.mjs'
import {Session} from '../tools/wpk9_session/cli.mjs'
import {Practice} from '../tools/wpk9_play/match.mjs'
import {populationModes,populationSpec} from '../tools/wpk9_play/population.mjs'
import {Notebook} from '../tools/wpk9_play/notebook.mjs'

const config={blocks:20,hands:100,rotations:9,arms:Object.fromEntries(options.map(k=>[k,{}]))}
const rows=Array.from({length:20},(_,i)=>Object.fromEntries(options.map((k,j)=>
  [k,Array(9).fill(j?6*j+(i%2?1:-1):0)])))
const arms=Object.fromEntries(options.map((k,j)=>[k,{complete:true,search:{decisions:12000},
  profiles:{observation:{signals:{}}},latencyMs:{p95:20,max:150},es5:150,
  pairedBlocks:rows.map(r=>r[k][0]/6)}]))
const preview={key:'screen',config,panels:[{scores:rows,arms}]}
const fresh=summarize(preview)
assert.deepEqual(fresh.nominees,{fixed:'fixed2',memory:'memory2',river:'river2'})
assert.equal(fresh.comparisons,42)
for(const x of fresh.deltas){
  assert(x.all.simultaneous.lower<=x.all.ordinary.lower||x.all.ordinary.lower==null)
  assert(x.all.simultaneous.upper>=x.all.ordinary.upper||x.all.ordinary.upper==null)
}
arms.fixed2.search.limited=1
arms.memory2.profiles.observation.signals.disabled=1
arms.river2.es5+=20
assert.deepEqual(summarize(preview).nominees,{fixed:'fixed1',memory:'memory1',river:'river1'})
arms.river2.es5=150
arms.river2.latencyMs.max=3000
assert.equal(summarize(preview).nominees.river,'river1')
arms.origin.es5=null
assert.throws(()=>summarize(preview))
assert.throws(()=>settings('../invalid'))
assert.throws(()=>settings('fixed3'))
console.log('PASS pool eligibility, matched contrasts and tail penalties')

if(!process.argv.includes('--logic')){
  const examples=k=>readFileSync('versions/wpk9-v2/examples/'+k+'.jsonl','utf8').trim().split('\n').map(JSON.parse)
  const history=examples('session'),river=examples('balance')
  async function replay(id,n=14,lines=history){
    const table=new Session(2,seat=>seatPlayer(seat,id))
    try{
      for(let i=1;i<=n;i++)await table.accept(lines[i])
      const q={...lines.at(-1),hand:n+1}
      await assert.rejects(table.accept({...q,opponents:['AsAd']}))
      const r=await table.accept(q)
      assert.equal(r.mode,id)
      assert(!r.limited&&!r.fallback&&r.actions.includes(r.action))
      assert.equal(r.historyHands,n)
      assert(Math.abs(r.prob.reduce((a,b)=>a+b,0)-1)<1.e-6)
      return r
    }finally{table.close()}
  }
  for(const k of [1,2]){
    const fixed=await replay('fixed'+k)
    const startup=await replay('memory'+k,9)
    const learned=await replay('memory'+k)
    const balance=await replay('river'+k,14,river)
    assert.equal(fixed.known,0)
    assert.deepEqual(startup.prob,fixed.prob)
    assert.equal(startup.fusion.weight,0)
    assert.equal(learned.fusion.observed,14)
    assert(learned.fusion.considered&&learned.known>0)
    assert.deepEqual(learned.fusion.reference,fixed.prob)
    const z=balance.balance
    assert(z.hands===1081&&z.steps===160&&z.worst>=z.lower-z.budget-1.e-6&&z.worst<=z.upper+1.e-6)
  }
  const pool=populationModes()
  assert.equal(pool.population,selected('memory'))
  assert.equal(pool.guarded,selected('river'))
  assert.throws(()=>selected('invalid'))
  const game=new Practice()
  try{
    let s=await game.startDefault()
    for(const style of ['population','guarded','calibrated','envelope','selector']){
      await assert.rejects(game.accept({op:'start',style,room:1,revision:s.revision,depth:100}))
      s=await game.accept({op:'start',style,room:0,revision:s.revision,depth:100})
      assert.equal(s.status,s.selection.accepted.includes(style)?'validated_offline':'research')
      assert.equal(s.model,pool[style])
      assert.deepEqual(s.lineup,Array(9).fill(style))
      for(let i=0;i<14;i++){
        if(i)s=await game.accept({op:'next',revision:s.revision})
        while(!s.done)s=await game.accept({op:'play',revision:s.revision,action:s.legal.call?'c':'x'})
        assert(!s.final.invalid&&s.observed===i+1)
      }
      const book=game.notebook()
      if(style==='calibrated'){
        assert.notEqual(book.policy,populationSpec('guarded').policy)
        assert.equal(book.model,populationSpec('guarded').model)
      }
      assert.equal(book.model,populationSpec(style).model)
      if(style==='envelope')assert.notEqual(book.policy,populationSpec('calibrated').policy)
      if(style==='selector'){
        assert.notEqual(book.policy,populationSpec('population').policy)
        assert.equal(s.final.reviews[0].fusion.selector.hands,13)
      }
      assert.equal(Notebook.style(book),style)
      assert(!/hole|board|blind|seed|payout|profit|showdown|actionEV/.test(JSON.stringify(book)))
      assert.throws(()=>Notebook.style({...book,policy:book.policy+'x'}))
      await assert.rejects(game.resume({op:'resume',revision:s.revision,notebook:{...book,model:'old'}}))
      s=await game.resume({op:'resume',revision:s.revision,notebook:book})
      assert.equal(s.observed,book.rows.length)
      assert.equal(s.status,'research')
      assert.equal(s.style,style)
      assert.deepEqual(game.notebook(),book)
    }
  }finally{game.close()}
  console.log('PASS two generations, cold controls, protected river, practice and public memory')
}
