// Two scripted decision points, synthetic cards. Delay only emulates the
// opponent's think time. The production host should never delay a decision.
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { openTrainerHand } from './wepoker9_trainer.mjs'
import { Ponder } from './wepoker9_ponder.mjs'

const wait = Number(process.argv[3] ?? 200)
if (!process.argv[2] || !Number.isInteger(wait) || wait<0 || wait>9000)
  throw Error('用法为 node tools/wepoker9_ponder_demo.mjs TRAINER_DIR [0–9000 毫秒]')
const trainer = pathToFileURL(resolve(process.argv[2])+'/')
const { begin } = await import(new URL('server/friends/hand.ts',trainer))
const { defaults } = await import(new URL('src/friends/model.ts',trainer))
const { act, legal } = await import(new URL('src/play/engine.ts',trainer))
const { ruleAction } = await import(new URL('src/play/rules.ts',trainer))
const cfg = {...defaults,mode:'holdem',capacity:9,blind:6,ante:3,twice:false,straddle:false}
const fees = {mode:'flop_only',rounding:'floor',allocation:'proportional'}
const members = Array.from({length:9},(_,seat)=>({id:40+seat,seat}))
const cards = ['7c2d','AsAh','6s3h','KsKh','8d8s','4h5h','5d5s','6c6h','7d7s']
const params = {seed:101,iterations:16,budget_ms:900,continuation:'multiway'}
const p = new Ponder()
try {
  for (const [index, hero] of [3,1].entries()) {
    let {game} = begin(cfg,members.map(({id})=>({id,stack:600})),index+1,6)
    game.seats.forEach((s,i)=>{ s.hole = cards[i].match(/../g) })
    game.board = '4c9sTdJcQd'.match(/../g)
    const hand = openTrainerHand({game,cfg,members,fees,legal,observer:hero,preview:act,
      act:(g,m)=>(game=act(g,m))})
    if (index) {
      for (let i=0;i<8;i++) hand.play('c')
      hand.play('x')
    }
    const before = p.stats
    const n = p.start(hand,params)
    if (wait) await delay(wait)
    const move = ruleAction(game,()=>0.5)
    const action = move.type==='raise' ? 'r'+move.to : move.type==='fold' ? 'f' : hand.legal().call ? 'c' : 'x'
    hand.play(action)
    const t = performance.now()
    const q = hand.decide(params)
    const reply = await p.decide(hand,q)
    if (reply.actor!==hero) throw Error('引擎未完成决策 '+reply.fallback)
    hand.apply(q,reply)
    const elapsed = (performance.now()-t).toFixed(3)
    console.log((index ? '九人翻牌' : '满桌翻前')+' · 计划 '+n+' 路 · 对手 '+action+' · '+
      (p.stats.hits>before.hits ? '命中' : '前台求解')+' · 本席 '+reply.action+' · 前台 '+elapsed+' ms')
  }
  console.log('模拟对手思考 '+wait+' ms · 命中 '+p.stats.hits+' · 未命中 '+p.stats.misses+
    ' · 中断计算 '+p.stats.cancelled+' · 仅演示两处决策')
} finally {
  p.close()
}
