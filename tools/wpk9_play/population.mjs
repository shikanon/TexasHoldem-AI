// Only the finalist from the separate third round is eligible for promotion.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {available,selected,settings} from '../wpk9_pool/controller.mjs'

const labels={population:'memory',guarded:'river',calibrated:'river',envelope:'river',selector:'memory'}
export const populationStyle=k=>typeof k==='string'&&Object.hasOwn(labels,k)
export function populationModes(){
  if(!available())return null
  return Object.fromEntries(Object.entries(labels).map(([style,family])=>[style,selected(family)]))
}
export function populationSpec(style){
  if(!populationStyle(style)||!available())throw Error('unavailable practice variant')
  const id=selected(labels[style])
  const plan=settings(id)
  const digest=k=>createHash('sha256').update(readFileSync(new URL('../../versions/wpk9-v2/'+k,import.meta.url))).digest('hex')
  const fields=['pool1',id,plan.response,digest(plan.layer),
    digest('table/table.wpt'),digest('pool/selected.json')]
  if(style==='calibrated'||style==='envelope')fields.push('calibrated',digest('recall/calibrated.wpm'))
  if(style==='envelope')fields.push('envelope',digest('envelope/plan.json'))
  if(style==='selector')fields.push('selector',digest('selector/weights.json'),
    digest('models/t7pd.wpk'),digest('history/history.wph'))
  return {id,model:digest(plan.model),policy:fields.join('-')}
}
