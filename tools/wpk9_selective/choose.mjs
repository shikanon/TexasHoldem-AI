// Predeclared development criterion. This interface cannot see payoffs,
// held-out play, individual styles, timings or the hero's hole cards.
import {join,resolve} from 'node:path'
import {root,read,check,sha,freeze,hashFile} from '../wpk9/config.mjs'

export function choose(board){
  const ids=['screen','roles'],{v5,v6}=board
  for(const id of [...ids,'v5','v6'])for(const key of ['post','stable'])
    check(Number.isSafeInteger(board[id]?.[key])&&board[id][key]>=0,'missing action count')
  const feasible=ids.filter(k=>2*board[k].stable<=v5.stable&&board[k].post>v6.post)
  // Ties prefer less activity on stationary tables, then the simpler screen.
  feasible.sort((a,b)=>board[b].post-board[a].post||board[a].stable-board[b].stable)
  // If both fail the budget, test the less aggressive rule as a diagnostic
  // only. Do not relax the budget or tune on exam results.
  return {mode:feasible[0]??'roles',eligible:feasible.length>0}
}

export function derive(dev){
  const {mode,eligible}=choose(dev.scoreBoard)
  return {format:'wpk9-selective-v7',mode,eligible,source:'FocusExam1',blocks:8,
    development:sha(dev),selection:hashFile(import.meta.filename),
    calibration:hashFile(join(root,'tools/wpk9_focus/model.json')),
    layers:hashFile(join(import.meta.dirname,'layers.mjs'))}
}

if(resolve(process.argv[1]??'')===import.meta.filename){
  const [op,...extra]=process.argv.slice(2)
  check(!extra.length&&['write','check'].includes(op),'write | check')
  const dest=join(import.meta.dirname,'model.json')
  const model=derive(read(join(root,'reports/wpk9-selective-ablation.json')))
  if(op==='write')freeze(dest,model)
  check(sha(model)===sha(read(dest)),'model drift')
  console.log('PASS V7 development choice',model.mode,model.eligible,sha(model))
}
