# WPK9 v2 · 九人桌本地决策

这里保存六种模拟房规的模型、训练配方和考试记录。房规由盲注、前注、收费方式、取整和主边池分摊方式共同确定。所有决策在本机完成。运行主模型不需要方舟、语言模型或外部 CFR。

[查看成绩](../../reports/wpk9-v2.md) · [按桌调整的识别结果](selector/weights.json) · [交互看板](../../reports/wpk9-v2.html) · 分街记忆（待测） · [渐进组合与变招](../../reports/wpk9-v2-fusion.html) · [九种策略同桌赛](../../reports/wpk9-v2-round.html) · [逐手复盘](../../reports/wpk9-v2-hands.html) · [原理、接口与复现](../../docs/wpk9-v2.md)

**当前进度**　32 组对照已汇总。主场前两轮未晋级，第三轮已完成两项，其中一项未通过。其余两项不影响晋级结论。按桌调整通过了功能检查，七组收益对照待测。下文的完整验收和完整打包命令需要所有研究项目完成后再执行。当前包的复核与生成命令见[阶段说明](../../docs/wpk9-v2.md)。

## 运行

想先亲自对战，运行 `make wpk2-play`。在本机浏览器中对八席模型打牌，结算后可看模型接管你的座位会如何行动。房规 0 可在「换桌」中选择只用当前手牌、单挑观察、全桌观察、渐进组合、河牌防守、自博弈组合、自博弈防守、分街记忆防守、稳健防守、按桌调整、混合桌、三代对抗或九种策略同桌。后两种允许任选一个版本在你的座位重打。[同牌挑战说明](../../docs/wpk9-v2-offline.md#和八席模型同桌)

练习桌按三轮独立比较选默认策略，见[第一轮](config/practice.json)、[渐进组合](fusion/design.json)和[自博弈入选版本](finalist/design.json)。执行 `node tools/wpk9_play/graduation.mjs` 可查看房规 0、100 BB 的默认策略及三轮独立结论。研究候选都可以手动选用。只有实测通过的策略和开局深度会显示通过标记。

从仓库根目录执行以下命令。`make wpk2` 编译 C++20 进程，需要先按[构建说明](../../docs/wpk9-v2.md#5-如何运行一手)准备 JSON 头文件。决策端使用 Node 24。第二行列出完整规则、实际使用的权重文件、摘要和状态。第三行逐条分析示例。

```bash
make -j2 wpk2
node tools/wpk9_v2/engine.mjs --list
make wpk2-demo
```

使用 `node tools/wpk9_v2/engine.mjs < 文件.jsonl` 分析自己的离线快照，格式见[示例](examples/public.jsonl)。每行只包含当时可见的公共行动和本人底牌。`r42` 表示本街累计加到 42。请按顺序提交同一桌的决策，切换房规时前一个进程会关闭。已有独立合法动作计算的模拟宿主可以直接引入 [NinePlayer](../../tools/wpk9_v2/engine.mjs)。CLI 不连接平台。

## 如何理解状态

- `validated_offline` 表示本房规预定的全部对照通过，包括配对增益、压力桌、尾部风险和时延。房规 0 需要同时通过旧轻量版和旧选择性搜索两组对照。
- `research` 表示可以在本机复盘或对战，仍有预设条件未通过或证据不足。查看各试验 `decision.checks` 中具体的 `false` 或 `null`。
- 渐进组合的选择另见 [fusion/release.json](fusion/release.json)，不修改六套静态房规的标记。两种状态都不能证明这是全局最优策略，也无法推算真实平台账户的收益。仓库其他正式策略保持原有入口。

## 文件与证据

| 路径 | 用途 |
|---|---|
| [release.json](release.json) · [models/](models/) | 六种房规的推理文件映射及独立考官。多种房规可复用同一个模型，房规仍作为网络输入 |
| [training.json](training.json) · [snapshots/](snapshots/) | 18 组估值、对手行为与考官训练记录及训练后网络 |
| [config/training.json](config/training.json) | 合成数据生成、初始化、调参、分街路由、策略组合与搜索设置 |
| [config/references.json](config/references.json) · [config/studies.json](config/studies.json) | 校准阵容和七个预定对照。所有配对使用各自固定的牌序种子 |
| [evidence/protocol.json](evidence/protocol.json) · [evidence/references.json](evidence/references.json) | 考前封存的配置、裁判、推理程序摘要，以及两种旧探针的校准结果 |
| [evidence/](evidence/) | 逐块净筹码、配对区间、最差场次损失、终局公共牌复核、响应时间与开发赛摘要 |
| [history/](history/) | 根据已结算牌的公开行为估计行动概率的实验、模型和复测 |
| [session/](session/) | 房规 0 的可选连续桌模式，含独立测试及错位观察对照。用 `make wpk2-session-demo` 复盘[连续 14 手后的决策](../../reports/wpk9-v2-session.html) |
| [table/](table/) | 九人翻前对手建模、三套动作价值网络与整桌续局对照 |
| [field/](field/) | 两至五名对手仍在局时逐座估计范围与后续反应，对照只剩一人时的观察效果 |
| [combined/](combined/) | 单次搜索的全桌观察版，分别与静态和只在单挑时观察的版本配对。用 `make wpk2-combined-demo` 分析[示例](examples/combined.jsonl) |
| [fusion/](fusion/) | 在基础策略与历史调整间逐手分配权重，含五组验收、400 手连续场、逐手变招诊断和十版本轮换赛。运行 `make wpk2-fusion-demo` 查看示例 |
| [balance/](balance/) | 另一个可手动选择的研究版。对单挑河牌做局部防守、按观察调整并检查针对策略的代价。运行 `make wpk2-balance-demo` 查看示例 |
| [joint/](joint/) | 联合训练行为网络和历史修正层，另测行动预测、范围推断和配对收益 |
| [blockers/](blockers/) | 复核考虑弃牌者后，对手底牌和下一张牌的概率是否更准 |
| [round/](round/) | 九种本地搜索策略同时入座，按相同发牌轮转九席，记录所有人的收益和 36 组配对 |
| [windows/](windows/) · [drift/](drift/) | 按同桌时长拆开连续场成绩，再单独检验打法变化时新旧记录如何加权 |
| [precision/](precision/) | 单挑全押 47,008 类翻前权益表、逐项验证和同一决策复测 |
| [river/](river/) | 河牌只剩两位玩家时的局部博弈、公开局面及收益上下界 |
| [retry/](retry/) | 六人底池的底牌冲突复现与重抽试验。使用 `make wpk2-retry-demo` 运行单独的研究程序 |
| [finalist/](finalist/) · [transfer/](transfer/) | [第三轮阶段成绩](../../reports/wpk9-v2.html#latest)，分别检验默认策略条件和跨次记忆的价值 |
| [pool/](pool/) | 两轮针对性自博弈与逐席观察、河牌防守的联合测试。查看[六种阵容独立复测](../../reports/wpk9-v2-pool.html)，或用 `make wpk2-pool-demo` 运行防守组合 |
| [recall/](recall/) | 从模拟公开行动中学习翻前、翻后的记忆权重。变招追踪和三组对照（待测）包含对 Juho Kim 的 [HandHQ 牌谱](https://doi.org/10.5281/zenodo.24632964)新增分段的聚合分析，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。在仓库运行 `make wpk2-recall-demo` 查看示例 |
| [envelope/](envelope/) | 稳健防守与范围估错测试（待测），用 `make wpk2-envelope-demo` 查看同一局面调整前后的限额 |
| [generations/](generations/) | 三代模型同桌的 216,000 手轮换计划（待测） |
| [sparring/](sparring/) | 蒸馏学生、针对性响应、不同搜索预算。只供后续研究，不参与原考试选拔 |
| [phh/](phh/) | Juho Kim [公开牌谱](https://doi.org/10.5281/zenodo.24632964)的聚合衍生数据，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。[抽样范围和修改说明](../../docs/wpk9-v2.md#12-用历史牌谱检验跨平台差异) |

## 验证范围

`make wpk2-verify` 不请求远程模型。它从冻结网络组装决策文件，检查训练依赖中没有压力考官，并从已保留的百手筹码重算配对区间和整块重采样。每个考试文件中的 `receipt` 是在本机构建时用完整牌谱核对结算所得。紧凑档案不包含全部原始手牌，在另一台机器上要逐手复查需复制本机对应的完整实验目录或按配方重跑。

`make wpk2-lab-check` 还需要本地 Trainer 和已准备好的外部对手，方舟部分采用模拟传输。`make wpk2-match WPK2_ROOM=0` 另开短赛并输出可在本机打开的逐手复盘页。补充试验与正式考试分开记录。

[按桌调整的训练参数](selector/weights.json) · 七组同牌验证（待测） · [切换示例](examples/selector.jsonl)
