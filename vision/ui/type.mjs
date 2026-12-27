// Public calibration sheet. It is independent of the server, game and seat.
export const glyphs = [...new Set('0123456789,.-+·–/ABCDEFGHIJKLMNOPQRSTUVWXYZ第手前注翻牌转河底池小盲跟过加至全下弃行动中待我秒轮到你本结束取消德州人赢暂无离线已开局试验桌筹码常规仅限模拟每收固免上封费后付按额不足抽初始训练主号座位陪练试预备可用大席（）') ]
export const deck = [...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(r=>r+s))
export const symbolX = i=>24+48*(i%28)
export const symbolY = i=>20+42*Math.floor(i/28)
export const cardX = i=>50+76*(i%13)
export const cardY = i=>300+96*Math.floor(i/13)
export const feeText={native:'模拟免收',flop_only:'翻牌后抽',every_hand:'每手抽',fixed100:'固收100'}
