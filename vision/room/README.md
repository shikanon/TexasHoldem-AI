# 本机九人训练房与独立评分

本目录只供合成筹码测试。运行时从指定的 TexasHoldem-Trainer 源目录读取真实 `Room`、发牌、下注、摊牌和陪练规则。Node 24 通过临时加载钩子在内存中转换含参数属性的 `room.ts`，不改 Trainer 文件，不写房间数据库。测试时出现 `stripTypeScriptTypes` 实验功能提示属于正常现象。

## 运行小测

在 AI 工作树准备好现有的 `build/wepoker9` 和 `build/wepoker9_replay`，用 Node 24 运行。也可通过首个参数指定 Trainer 绝对路径。

```sh
export TRAINER_DIR="$HOME/Documents/TexasHoldem-Trainer"
nice -n 18 node tests/vision-room.mjs
nice -n 18 node tests/vision-room-score.mjs
```

这两组测试覆盖原生房、六种收费组合、九个主角位置、五类陪练、盲注退款、短全下与再加注权、边池、固抽 99/100/101、弱信息隔离、保险回执、跨手余额、评分和配对。它们不启动浏览器，不代表通过视觉或持续对局验收。

## 权限与生命周期

- `createTable({trainerDir, seed, hero, ante, mode, lineup, depthBB})` 返回测试服务端对象，默认种子 17、主角 0、前注 3、原生房、原生陪练、100 BB。主角为物理席号 0–8，Trainer 会员 ID 与席号单独映射。每桌随机六位房号仅供 Trainer 显示与核对，外层会话凭证由 [host](../server.mjs) 管理。
- `await table.start()` 显式开一手。第一手庄家为 8，之后逐席轮换。每次验证九席均就位，按席核算筹码。只有出题器能推进下一手。不自动调用时钟，不自动切场。
- `table.view()` 返回独立副本，只供 Trainer 原生界面渲染。屏幕代理只拿截图。新一帧确认后，由宿主调用 `await table.bot()` 推进一名陪练，或接收来自页面的 `await table.play({op:'play',code,turn,move})`。后者要求轮到主角、房号和回合匹配、未超时、金额合法。过牌和跟注均用 `{type:'call'}`，加注用本街累计目标 `{type:'raise',to:87}`。并发、重复和过期命令拒绝。
- `await table.timeout()` 仅供宿主模拟主角超时，调用原生 `tick()` 过牌或弃牌，记录来源。下一手若主角被标离桌，先走原生 `back`。失败或拒绝本身不触发自动下注。
- `table.truth()` 和 `table.receipt()` 只供独立评分器与直接参照臂使用。浏览器、截图读取、策略与输入进程都不应持有服务端对象、牌序种子、牌例脚本或评分器。评分器的单向写入方法没有返回值。对象边界由宿主隔离，单独导入这个模块不会创建系统沙箱。
- `table.close()` 放在 `finally` 内，关闭专用 C++ 工作进程。最后一手的收据要在下一手开始或关闭前读取。

## 牌局与账本

全员各付前注 3 或 6，大小盲 3/6，常规 52 张无限注，单次发牌，关闭抓盲与额外奖惩。

| mode | 整手收费 |
| --- | --- |
| native | Trainer 原生零收费，仅计 UI 操作，`ui_only=true` |
| flop_only | 见翻牌收 3%，向下取整，封顶 18，翻前全下发出公共牌也计入 |
| every_hand | 每手收 3%，向下取整，封顶 18 |
| fixed100 | 退回未跟注筹码后总池至少 100 才收一次 100 |

收费桌先在未发布的 `Room.copy()` 上取得原生毛派彩，交 C++ 独立重放公开动作并结算，按比例在各池分摊手续费。逐席核对投入、返还后底池、资格、毛派彩和净额后用净余额替换待发布结果。任何差异都阻断该转换。首手每席至少能支付当手强制注。其后只在余额低于下一手该席强制注时，由测试服务端通过原生 `rebuy` 补到 `depthBB × 6`。普通输赢跨手保留。代码逐席校验以下关系。

```text
opening[i] = 上手 next_stack[i] + 本手 topups[i]
net[i] = won[i] - paid[i]
next_stack[i] = opening[i] + net[i]
sum(net) + fee = 0
```

`lineup` 可选 `native`、`mix`、`nit`、`station`、`maniac`、`fit_or_fold`、`reg`。收费桌的画像陪练以自己的 `decisionView` 和 C++ blueprint 为基础，复用 [populationAction](../../tools/wepoker9_population.mjs)。原生零收费桌的画像使用 prior 和 flop_only 代理，不得计入 WPK 收益。洗牌与陪练动作使用独立随机流，按牌序种子、手号、物理席、街和本街第几次动作区分。测试配对时使用独立于牌序的策略种子。

`initialStacks` 可指定九席首手余额，`fixtures` 按手指定合成牌例。以下例子让 0 号席在小盲位面对开池，跟注价为 15，合法加注到 30–597。脚本中的动作前缀不包括强制注，`r18` 表示加至 18。

```js
const fixtures = [{
  holes: {0:'AsAh'},
  script: [[2,'r18'],[3,'f'],[4,'f'],[5,'f'],[6,'f'],[7,'f'],[8,'f']]
}]
```

可固定完整五张 `board`。脚本按所有公开动作的前缀长度索引，只替陪练执行，主角动作仍由主角产生。指定牌例与自定义初始余额会标记定向样本，收益率留空。

收费桌可附单独的 `insurance: {quotes, settlements}`，复用[现有保险回放](../../tools/wepoker9_insurance.mjs)。只有报价明确且保额精确匹配才买，1–2 outs 满保，3–4 半保，0 或至少 5 不买。保险使用独立合成钱包，不动桌上筹码。无报价时单列未计保险，已买未支付时保留未知净额并阻止下一手。这里验证保险回放与结算，未实现保险弹窗或下单。

