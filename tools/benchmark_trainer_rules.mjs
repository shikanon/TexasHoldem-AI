// Local, reproducible opponent comparison. Run from TexasHoldem-AI.
// node tools/benchmark_trainer_rules.mjs .local/trainer-rules
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, createWriteStream } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const trainer = resolve('../TexasHoldem-Trainer')
const vite = createRequire(join(trainer,'package.json')).resolve('vite')
const { createServer } = await import(pathToFileURL(vite))
const server = await createServer({ root: trainer, configFile:false, envFile:false,
  server:{middlewareMode:true,hmr:false,watch:null}, optimizeDeps:{noDiscovery:true}})
const { act, deal, cashDefault } = await server.ssrLoadModule('/src/play/engine.ts')
const { hu100Move, hu100Request } = await server.ssrLoadModule('/src/play/hu100.ts')
const { ruleAction } = await server.ssrLoadModule('/src/play/rules.ts')
const { deck } = await server.ssrLoadModule('/src/poker.ts')
await server.close()
const dir = process.argv[2]
assert(dir,'provide a new output directory')
const N = 5000, seed = 261226161, styles = ['tight','loose','aggressive']
const files = ['build/hu','.local/models/river-compact.onnx','tools/benchmark_trainer_rules.mjs',
  ...['poker.ts','play/engine.ts','play/rules.ts','play/decision.ts','play/hu100.ts','play/tournament.ts']
    .map(f=>'../TexasHoldem-Trainer/src/'+f)]
function hashes() {
  return Object.fromEntries(files.map(f=>[f,createHash('sha256').update(readFileSync(f)).digest('hex')]))
}
const plan = {n_deals:N, seed, styles, mode:'base', blind:100, depth:100, table:'HU100', digests:hashes()}
mkdirSync(dir)
writeFileSync(join(dir,'plan.json'),JSON.stringify(plan,null,2)+'\n')
function stream(label) {
  let b, counter=0, offset=32
  return () => {
    if(offset === 32) {
      b = createHash('sha256').update(seed+'/'+label+'/'+counter++).digest()
      offset = 0
    }
    const value = b.readUInt32LE(offset)
    offset += 4
    return value / 4294967296
  }
}
function boardFor(i) {
  const cards = deck(), rng = stream('dealer/'+i)
  for(let k=51;k>=43;k--) {
    const j=Math.floor(rng()*(k+1))
    ;[cards[k],cards[j]]=[cards[j],cards[k]]
  }
  return cards.slice(-9)
}
const boards=Array.from({length:N},(_,i)=>boardFor(i))
async function match(style,index) {
  const out = createWriteStream(join(dir,style+'.jsonl'),{flags:'wx'})
  const p = spawn(resolve('build/hu'),['opponent','--mode','base','--limit-ms','2550','--seed',String(seed+100+index)],{stdio:['pipe','pipe','inherit']})
  const closed=once(p,'close')
  const line = createInterface({input:p.stdout})[Symbol.asyncIterator]()
  let decisions=0
  try {
    for (let i=0;i<N;i++) {
      const cards=boards[i], hands=[]
      for(const ai of [0,1]) {
        const random=stream('rules/'+style+'/'+i+'/'+ai)
        const game=deal({...cashDefault,players:2,hero:1-ai,depth:100,blind:100,style,hu100:'base',pot:0})
        game.id='test-'+style+'-'+i+'-'+ai
        game.board=cards.slice(4)
        game.seats[0].hole=cards.slice(0,2)
        game.seats[1].hole=cards.slice(2,4)
        let g=game, count=0
        while(!g.record) {
          if(g.actor!==ai) {
            g=act(g,ruleAction(g,random))
          } else {
            const {mode,...q}=hu100Request(g)
            assert.equal(mode,'base')
            p.stdin.write(JSON.stringify(q)+'\n')
            const result=JSON.parse((await line.next()).value)
            assert.equal(result.id,g.id)
            assert.equal(result.event,g.huActions.length)
            assert.equal(result.source,'river_v3')
            assert.equal(result.status,'not_requested')
            g=act(g,hu100Move(g,result.action))
            decisions++; count++
          }
        }
        const net=Math.round(g.seats[ai].stack*100)-10000
        assert.equal(Math.round(g.seats[1-ai].stack*100)+net,10000)
        assert.equal(net+Math.round(g.record.net*100),0)
        hands.push({ai,net,decisions:count,actions:g.huActions})
      }
      if(!out.write(JSON.stringify({i,cards,hands})+'\n')) await once(out,'drain')
      if((i+1)%1000===0) console.log(style,i+1,'deals')
    }
  } finally {
    p.stdin.end()
    out.end()
    await Promise.all([once(out,'finish'),closed])
  }
  assert.equal(p.exitCode,0)
  console.log(style,decisions,'decisions')
}
await Promise.all(styles.map(match))
assert.deepEqual(plan.digests,hashes())
writeFileSync(join(dir,'complete.json'),JSON.stringify(plan,null,2)+'\n')
