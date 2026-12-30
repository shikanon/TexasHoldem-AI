import {readFileSync,writeFileSync,readdirSync,lstatSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {Worker} from '../wepoker9_worker.mjs'
import {positionOf} from '../wepoker9_stats.mjs'
import {fit,parseModel,check,chips,validate} from './frequencies.mjs'

function read(file) {
  const stat=lstatSync(file)
  check(stat.isFile() && stat.size<=64*1024*1024,'expected a bounded local file')
  return readFileSync(file,'utf8')
}
function json(line) {
  try { return JSON.parse(line) } catch { throw Error('invalid JSON input') }
}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const seat=s=>chips(s) && s<9

// Use the referee to resolve street boundaries, all-in locks and capped
// calls. Give it a fabricated deck, never the recorded cards or results.
export function publicReplay(request) {
  const {profile,sb,bb,button,mode}=request
  check(request.op==='settle' && seat(button) && bb===6 && sb===3 &&
    ['wpk9-each-1bb','wpk9-each-1sb'].includes(profile) &&
    ['fixed100','flop_only','every_hand'].includes(mode),'unexpected room')
  check(Array.isArray(request.stack) && request.stack.length===9 && request.stack.every(chips) &&
    Array.isArray(request.actions) && request.actions.length<=2048,'invalid public replay')
  const active=new Set([0,1,2,3,4,5,6,7,8])
  const actions=request.actions.map(pair=>{
    check(Array.isArray(pair) && pair.length===2 && active.has(pair[0]) &&
      typeof pair[1]==='string' && /^(f|x|c|r[1-9][0-9]{0,9})$/.test(pair[1]),'unexpected move')
    if (pair[1]==='f') active.delete(pair[0])
    return [pair[0],pair[1]]
  })
  const n=request.board?.length
  check([0,6,8,10].includes(n),'invalid board length')
  const show=Array(9).fill(null)
  if (active.size>1) for (const s of active) {
    const rank='23456789T'[s]
    show[s]=rank+'d'+rank+'h'
  }
  return {op:'settle',profile,sb,bb,button,mode,rounding:'floor',allocation:'proportional',
    stack:[...request.stack],actions,board:'2c3c4c5c6c'.slice(0,n),show}
}

export async function synthetic({file,arm,panel}) {
  const {hash,data}=json(read(file))
  const plan=json(read(join(dirname(file),'plan.json')))
  check(digest(data)===hash && data.plan===digest(plan) && plan.config.history==='ledger' &&
    ['pilot','train'].includes(plan.config.phase),'require a verified pilot or training ledger')
  const results=data.panels[panel]?.results
  check(chips(panel) && results && typeof arm==='string' && Object.hasOwn(results,arm),'select one panel and arm')
  const rows=[],worker=new Worker()
  try {
    for (const {rot,ledger} of results[arm]) {
      check(seat(rot) && Array.isArray(ledger),'missing rotation or ledger')
      for (const [period,{request}] of ledger.entries()) {
        const replay=publicReplay(request)
        const r=await worker.request(replay)
        let live=9
        for (const {seat:s,street,pot,call,to_call,can_raise,action} of r.actions) {
          const id=(s+9-rot)%9
          // Physical seats rotate. Synthetic player 2 is the candidate,
          // deliberately excluded from learning an independent opponent.
          if (id!==2) rows.push({player:'p'+id,period,position:positionOf(s,replay.button),
            street,live,pot,call,to_call,can_raise,action})
          if (action==='f') live--
        }
      }
    }
  } finally { worker.close() }
  return rows
}

export function authorizedPublic({directory,authorized}) {
  check(authorized===true && typeof directory==='string' && directory.length>0 &&
    lstatSync(directory).isDirectory(),'explicit authorization and an input directory are required')
  const names=readdirSync(directory).filter(name=>/^[A-Za-z0-9_-]+\.jsonl$/.test(name)).sort()
  check(names.length,'no public JSONL files')
  const rows=[]
  for (const name of names) {
    for (const line of read(join(directory,name)).split('\n')) {
      if (!line.trim()) continue
      const row=json(line)
      validate(row)
      rows.push(row)
    }
  }
  return rows
}

export async function train(config) {
  const {source,out}=config
  check(source==='public' || source==='synthetic','choose public or synthetic')
  check(typeof out==='string' && out.endsWith('.json'),'expected an output JSON file')
  const rows=source==='synthetic'?await synthetic(config):authorizedPublic(config)
  const {model,report}=fit(rows)
  parseModel(model)
  const content=JSON.stringify(model)+'\n'
  writeFileSync(out,content,{mode:0o600,flag:'wx'})
  return {source,version:model.version,sha256:createHash('sha256').update(content).digest('hex'),...report}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await train(json(process.argv[2])),null,2))
