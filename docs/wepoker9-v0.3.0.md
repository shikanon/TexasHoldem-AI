# 微扑克九人桌 v0.3.0 本地研究版

**从[连续牌局](../tools/wepoker9_table.mjs)开始。** 同一桌有八位分属四种风格的陪练，本席依次尝试翻前策略表、提前算好的局面、现场求解。可复用 TexasHoldem-Trainer 的发牌、下注和合法性检查，净结算及余额结转由既有 WPK9 账本负责。本版没有修改 HU100、Trainer 原树或线上服务。

[复测结果](../reports/wepoker9-v0.3.0.md) · [翻前表](wepoker9-book.md) · [牌面分类](wepoker9-texture.md) · [提前计算](wepoker9-ponder.md) · [训练联盟](wepoker9-league.md) · [完整规则与设计](wepoker9-technical-design.md)

## 在本地打一桌

在本仓库根目录运行，需 C++20、Node 24、Python 3 和已有 JSON 头文件。缺少头文件时先运行 `bash tools/setup_json.sh`。建表命令只新建文件，重复运行请更换目录。

```bash
export TRAINER_DIR=/Users/bytedance/Documents/TexasHoldem-Trainer
nice -n 15 make -j1 wepoker9-check TRAINER_DIR="$TRAINER_DIR"
out="$(mktemp -d)"
nice -n 15 node tools/wepoker9_book.mjs "$out/utg.json" '{"seeds":[17,29],"iterations":2704,"budget_ms":2400,"mode":"flop_only"}'
nice -n 15 node tools/wepoker9_table.mjs "$TRAINER_DIR" "{\"book\":\"$out/utg.json\",\"seed\":19,\"hands\":4,\"think_ms\":140}"
nice -n 15 node tools/wepoker9_table.mjs "$TRAINER_DIR" '{"seed":18,"ante":6,"mode":"fixed100","hands":2,"iterations":128,"budget_ms":900,"think_ms":0}'
```

- 未指定 `book` 就直接跳过翻前表。表仅匹配一处精确公开局面，换筹码、位置、动作或费用规则会重算。首个命令建的是各席 600 筹码、3/6(3)、见翻牌抽水的 UTG 首动表。每个配置用独立文件。载入失败、二进制变化或策略行不稳定时继续求解。
- `think_ms` 用于演示陪练的思考时间。只在同街可能马上轮到本席时模拟等待。省略则关闭提前计算，填 0 表示上家立即行动，填 140 表示模拟 140 毫秒。真实 Trainer 宿主用 [Ponder 接口](wepoker9-ponder.md)，无需添加延时。每桌同时最多一个低优先级预测进程，默认最多串行算三条路径。不会为命中率拖延前台决策。
- `rotation` 为 0–8 的单个轮换偏移。八位合成对手各两位紧手、跟注型、施压型和常规型。跨手保留余额，强制注不足时才补码。费用默认向下取整、按比例分池。可改 `ante` 为 3 或 6，`mode` 为 `flop_only`、`every_hand` 或 `fixed100`。仅支持九席实发、无抓盲、单次发牌。保险继续独立回放，求解和联赛不计保费、赔付。
- 输出的 `book.hits`、`ponder.hits` 与 `result.search.adopted` 含义不同。前两者说明结果来源，最后一个统计没有走回退的决策，包含复用的表或末端跟弃计算。提前计算也可能返回配对估值。动作及结算摘要可用于同牌比对。

## 翻前如何改进

通过[现有 JSONL 接口](wepoker9-research.md)在 `solve` 和 `decide` 显式传入 `"continuation":"multiway"`。它会选择整套研究算法。原来的 `checkdown` 和 `rollout` 仍保留。默认协议和旧对局命令不自动升级。

