// Lock the selection rule before running the two table pilots. Eligibility
// of the extra preflop pass depends entirely on the synthetic development
// lineups, never on the calibrated examiners or on any official score.
import {join} from 'node:path'
import {root,hashFile,read,check,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {assets} from './controller.mjs'
const version=join(root,'versions/wpk9-v2')
export const design=Object.freeze({
  format:'wpk2-combined-design-1',
  base:'field',preflop:'full',weight:850,balanced:['sweep','transfer'],
  // Static, preflop with anonymous context, and blind with zero past counts.
  includeWhen:['sweepMeanPositive','transferLowerPositive','beatsBlindOnTransfer',
    'noClearRegressionOnPeerTables','noDecisionFailures'],
  tests:{plain:1632789377,heads:1632789471},blocks:320,comparisons:36
})
const path=key=>join(version,'table',key+'.json')
function summary(key){
  const v=read(path(key)),c=v.config
  check(v.name===key&&v.replayed===v.verified&&c.rotations===9&&c.hands===100&&
    c.blocks===(key==='sweep'?20:40)&&c.baseline==='static'&&v.panels.length===5,'different pilot')
  const t=critical(c.blocks-1,.025)
  function contrast(baseline,ps=v.panels){
    const diffs=Array.from({length:c.blocks},(_,j)=>sum(ps.map(p=>{
      const s=p.scores[j]
      return (sum(s.context)-sum(s[baseline]))/(6*c.rotations)
    }))/ps.length)
    return blockMean(diffs,t)
  }
  const peers=v.panels.filter(p=>p.label===(key==='sweep'?'Peers':'Network'))
  check(peers.length===1,'missing network opponents')
  return {evidence:hashFile(path(key)),vsBase:contrast('static'),vsBlind:contrast('blind'),
    network:contrast('static',peers),clean:v.panels.every(p=>['static','blind','context'].every(k=>{
      const a=p.arms[k]
      return a.complete&&a.search.timeouts===0&&!a.search.limited&&!a.search.fallbacks&&a.latencyMs.max<3000
    }))}
}
export function select(){
  const sweep=summary('sweep'),transfer=summary('transfer')
  const gates={sweepMeanPositive:sweep.vsBase.mean>0,transferLowerPositive:transfer.vsBase.lower>0,
    beatsBlindOnTransfer:transfer.vsBlind.mean>0,noClearRegressionOnPeerTables:
      sweep.network.upper>=0&&transfer.network.upper>=0,
    noDecisionFailures:sweep.clean&&transfer.clean}
  check(Object.keys(gates).join()===design.includeWhen.join(),'unplanned preflop criterion')
  const mode=Object.values(gates).every(Boolean)?design.preflop:design.base
  return {format:'wpk2-combined-1',...assets(mode),sweep,transfer,gates}
}
