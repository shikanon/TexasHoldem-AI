// Node 24. Read-only Trainer integration with in-memory session storage.
// All players, hands and balances are synthetic. No account or private-card
// data is included in the diagnostics.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openTrainerHand } from './wepoker9_trainer.mjs'
import { SessionStore } from './wepoker9_session.mjs'
import { Worker } from './wepoker9_worker.mjs'

if (!process.argv[2]) throw Error('用法为 node tools/wepoker9_demo.mjs TRAINER_DIR')
const trainer = pathToFileURL(resolve(process.argv[2]) + '/')
const { begin } = await import(new URL('server/friends/hand.ts',trainer))
const { act, legal } = await import(new URL('src/play/engine.ts',trainer))
const { defaults } = await import(new URL('src/friends/model.ts',trainer))

function check(ok, message) {
  if (!ok) throw Error(message)
}
const sum = xs => xs.reduce((a,b) => a+b,0)
const signed = x => (x>0 ? '+' : '') + x
const hero = 6
const cfg = {...defaults,mode:'holdem',blind:6,ante:3,capacity:9,straddle:false,twice:false}
const fees = {mode:'fixed100',rounding:'floor',allocation:'proportional'}
const members = Array.from({length:9}, (_,seat) => ({seat,id:20+3*seat}))
const players = members.map(({seat}) => ({seat,user_id:'demo-user-'+(100+7*seat)}))
const opening = players.map(({seat}) => seat===hero ? 1800 : 1200)
let stack = opening.slice()

function start(sequence) {
  const sb = 2+sequence
  const order = [...members.slice(sb), ...members.slice(0,sb)]
  const lineup = order.map(({id,seat}) => ({id,stack:stack[seat]}))
  const {game} = begin(cfg,lineup,sequence,cfg.blind)
  // Replace the full deal before the first action. There is no second run.
  const hands = ['3s3h','AsAh','QsQh','4s4h','8s8h','6s6h','TsTh','JdJh','KdKh']
  const boards = ['2c5d7h9sJc','2d5c7s9dJs','AcAd2s5h9c']
  game.seats.forEach((s,i) => { s.hole = hands[i].match(/../g) })
  game.board = boards[sequence-1].match(/../g)
  check(new Set([...game.board,...game.seats.flatMap(s=>s.hole)]).size===23,'合成发牌有冲突')
  const hand = openTrainerHand({game,cfg,members,fees,act,legal})
  // BTN raises to 12, SB folds, BB calls. Check down to BTN on the river.
  for (const a of [...Array(6).fill('f'),'r12','f','c','x','x','x','x','x']) hand.play(a)
  return {hand,button:order[8].seat}
}

const worker = new Worker()
const db = new SessionStore(':memory:')
try {
  let collected = 0, total = 0
  console.log('微扑克九人桌 · 合成牌演示 · 3/6(3) · 毛池满 100 固抽 100')
  for (let sequence=1; sequence<=3; sequence++) {
    const {hand,button} = start(sequence)
    const amount = sequence < 3 ? 21+sequence : stack[button]-cfg.ante-12
    hand.play('r'+amount)
    if (sequence<3) {
      hand.play('c')
    } else {
      const q = hand.decide({budget_ms:500,iterations:2,seed:711})
      const limits = hand.legal()
      check(q.seat===hero && limits.call===amount && !limits.raise,'河牌全下条件不符')
      const reply = await worker.decide(q,limits)
      check(Number.isFinite(reply.call_minus_fold) && reply.action==='c' && reply.call_minus_fold>0,
        '未完成河牌跟注价值枚举')
      hand.apply(q,reply)
      console.log('第 3 手河牌 · 对手全下 '+amount+' · AI 跟注 · 跟注相对弃牌的估计增益 '+
        signed(Number(reply.call_minus_fold.toFixed(2)))+' 筹码')
    }
    const receipt = await db.commit(worker,{source:'demo',session_id:'demo',
      hand_id:String(sequence),sequence,hero,players,request:hand.settle()})
    const next = hand.balances(receipt)
    const gross = 54+2*amount
    check(receipt.pot===gross && receipt.fee===(gross<100 ? 0:100),'收费与预期不符')
    const change = receipt.total_net[hero]
    check(change===next[hero]-stack[hero],'本席净额不平')
    console.log('第 '+sequence+' 手 · 毛池 '+gross+' · 实收 '+receipt.fee+
      ' · 可派 '+sum(receipt.won)+' · 本席净额 '+signed(change)+
      ' · 余额 '+stack[hero]+' → '+next[hero])
    total += change
    collected += receipt.fee
    stack = next
  }
  check(sum(opening)===sum(stack)+collected && stack[hero]===opening[hero]+total,'跨手筹码不平')
  // One opponent rotated through BB, SB and BTN. Read committed opportunities
  // without disclosing identity or inferring a tendency from so few trials.
  const stats = db.profile({source:'demo',observer:players[hero].user_id,
    user_id:players[4].user_id,rule:db.receipt('demo','demo','3').rule})
  const vpip = stats.find(r => r.metric==='vpip')
  const pfr = stats.find(r => r.metric==='pfr')
  check(vpip?.opportunities===3 && vpip.hits===2 && pfr?.opportunities===3 && pfr.hits===1,
    '对手跨位置统计不符')
  console.log('同一对手轮转大盲、小盲和按钮 · 自愿入池 2/3 · 翻前加注 1/3 · 仅记录样本')
  console.log('三手对账通过 · 全桌费用 '+collected+' · 本席合计 '+signed(total)+
    ' 筹码 · 仅验证流程，不代表长期收益')
} finally {
  worker.close()
  db.close()
}
