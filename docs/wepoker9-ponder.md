# WPK9 在对手思考期间提前计算

[预计算器](../tools/wepoker9_ponder.mjs)供本地满九人 Trainer 按需启用。上家行动前，后台串行计算几个可能轮到本席的局面。上家出手后只使用已经算完且完全匹配的结果。其他情况当场重算，前台不会等后台完成。预计算旨在缩短等待时间，未改变求解预算和动作选择规则。

## 复现

用 Node 24 从仓库根目录运行。[演示](../tools/wepoker9_ponder_demo.mjs)固定两处合成局面，分别为满桌翻前和九人翻牌。上家使用 Trainer 自带规则做决策。第三个参数只在演示里模拟思考时间，传 0 可观察立即中断和前台重算。下方回归测试还会用同种子直接求解，逐字段比较结果。

```sh
export TRAINER_DIR=/Users/bytedance/Documents/TexasHoldem-Trainer
make -j1 build/wepoker9
nice -n 15 node tools/wepoker9_ponder_demo.mjs "$TRAINER_DIR" 200
nice -n 15 node tools/wepoker9_ponder_demo.mjs "$TRAINER_DIR" 0
nice -n 15 node tests/wepoker9_ponder.mjs "$TRAINER_DIR"
```

演示的前台耗时从上家动作已落地、本席开始生成请求算到本席完成动作。后台工作同样消耗 CPU。两处局面、16 迭代和合成思考时长只能验证流程，无法推断实际命中率、长尾延迟或收益。训练联盟维持串行运行，不加模拟等待。

## 接入已有 Trainer

为每桌创建一个 `Ponder`，每手重新调用 `openTrainerHand`。本席由牌局开始时的成员 ID 和物理座位绑定，`observer` 填物理座位。即使宿主包装了 `act` 来更新其内部状态，`preview` 也要单独传 Trainer 原生的纯函数 `act`。

```js
const p = new Ponder({maxBranches:3,ttlMs:6000})
const hand = openTrainerHand({...args,observer:hero,preview:act})
const params = {seed:101,iterations:16,budget_ms:900,continuation:'multiway'}
try {
  // 在上家开始思考时启动。此处假设上家行动后同一街轮到本席。
  p.start(hand,params)
  hand.play(await nextOpponentAction())
  const q = hand.decide(params)
  const reply = await p.decide(hand,q)
  hand.apply(q,reply)
} finally {
  p.close()
}
```

完整对局中，每次对手开始行动时调用 `start`，它立即返回计划分支数。轮到本席才调用 `decide`。手牌中断、转桌或新开一手前调用 `cancel()`，离桌时调用 `close()`。每次 `start` 也会主动清理上一次任务。换人时重建牌局对象。适配器拒绝本手成员顺序变化和观察者以外的私牌决策。

## 预测范围与失效条件

- 只预演下一个动作后、同一街轮到本席的情况。面对下注先试弃牌和跟注，免费时先试过牌。若可加注，再试翻前加到当前注额三倍或翻后跟齐再加半池，以及最小加注。金额会限制在合法区间内并去重。未使用对手历史拟合预测顺序。
- [Trainer 桥接](../tools/wepoker9_trainer.mjs)用公开下注状态预演，剔除游戏日志、身份、底牌和牌堆。向 [Worker](../tools/wepoker9_worker.mjs) 投影时只加入已发公共牌、本席自己的两张牌与求解参数。不会读取下一街发牌或其他玩家的手牌。
- 只接受同一局对象、同一行动者和同一动作历史。逐项比较盲注、前注档、费用规则、按钮、初始筹码、公共牌、底牌、种子、迭代、预算、续局模式、毛池、跟注额及加注边界。可执行文件的设备号、文件号、大小或时间戳变化也会使缓存失效。消费一次就清空，落子时再验当前请求、金额及动作合法性。
- 截断搜索、预算不足、进程错误和超时结果不会缓存。完整运行后因访问数不足采用的配对模拟保留原有 `fallback` 标识。预计算命中与采用搜索策略是两个独立指标。
- 每桌只允许一个后台请求在执行。后台子进程在收到首条指令前降至低优先级，设置失败即放弃后台工作。默认最多 3 路，允许 1–4 路，每条回复的 JSON 不超过 64 KiB。窗口默认 6 秒，最长 9 秒。任务结束后销毁后台进程，结果只在本机本次窗口保留。前台有独立进程，默认 2,800 ms 监护，不能覆盖宿主进程被操作系统停调的时间。
- `p.stats` 给出累计窗口数、提交数、完成数、丢弃数、中断数、过期数、后台超时数、命中和未命中次数，以及当前运行和缓存状态。中断表示放弃一条尚在计算的分支，另一条已完成的分支仍可能命中。统计不含身份和底牌。