1. [起手牌排序生成器](../tools/wepoker9_equities.cpp)对每类抽 8,192 次，每次共用牌面、逐个增加无冲突随机对手，平分按实际获奖人数计算。结果为[169 × 8 张量](../include/multi/preflop_prior.hpp)，按百万分之一份额存储。翻前历史似然只用该动作发生时的在局人数，按 4 个同花、6 个对子、12 个非同花组合的质量计算百分位。排序有抽样误差，不直接决定行动。
2. 无人行动时随机打乱 169 类，每一轮各访问一次。有历史时每次尝试均匀抽一类，碰撞后整组重抽，弃牌者仍占两张牌。更新所有行动者的遗憾时乘以 169 倍该类在行动席历史范围中的质量，校正对子、同花等组合被过度或不足抽样。首动分层和带历史的抽样分别标为 `stratified_169`、`weighted_classes`。有历史时不保证 169 次内覆盖所有类。
3. 按位置、人数、跟注价格与是否面对加注给出初始弃、跟、加概率，再把加注质量分给合法尺寸。额外的固抽门槛尺寸不会令初始加注总概率按个数上升。可比较 2.5 至 6 BB 开池、隔离跟入者、挤压和再加注等。短码、重开条件、退款和门槛沿用下注引擎。每个新决策点本街最多往后展开三次下注或加注，最后一层只取半池附近和全下。
4. 每一轮抽整副情景后，对仍有行动权的席位分别做外部采样遍历，最后统一更新。初期根据访问数向启发式先验收缩，大额风险需要更多样本。导出的 `raw_prob` 是搜索平均策略，`prob` 是经风险检查的执行策略。预训练表仅合并执行策略。重复性门槛和权重见[翻前表文档](wepoker9-book.md)。

## 多人翻后如何改进

- 翻牌和转牌最多 65 个本席类别和 33 个响应类别，区分[成牌、听牌、坚果和阻断](wepoker9-texture.md)。河牌继续用 32 和 16 档。当前街按每个行动者当下可见的公开历史和自己的类别决策。
- 后续街由[多人权益模拟](../include/multi/equity.hpp)估值。每席每街单独重抽 12 组未知对手和未来牌，不向行动者提供本次真实对手底牌和后续牌。每组从同一副剩余牌逐一发给 1–8 名随机对手。每一层分别按可争池人数计算份额，主池优先扣费时只按各层净额加权。比例分摊在这个局部估值中用累计比例取整，最终收益由正式结算逐池执行最大余数分配。以后街的随机对手等权假设仍需校准。
- 每个后续街允许一次主动下注及一次反加，过牌后反加使用独立随机数。真实终局使用所有席位的不冲突联合范围、实际成牌和净结算。三人以上河牌若只剩最后一次跟弃，直接对同局面的净差额抽样，保留弃牌和全下席。抽样目标为 128 至 8,192，受剩余时间约束。至少 16 次且均值超过一个标准误才跟。返回 `joint_call_delta`、`joint_call_se` 和 `joint_samples`。原有末端单挑枚举仍忽略弃牌席的范围影响。
- 根节点不足 32 次访问时，最多用 128 副相同情景逐动作比较。包括对手反加和本席的二次响应，新增下注上限为跟齐后底池的 1.5 倍。均值减 1.5 个标准误优于首个动作才切换。低于 16 组优先过牌或弃牌。回退仍整手扣费。
- 风险检查把加注增量大于跟齐后底池的行动单列。至少 8 次访问、相对首个动作的训练期净增益均值高于一个标准误才保留，移除的概率交给合法过牌或弃牌。若访问达到 32 且所有其他动作训练净差都严格为负，执行首个动作。分别记录 `overbet_guard` 和 `all_negative_guard`。这些阈值属于可回测的工程假设。训练中的对手在变化，标准误只用于折减，不构成可靠置信界。过滤可能压低盈利诈唬与均衡中的低频行动。

## 训练和检验

[联盟](wepoker9-league.md)学习在两个候选配置中选择，并用较弱的对局生成压力阵容，冻结后换一组牌序检验。它不会改写默认版本。引擎仍以匿名先验为基础，用户 ID 与座位数据仍分开用于统计和旁路回放。尚未启动针对具体玩家的自动调整。联赛和[根局面检查](../tools/wepoker9_probe.py)使用不同样本，后一项不参加候选晋级。

```bash
nice -n 15 python3 -B tools/wepoker9_probe.py "$out/probe.json"
nice -n 15 node tools/wepoker9_league.mjs "$TRAINER_DIR" '{"seed":17,"train_blocks":1,"holdout_blocks":1,"hands":2,"rotations":1,"ante":6,"mode":"flop_only","depth_bb":100,"iterations":8,"budget_ms":400}'
nice -n 15 make -j1 build/wepoker9_equities
nice -n 15 build/wepoker9_equities | cmp include/multi/preflop_prior.hpp -
```

方法参考 [Lanctot 等的外部采样 MCCFR](https://papers.nips.cc/paper_files/paper/2009/file/00411460f7c92d2124a67ea0f4cb5f85-Paper.pdf)、[Pluribus 多人限深搜索补充材料](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf)和[多策略群体研究](https://arxiv.org/abs/1711.00832)。本版采用自有近似、抽水和风险检查。没有导入六人或 HU100 权重，没有九人均衡收敛或盈利保证。判定棋力仍需[独立长期评测](wepoker9-technical-design.md)。
