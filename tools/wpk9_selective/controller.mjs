// Production entry point. No model selection, table truth or exam data here.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {developmentSeat} from './layers.mjs'

const load=k=>readFileSync(new URL(k,import.meta.url))
const digest=k=>createHash('sha256').update(load(k)).digest('hex')
const model=Object.freeze(JSON.parse(load('./model.json')))
if(model.format!=='wpk9-selective-v7'||!['screen','roles'].includes(model.mode)||
   typeof model.eligible!=='boolean'||model.source!=='FocusExam1'||model.blocks!==8||
   !/^[a-f0-9]{64}$/.test(model.development)||!/^[a-f0-9]{64}$/.test(model.selection)||
   model.layers!==digest('./layers.mjs')||model.calibration!==digest('../wpk9_focus/model.json'))
  throw Error('Selective: invalid policy or reference distribution')

export function selectiveSeat(seat){
  return developmentSeat(seat,model.mode)
}
