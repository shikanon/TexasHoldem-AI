// Exploratory only. Each policy carries its own stacks and memory. Comparing
// the same dealt cards after divergence does not isolate a causal decision.
import {join} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {root,read,check,sha,freeze,sum,hashFile} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {ledgerFlop} from '../wpk9_context/stats.mjs'
import {divergence} from '../wpk9_focus/trial.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const target=join(root,'reports/wpk9-selective-loss.json')
const dev=read(join(root,'reports/wpk9-selective-ablation.json'))
const dir=join(root,'.local/wpk2/SelectiveDev1')
const labels=['Abrupt','Gradual','Return'],arms=['screen','v5'],N=8
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const bands=[0,200,500,1000],windows=['early','mid','late']
const bins=['raw','multi','other','cap100','cap50',...windows,...bands.map(k=>'pot'+k)]
const near=(a,b)=>a===b||Math.abs(a-b)<1e-7
const rate=(v,n)=>100*v/(6*n)
const empty=()=>({hands:0,positive:0,negative:0,tied:0,plus:0,minus:0,
  screenWon:0,screenLost:0,v5Won:0,v5Lost:0})
const net=(x,id)=>x[id+'Won']+x[id+'Lost']
const delta=x=>x.plus+x.minus
const total=xs=>by(Object.keys(empty()),k=>sum(xs.map(x=>x[k])))
function add(x,s,v){
  const d=s-v
  x.hands++
  x[d>0?'positive':d<0?'negative':'tied']++
  x[d>0?'plus':'minus']+=d
  x[s>0?'screenWon':'screenLost']+=s
  x[v>0?'v5Won':'v5Lost']+=v
}
function session(p){
  const [s,v]=arms.map(id=>p.results[id][0])
  const hero=(s.rot+2)%9,first=divergence(v,s)
  const stack=r=>r.ledger[200].request.stack
  const entry={fullStackMatch:equal(stack(s),stack(v)),heroGap:stack(s)[hero]-stack(v)[hero]}
  const cells=by(bins,empty)
  for(let i=200;i<500;i++){
    const [a,b]=[s,v].map(r=>{
      const h=r.ledger[i],chips=h.net[hero]
      const multi=ledgerFlop(h.request,hero)>=3
      check(chips===r.history[i][0]&&chips===h.net[hero],'different settlement')
      return {chips,pot:r.history[i][3],multi:multi?chips:0}
    })
    add(cells.raw,a.chips,b.chips)
    // Membership is arm-specific, including hero all-ins. No outcome-based
    // denominator changes. Non-multi includes folds and preflop settlements.
    add(cells.multi,a.multi,b.multi)
    add(cells.other,a.chips-a.multi,b.chips-b.multi)
    add(cells[i<250?'early':i<350?'mid':'late'],a.chips,b.chips)
    const low=bands.findLast(k=>Math.max(a.pot,b.pot)>=6*k)
    add(cells['pot'+low],a.chips,b.chips)
    for(const cap of [100,50]){
      const clip=v=>Math.min(6*cap,Math.max(-6*cap,v))
      add(cells['cap'+cap],clip(a.chips),clip(b.chips))
    }
  }
  return {first,entry,cells}
}
function reconstruct(){
  check(sha(read(join(dir,'plan.json')))===dev.planHash,'different source plan')
  return Array.from({length:N},(_,b)=>{
    const block=loadBlock(dir,dev.plan,b)
    check(sha(block)===dev.digests[b],'unsealed development block')
    return by(labels,k=>session(block.panels.find(p=>p.label===k)))
  })
}
function panel(rows,subset){
  const n=subset.length*300,all=rows.flatMap(b=>subset.map(l=>b[l]))
  const counts=f=>all.filter(f).length
  const first={sessions:all.length,pre:counts(x=>x.first?.street==='pre'),
    before201:counts(x=>x.first?.hand<=200),sameStacks201:counts(x=>x.entry.fullStackMatch),
    sameHero201:counts(x=>!x.entry.heroGap),screenShorter201:counts(x=>x.entry.heroGap<0)}
  const effects=by(bins,key=>{
    const xs=rows.map(b=>total(subset.map(l=>b[l].cells[key])))
    const t=total(xs),d=xs.map(x=>rate(delta(x),n))
    return {pairs:t.hands,positive:t.positive,negative:t.negative,tied:t.tied,
      plus:rate(t.plus,n*N),minus:rate(t.minus,n*N),
      gains:rate(t.screenWon-t.v5Won,n*N),losses:rate(t.screenLost-t.v5Lost,n*N),
      positiveBlocks:d.filter(v=>v>0).length,negativeBlocks:d.filter(v=>v<0).length,
      ...blockMean(d,critical(N-1,.025))}
  })
  return {first,effects}
}
function aggregate(rows){
  const data={format:'selective-development-loss-1',parent:dev.evidenceHash,
    code:hashFile(import.meta.filename),
    scope:'Exploratory screen minus V5, development blocks 0..7, hands 201..500. No selection or promotion.',
    units:'Cell sums in chips (6 per BB). Effects are contributions per 100 hands over the entire panel window. Ordinary paired t intervals, 8 common deal blocks. Correlated panels.',
    definitions:'Positive/negative are signs of matched-hand differences. Gains/losses subtract arm-specific positive/negative net sums. Each cap clips each arm net separately before subtraction. Pot bands use the larger gross pot, in BB, lower bound inclusive up to the next threshold. Multiway is arm-specific. First change follows V5 to screen. Carried stacks can differ at hand 201.',
    rows,pooled:panel(rows,labels),panels:by(labels,k=>panel(rows,[k]))}
  return {...data,evidenceHash:sha(data)}
}
function validate(r){
  const {rows}=r
  check(rows.length===N&&equal(aggregate(rows),r),'changed aggregate or inputs')
  for(const [i,b] of rows.entries())for(const l of labels){
    const {first,entry,cells:c}=b[l],s=dev.scores.panels[l]
    check(first&&first.hand>=1&&first.hand<=500&&first.street==='pre'&&
      Number.isSafeInteger(entry.heroGap)&&(!entry.fullStackMatch||entry.heroGap===0),'divergence')
    check(equal(total(bands.map(t=>c['pot'+t])),c.raw)&&equal(total(windows.map(t=>c[t])),c.raw),
      'incomplete pot or time bands')
    for(const [key,x] of Object.entries(c)){
      check(Object.values(x).every(Number.isSafeInteger)&&x.hands===x.positive+x.negative+x.tied&&
        [x.positive,x.negative,x.tied,x.plus,-x.minus,x.screenWon,-x.screenLost,x.v5Won,-x.v5Lost].every(v=>v>=0)&&
        delta(x)===net(x,'screen')-net(x,'v5'),'inconsistent signed totals')
      if(key.startsWith('pot'))continue
      const n=({early:50,mid:100,late:150})[key]??300
      check(x.hands===n,'incorrect denominator')
      if(['raw','multi',...windows].includes(key)){
        const d=(key==='raw'?s.post:key==='multi'?s.postMulti:s.windows[key]).delta
        check(near(rate(delta(x),n),d.screen.diffs[i]-d.v5.diffs[i]),'unpaired parent amounts')
      }
    }
    for(const id of arms){
      for(const k of ['Won','Lost']){
        const f=id+k
        check(c.multi[f]+c.other[f]===c.raw[f]&&Math.abs(c.cap50[f])<=Math.abs(c.cap100[f])&&
          Math.abs(c.cap100[f])<=Math.abs(c.raw[f]),'multiway or cap mismatch')
      }
    }
  }
  for(const l of labels)for(const id of arms)for(const key of ['raw','multi']){
    const m=key==='raw'?'post':'postMulti'
    check(sum(rows.map(b=>net(b[l].cells[key],id)))===dev.scores.panels[l][m].arms[id].chips,'unmatched arm')
  }
  for(const [k,m] of [['raw','post'],['multi','postMulti']])
    for(const x of ['mean','se','lower','upper'])
      check(near(r.pooled.effects[k][x],dev.increments[m].screen[x]),'different parent estimate')
}
const [mode,folder,...extra]=process.argv.slice(2)
check(!extra.length&&(mode==='check'?!folder:['write','verify'].includes(mode)&&folder==='SelectiveDev1'),
  'check | write SelectiveDev1 | verify SelectiveDev1')
const r=mode==='check'?read(target):aggregate(reconstruct())
validate(r)
if(mode==='write')freeze(target,r)
check(sha(read(target))===sha(r),'different development diagnosis')
console.log('PASS selective development loss decomposition',r.evidenceHash)