## 评分与配对

`new Scorer({hero})` 由宿主持有。每次截图前调用 `mark(table.truth())`，按手号与完整行动前缀长度登记主角行动机会。同一轮的复核或加注编辑只计一次。即使截图失败、未返回识别结果或该手中断，机会仍计入分母。`observe(truth,{frame,actions})` 自动补登记，并比对逐字段与完整行动前缀。已弃牌席的不可见下注可填 `null`。这两个方法都不向屏幕代理返回真值或建议。

每手完成后用 `record(receipt,intents)` 对账。每条意图至少有 `{index,action,source,latencyMs}`，其中 index 是该动作前的完整前缀长度。额外保留 `engine_sha256` 和 `options` 用于核对策略。重复、错轮、错金额、缺帧和服务端超时均单列。只有最后一帧一致且与原生已接受动作一一对应的意图计入 verified。

`summary()` 的 opportunities 合并采帧前登记和收据中的主角行动机会。observedOpportunities 是至少返回一次识别帧的机会数，包含误读。observedRate 为二者之比。coverage 为 verified 除以 opportunities。decisions 保留已结手收据中的主角行动数。帧和手级准确率只以实际评分的帧与手为分母。全桌 fee 已计入净额，topups 不计收益。heroTotal 为有结算凭据时计入保险的钱包总净额，无报价时沿用桌面净额并令 heroInsurance 为空。没有可靠账本时净额留空。

`results()` 返回 `{summary,hands}`。每手只保留合成账本、动作和白名单意图。核心字段有手号 hand、实验配置摘要 block、牌序摘要 cards、opening/topups、actions/sources、paid/won/net/next_stack、hero_net/hero_total、fee、insurance，收费桌另有 pots/returned/events。该模块不写文件，不保存牌面截图、实际手牌或聊天。

`direct(cfg,{hands,options,engineOptions})` 在另一个独立训练房向真实 Tracker 提供主角可见状态和完整公开行动历史，用 Engine 决策。同步回调 `options({hand,actions})` 返回 `{seed,iterations,budget_ms,continuation}`，actions 为数组。直接臂评分只反映参照投影自洽性，不能当作视觉准确率。引擎异常导致该臂失败，不能改写成自动弃牌。

`compareRuns(reference,candidate,{reference:directMeta,candidate:visionMeta})` 按整块核验手数、牌序、位置、阵容、初始余额、规则和账本。两臂各自在启动前由宿主读取 `{policy,engine_sha256,libraryHashes,trainer}`。policy 为 `{seed,iterations,budget_ms,continuation}`，其余字段分别为引擎内容摘要、按加载顺序排列的策略库内容摘要数组和 Trainer 源摘要，均用 SHA-256，无策略库时传空数组。校验只在宿主进行，不需要给浏览器传文件路径、摘要或任何额外权限。

首次行动分歧后双方继续按各自余额独立演化。每一臂的后续意图仍须按各自的手号与前缀长度符合[预定求解参数](../options.mjs)。每手核对物理牌序和相同规则，比较整块候选减参照的净收益。缺手、保险挂账或版本不一致不输出可比差值。旧式两参数调用仍可验证未分叉、无策略库、逐次有相同求解参数与引擎摘要的完整轨迹，其他缺证据情况标记 `frozenVerified=false`。单一短块只能排查实现偏差，正式收益判断还需要独立牌序块、位置轮换和单独的视觉验收。

## 离线统计

[aggregate(blocks)](../eval/aggregate.mjs) 只读取已有报告，不开房。用 `node tests/vision-aggregate.mjs` 验证。输入每行包含 mode、ante、hero、lineup、requested、summary、comparison、complete、split、seed 和 profile。直接传入宿主的整份报告也可以。

- `overall` 与固定六档 `panels` 汇总按实际次数加权的识别、覆盖、超时、失败和缺失数量。缺少机会登记的旧报告沿用 decisions 分母，在 legacyOpportunityBlocks 单列，无法恢复的 observedRate 留空。延迟只合并计数与最大值，不能用各块 p95 的平均值代替全部动作的 p95。
- `economics.knownHeroNet` 和 `knownDelta` 仅描述有凭据的已知部分，缺块、策略未核实、重复轮换、账本断裂或交叉使用留出种子时不提供完整实验的配对差值和区间。原生桌与定向牌例不进入经济性统计。保险另看 `heroTotalDelta`，下列区间针对已扣费桌面净额。
- 每档 `groups` 分开处理数据切分、策略、对手、长度以及报告中提供的运行条件。同一 seed 的座位轮换合并为一个独立样本。缺少所需配对、证据不足、版本漂移或重复轮换时，查看 `blocked` 和全局 `issues`。策略库未提供内容摘要时也无法验证冻结策略。分析前需按预先计划的全部场次输入报告，未启动或丢失的场次也应提供 `complete=false` 的占位记录。
- `pairedBb100` 使用 [Arena](../../docs/wepoker9-rating.md) 的整块 t 估计。全组按至少六档、均值和 ES5 的上下两个方向做 Bonferroni 校正。正的净额差表示视觉臂较高。至少 20 个独立种子后，`worst5DeltaBb100` 为按种子平均后最差 5% 的配对差值均值。另有完整 100 手窗口的两臂 ES5，按损失记 BB，正的 `pairedEs5BB` 表示视觉臂损失较高。至少 40 个独立种子才计算 ES5 差值的整块留一标准误。长于 100 手的汇总报告不足以重建各个 100 手窗口，ES5 留空。
