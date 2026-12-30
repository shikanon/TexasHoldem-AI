// Local frozen opponents, evaluated only from the current player's projection.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Worker, decisionInput } from '../wepoker9_worker.mjs'

const dataPath = filename => fileURLToPath(new URL('./data/' + filename, import.meta.url))
const cliPath = filename => fileURLToPath(new URL('../../.local/wpk9_external/' + filename, import.meta.url))
const sha256 = data => createHash('sha256').update(data).digest('hex')
const upstream = 'cce623385cd9bf05868a8c05e0715b678b62ad06'

function valid(a, {call,raise,min,max}) {
  if (a === 'x') return call === 0
  if (a === 'f' || a === 'c') return call > 0
  return /^r[1-9][0-9]*$/.test(a) && raise === true && Number(a.slice(1)) >= min && Number(a.slice(1)) <= max
}

function sample(actions,prob,u) {
  if (actions.length !== prob.length || !actions.length ||
      !prob.every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
      Math.abs(prob.reduce((s,x) => s+x,0)-1) > 1e-8) throw Error('invalid external distribution')
  // Use exactly the caller's stream, including on two versions of a paired deal.
  for (let i=0; i<actions.length; ++i) {
    if (u < prob[i]) return actions[i]
    u -= prob[i]
  }
  return actions[prob.findLastIndex(x => x > 0)]
}

function handClass(hole) {
  if (!/^(?:[23456789TJQKA][cdhs]){2}$/.test(hole) || hole.slice(0,2) === hole.slice(2)) {
    throw Error('invalid hole cards')
  }
  const ranks = '23456789TJQKA'
  const a = ranks.indexOf(hole[0]), b = ranks.indexOf(hole[2])
  const hi = Math.max(a,b), lo = Math.min(a,b)
  return hole[1] === hole[3] ? hi*13 + lo : lo*13 + hi
}

function lookup(table,q,legal,u,strict) {
  const shifted = q.stack.some(s => s !== 600)
  // Only reuse the 100 BB study with explicitly labelled stack projection.
  if ((strict && shifted) || q.stack.some(s => s < 300 || s > 1200)) return null
  const relative = seat => (seat-q.button+15)%9 // 0=UTG, 8=BB
  const key = q.actions.map(([s,a]) => relative(s)+a+'.').join('')
  const row = table.rows[key]
  if (!row) return null
  const [seat,actions,cdf] = row
  if (seat !== relative(q.seat) || !actions.every(a => valid(a,legal))) return null
  const k = handClass(q.hole)
  const width = actions.length-1
  if (cdf.length !== width*169) throw Error('invalid GTOpen row')
  const limits = [0,...cdf.slice(k*width,(k+1)*width),65535]
  const prob = actions.map((_,i) => (limits[i+1]-limits[i])/65535)
  return {action:sample(actions,prob,u),actions:actions.slice(),prob,method:table.method,
          actor:q.seat,infoset:key,hand_class:k,seen:true,approximate:true,stack_projection:shifted,
          training_iterations:table.iterations}
}

export function createExternal({strictStacks=false, timeoutMs=2800}={}) {
  const workers = new Map(), tables = new Map()
  let closed = false
  if (typeof strictStacks !== 'boolean') throw Error('invalid strictStacks')
  const identity = {strictStacks,gtopen:{}}
  for (const tree of ['narrow','wide']) {
    const path = dataPath(tree+'.json'), bytes = readFileSync(path)
    const {seed,iterations,rows,tree:version='narrow',solver_version:solver} = JSON.parse(bytes)
    const kind = 'cfr_'+tree
    const binary = cliPath(kind)
    if (!existsSync(binary)) throw Error('build OpenSpiel opponents with bash tools/wpk9_external/build.sh')
    identity[kind] = {path,sha256:sha256(bytes),binary,binary_sha256:sha256(readFileSync(binary)),
                      seed,iterations,rows,version,solver,ante:3,mode:'flop_only'}
    workers.set(kind,new Worker({binary,timeoutMs}))
  }
  for (const ante of [3,6]) for (const mode of ['flop_only','every_hand']) {
    const key = ante+'-'+mode, path = dataPath('gtopen-'+key+'.json')
    if (!existsSync(path)) {
      identity.gtopen[key] = {path,missing:true}
      continue
    }
    const bytes = readFileSync(path), table = JSON.parse(bytes)
    const {hash,config,iterations,rows} = table
    if (hash !== upstream || table.ante !== ante || table.pot !== 9+9*ante ||
        config.ante*6 !== ante || config.no_flop_no_drop !== (mode === 'flop_only') ||
        config.rake_pct !== 3 || config.rake_cap !== 3 || table.rake !== 'floor-chip-on-model-pot-v1' ||
        table.tree !== 'no-squeeze-no-cold4-v1' || !rows[''] || iterations <= 0 || !(table.leafRefreshes > 0)) throw Error('wrong GTOpen policy '+key)
    identity.gtopen[key] = {path,sha256:sha256(bytes),hash,iterations,rows:Object.keys(rows).length,
                            config,tree:table.tree,rake:table.rake,multiway:table.multiway}
    tables.set(key,table)
  }
  async function decide(kind, input, legal, u) {
    if (closed) throw Error('external worker closed')
    if (!Number.isFinite(u) || u < 0 || u >= 1) throw Error('expected u in [0,1)')
    const q = decisionInput(input)
    const ante = q.profile==='wpk9-each-1sb'?3:q.profile==='wpk9-each-1bb'?6:null
    if (kind === 'gtopen') {
      if (q.board || q.sb!==3 || q.bb!==6 || !ante || q.rounding!=='floor' || q.allocation!=='proportional') return null
      if (q.mode !== 'flop_only' && q.mode !== 'every_hand') return null
      const table = tables.get(ante+'-'+q.mode)
      if (!table) throw Error('GTOpen table missing for '+ante+'-'+q.mode)
      return lookup(table,q,legal,u,strictStacks)
    }
    if (!workers.has(kind)) throw Error('unknown external player')
    // request() rejects IPC faults. Only a true unseen row may use the
    // opponent's fallback; a dead binary must fail the match visibly.
    const r = await workers.get(kind).request(q)
    if (r.tree!==identity[kind].version || r.training_iterations!==identity[kind].iterations ||
        r.call!==legal.call || (legal.raise ? r.raise_to?.[0]!==legal.min || r.raise_to?.[1]!==legal.max : r.raise_to!==undefined) ||
        !r.actions.every(a => valid(a,legal))) throw Error('external betting state mismatch')
    return {...r,action:sample(r.actions,r.prob,u),out_of_room:ante!==3 || q.mode!=='flop_only',
            stack_projection:q.stack.some(s => s!==600)}
  }
  function close() {
    closed = true
    for (const w of workers.values()) w.close()
  }
  return {decide,close,identity}
}
