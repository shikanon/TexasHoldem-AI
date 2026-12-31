# TexasHoldem AI · 按牌局规则管理策略

**[WPK9 v2 九人桌本地 AI](versions/wpk9-v2/README.md)** 用历代自博弈策略训练估值和对手行为网络，在关键局面做多人续局搜索。渐进组合根据每个座位的公开历史修正判断，限制针对性调整的幅度。大模型、外部 CFR 和指南策略只作陪练。涵盖六套模拟房规，未连接真实平台。主场暂未有版本通过全部条件，默认静态研究桌。

## 九人桌 AI 决策链路

**[V7 选择性应对 · 变招与恢复](reports/wpk9-selective.md)**　24 组新牌序共 144,000 次结算。V7 相对原渐进组合的变招窗净收益高 10.75 BB/100，多人贡献低 1.48 BB/100，两项校正区间均跨零。稳定桌动作改动从 V5 的 135 次降至 25 次。统一前 200 手后，V7 相对 V5 的变招窗差值从 −32.61 变为 +0.96 BB/100。未通过升级条件。

V7 对每位在局对手分别判断，少量可疑行为不会跨玩家累加。历史可信度按实际预测机会更新。翻前用最强信号直接控制混合比例，翻后保留多人底池的独立估值。开发时先按动作次数选择版本，再用另一批发牌检验收益。[开发集对照](reports/wpk9-selective-ablation.json) · [模型参数](tools/wpk9_selective/model.json) · [决策代码](tools/wpk9_selective/layers.mjs) · [本地练习](docs/wpk9-v2-offline.md#v7-选择性应对) · `make wpk2-selective-check`

```mermaid
flowchart TD
  A["原渐进组合给出概率和动作"] --> B{"翻前已有历史调整吗"}
  B -->|翻前证据不足| Z["沿用原动作"]
  B -->|翻后| V["多人搜索按 V4 复核，其他局面沿用原动作"]
  B -->|是| D["对每名在局对手计算变招信号 × 个人预测可信度"]
  H["本手结算后，用公开行动逐人更新快慢统计"] -.下一手.-> D
  D --> E{"最高分超过稳定桌八席最大值的第 90 百分位吗"}
  E -->|否| Z
  E -->|是| F["按分位强度直接混合 V2 和原渐进组合"]
  F --> G["限制概率偏移和成本，按最终分布抽取动作"]
  G --> H
  Z --> H
  V --> H
```

**[V6 重点复核 · 三版独立对战](reports/wpk9-focus.md)**　同批 24 组新牌序共 144,000 次结算。相对原渐进组合，V6 多人贡献高 3.81 BB/100，变招观察窗高 7.61 BB/100，两项区间均跨零。稳定桌翻前动作改动由 V5 的 172 次降到 V6 的 4 次，变招观察窗内 V5 的收益仍较高。V6 保留为研究选项。

翻前先比较稳定桌的历史波动，再检查本次价格最相关的对手。候选动作还要经过单独模拟。原版和 V2 在相同发牌下估值，计入抽水和边池。每手结束后只用公开记录更新记忆。可查看[校准参数](tools/wpk9_focus/model.json)、[决策代码](tools/wpk9_focus/controller.mjs)和[练习说明](docs/wpk9-v2-offline.md#v5-翻前应对和-v6-重点复核)。运行 `make wpk2-focus-check` 检查决策、结算复盘和报告。

```mermaid
flowchart TD
  A["原渐进组合给出概率与动作"] --> B{"翻前且原版已有历史调整"}
  B -->|否| C["翻后走 V4，其他情况保留原动作"]
  H["逐人更新变化信号与翻前预测质量"] --> D
  B -->|是| D["对照稳定桌八席最大分值的经验分布"]
  D --> E{"在局对手有信号超出参考范围"}
  E -->|否| Z["保留原动作"]
  E -->|是| F["按当前加注、跟注及筹码覆盖程度选取最强信号"]
  F --> G["V2 提案与原动作分布在同一批模拟发牌上估值"]
  G --> I{"扣除模拟误差后仍有增益且未超时"}
  I -->|否| Z
  I -->|是| J["按证据和增益混合，限制概率偏移后抽样"]
  C --> K["整手结算后公开复盘"]
  J --> K
  Z --> K
  K -.下一手.-> H
```

**[V5 独立验收](reports/wpk9-response.md)**　24 组全新牌序、96 场长局配对。V5 在翻前保留个人变招证据，实际改变了 780 次动作。相对原渐进组合，多人贡献低 6.97 BB/100，变招后低 0.33 BB/100，两项均未通过升级条件。默认策略保持不变。[模型参数](tools/wpk9_response/model.json) · [决策代码](tools/wpk9_response/controller.mjs) · `make wpk2-response-check`

在追加的[同起点复测](reports/wpk9-response.md#两边第-201-手的筹码和历史相同时会怎样)中，V5 先观察原版 200 手再接手。变招后高 23.27 BB/100，普通 95% 区间为 [−22.24, +68.77]。复用原来的牌序，仅作诊断。

```mermaid
flowchart TD
  A["V5 从原渐进组合出发"] --> B{"当前是翻前决策吗"}
  B -->|否| C["沿用 V4 翻后流程"]
  B -->|是| D{"已有历史调整，且在局对手的翻前证据有效吗"}
  H["每位玩家有翻前行动时更新一次保留值"] --> I["用最新翻前预测可靠性折减各自信号"]
  I --> D
  D -->|否| E["保留原动作"]
  D -->|是| F["取 V2 同局面提案，检查动作、预算和基础分布"]
  F -->|失败| E
  F -->|通过| G["按证据混合，总变差距离最多 0.12"]
  C --> J["整手结束后按公开动作更新"]
  E --> J
  G --> J
  J -.下一手.-> H
```

**[V4 独立验收](reports/wpk9-guard.md)**　40 组新牌序、每场 500 手，共 24 万次结算。V4 与原渐进组合只有一场出现动作分歧，尚无稳定超过原版的证据。[多人搜索拆分](reports/wpk9-guard-ablation.md) 另列采样和风险惩罚各自的影响。

[架构与对战分析](reports/wpk9-architecture.md) · [查看高清总图](reports/wpk9-architecture.svg) · [交互决策图](reports/wpk9-architecture.html)

静态版只用当前手的信息。全桌观察会用已经结算的公开行动修正对手模型。渐进组合先计算基础打法，历史证据充足时再计算针对性打法，按预测的可靠程度调整两者的比例。

**[V4 变招应对](docs/wpk9-v2-offline.md#v4-变招应对)**　房规 0 的可选研究策略。翻前、单挑和证据不足时保留原渐进组合。多人翻后先检查仍在局的对手是否改变打法，再用另一批模拟发牌评估 V2 提案。估计增益扣除误差后仍为正时，按变招证据和翻后预测质量调整比例。运行 `make wpk2-guard-check` 检查模型、收益计算和练习桌。

```mermaid
flowchart TD
  A["原渐进组合计算合法动作分布"] --> B{"翻后至少三人，已触发多人搜索"}
  B -->|否| Z["保留原渐进组合"]
  B -->|是| C{"仍在局对手有变招迹象和翻后预测记录"}
  H["已结算的公开动作，分人和付费机会更新"] --> C
  C -->|否| Z
  C -->|是| D["V2 给出同一动作菜单的候选分布"]
  D --> E["重新联合抽牌，比较策略的净收益差和配对误差"]
  E --> F{"扣除误差仍有优势且预算充足"}
  F -->|否| Z
  F -->|是| G["按证据混合两版，限制概率偏移"]
  G --> J["抽取动作，整手结算后才更新"]
  Z --> J
  J -.下一手.-> H
```

**[V1、V2、V3 与原渐进组合的独立长局验收](reports/wpk9-context.md)**　64 组新牌序，每组 500 手，四套阵容五版共 64 万手。V2 变招后领先 33.22 BB/100，六项同时 95% 区间 [−12.11, +78.55]，全程多人底池贡献低 1.74，稳定桌低 51.37。三版均未通过验收。报告包含同筹码、同历史续打 300 手的复测。

**[V3 多人翻牌推演拆分](reports/wpk9-guard-ablation.md)**　在 24 组相同的手牌和翻牌上，分别比较三人和四人底池。改变续局采样平均移动 1.232 个百分点的动作概率，额外压力扣分移动 0.160 个百分点。这组固定局面尚未显示稳定收益提升。

在练习桌「换桌」选房规 0，可以分别试用 V1 至 V7。整手结束后可比较原动作、最终选择和额外复核结果。[复盘说明](docs/wpk9-v2-offline.md) · [配对结果](reports/wpk9-context-match.json) · [真人牌谱回放](reports/wpk9-context-external.json) · `make wpk2-context-check`

```mermaid
flowchart TD
  X["本席底牌、当前公共牌和此前行动"] --> A["基础估值与原搜索"]
  X --> B["V1 按位置、人数、价格和行动次序估计群体动作概率"]
  H["此前已结算的公开行为，按成员记录"] --> C["V2 按有效机会和变招后验修正个人概率"]
  B --> C
  B -->|V1| D["每席历史画像与局面特征"]
  C -->|V2、V3| D
  D --> E{"V3 且翻后至少三人触发搜索"}
  E -->|是| F["联合发牌并推演后位反应，评估偏弃、偏跟、偏加注的影响"]
  E -->|否| G["翻前估值表或常规续局搜索"]
  F --> M["按可信度与风险上限混合动作"]
  G --> M
  A --> M
  M --> T["执行合法动作，整手结束后更新一次画像"]
  T -.下一手.-> H
```

**[公开牌谱、真人历史复测与论文启发](reports/wpk9-public-data.md)**　新增重放四个平台的 33,322 手九人牌谱。翻前首动作预测加入前序跟注、加注次数后，相对只看位置的对数损失降低 5.24%。报告列出可用数据及限制、深树的跨站表现和下一轮多人底池对战方案。

**[模型复杂度与过拟合检查](reports/wpk9-capacity.md)**　用 3,600 次新发牌和两种阵容比较六种首动作预测。较深模型在陌生牌风上的对数损失降低 0.40%，部分稳定席位的误差略高。此项只比较预测，练习桌和默认策略保持原样。

**此前按人学习的七种研究桌**　每手结算后更新八项行为和五类牌风概率。各版本都把个人记录与座位分开，无法确认身份时停用该人的历史。默认策略和下方原版评测保持不变。

- [全量后台学习 · 跨桌重训和独立牌序对战](reports/wpk9-full.md)每累计 100 手触发一次。用训练启动时的全部匿名历史，从头拟合梯度提升树，修正在线组合的动作预测。11,800 手、94,212 次有效动作在本机冷启动重训的中位耗时为 0.23 秒。
- [后台学习 · 训练时间与五版同牌验收](reports/wpk9-offline.md)每 100 手异步训练一次轻量对手预测模型，使用留出的历史和后续 50 手筛选候选。「后台学习」在本轮本地对战中比原在线组合高 18.90 BB/100，配对 95% 区间 [−13.69, +51.50]。「后台学习＋动作限制」额外检查增益和分歧，单独保留供比较。
- [概率校准 · 三版本长局与跨对手测试](reports/wpk9-recalibrated.md)从公开行动学习首次入池与加注的联合概率。54 组主实验变招后，较原渐进组合多赢 53.72 BB/100，配对 95% 区间为 [+6.50, +100.93]。换成四人错峰变招后，差值为 −19.70，区间为 [−118.60, +79.20]。未通过全部条件。报告另列四种预测按人动态加权后的新牌序复测。
- [渐进贝叶斯 · 54 组独立牌序长局](reports/wpk9-hybrid.md)结合原渐进组合的进攻方式和动态贝叶斯画像，比较由紧转凶、由凶转紧、反复切换和稳定混合桌。另从完全相同的前 200 手历史与筹码出发，单独比较切换后的表现。
- [动态贝叶斯 · 模型推导与四版本对战](reports/wpk9-adaptive.md)随每项行为的后验分布更新，不设按手数放开的权重。既看对手是否变招，也判断候选动作的预期增益能否抵消估计误差。
- [贝叶斯观察 · 换座与变招实测](reports/wpk9-bayes.md)保留前 30 手只观察的分阶段方案，供同牌对照。

运行 `make wpk2-play`，选择「换桌」→「房规 0」→「全量后台学习」→「查看八席画像与训练进度」。每桌使用独立的模拟成员画像。只有全量版会把训练特征和模型保存在本机供下次使用。[数据范围与清理方法](docs/wpk9-v2-offline.md) · `make wpk2-full-check`

<details>
<summary><strong>后台学习如何加入对战</strong></summary>

```mermaid
flowchart TD
  A["本手开始，锁定当前版本"] --> B["在线组合逐人预测"]
  B --> C["已通过验证的模型修正首动作概率"]
  C --> D["估值表或续局搜索"]
  D -->|后台学习或全量版| N["保留原有风险限制"]
  D -->|后台学习＋动作限制| E["额外按估值分歧、下行风险与跟注代价限制剥削"]
  N --> F
  E --> F["本手只结算一次，更新本桌个人画像"]
  F -->|两个旧版| G["每 100 手取本桌最近至多 5,000 手"]
  G --> H["前 80% 拟合，后 20% 留出验证"]
  F -->|全量版| P["本地追加匿名样本，每 100 手触发，忙时合并"]
  P --> Q["后台读取从第一手到启动时的快照"]
  Q --> R["前 80% 拟合，后 20% 选树数"]
  R --> S["丢弃临时模型，全部样本从零重拟合"]
  S -->|选型优于在线基线| I["训练返回后另取 50 手，比较候选、现用模型和在线组合"]
  S -->|选型未通过| K
  H -->|通过| I
  I -->|通过| J["下一手生效"]
  H -->|未通过| K["继续使用原版本"]
  I -->|未通过| K
  F --> L["每 50 手检查现用模型是否持续退化"]
  L -->|退化| M["回退到在线组合"]
  F -->|照常开下一手| A
  J --> A
  K --> A
  M --> A
```

训练只用匿名数值特征和已结算的翻前首动作类别。每手锁定一个版本，后台训练时可以继续开手。100 手是调度周期，个人牌风的可信度仍取决于每项行为的有效机会与变化证据。新牌局留给下一轮训练。全量版可跨桌恢复已通过的校准模型和验证进度，个人画像始终从本桌重新建立。

</details>

<details>
<summary><strong>概率校准如何拆开预测和风险</strong></summary>

```mermaid
flowchart TD
  A["已结算的公开行动 · 按模拟成员绑定"] --> B["首次翻前动作、下注尺度、翻后主动性"]
  A --> C["渐进贝叶斯 · 位置、街道、信任度"]
  B --> D["用已学到的 6 个隐状态更新个人概率分布"]
  D --> E["预测下一次首动作 · 弃或过、跟注、加注"]
  E --> F["首动入池率与加注率直接进入估值模型"]
  C --> F
  F --> G["翻前估值表或翻后条件搜索"]
  G --> H["按当前对手、跟注成本和估值风险限制策略偏移"]
  C --> H
  I["仅用当前手信息的基础策略"] --> H
  H --> J["按最终动作概率抽样"]
```

例如先跟注再加注，整手 PFR 会记录一次加注，首动作模型则记录跟注。没有行动机会时不会凭空记一次弃牌。新模型只替换两项预测输入，基础动作网络和搜索预算保持不变。

</details>

<details>
<summary><strong>渐进贝叶斯如何应对变招</strong> · 为什么画像修正和下注调整可能不同</summary>

```mermaid
flowchart TD
  A["上一手公开行动结算"] --> B{"能唯一识别该模拟成员吗"}
  B -->|不能| C["该席停用历史"]
  B -->|能| D["渐进组合 · 长中短期行为预测与评分"]
  B -->|能| E["贝叶斯 · 逐项估计行为概率和有效机会"]
  D --> F["短期和长期分歧越大、旧证据越弱，越重视近期"]
  E --> F
  E --> G["结合位置、街道修正个人画像"]
  F --> G
  C --> H["按当前仍在池中的对手和加注者计算局面权重"]
  G --> H
  H --> I["翻前按活跃程度调整估值，翻后重新估计对手范围"]
  J["本手基础策略"] --> K["限制动作概率变化和估计损失"]
  I --> K
  K --> L["按最终概率抽样行动"]
```

同一人换座时，个人历史随标识迁移，位置相关估计切换到新位置。八席平均修正比例描述近期记录受到的重视程度。最终策略权重还受在池人数、加注者、跟注成本和估值约束影响。

</details>

![九人桌 AI 从当手信息、逐席历史到动作选择与结算反馈的三种路径](reports/wpk9-architecture.svg)

<details>
<summary><strong>一手牌如何决策</strong> · 范围推断、续局搜索、历史修正与动作抽样</summary>

渐进组合和第一代自博弈组合共用这套流程。个人记忆按座位更新。按桌调整只在两手之间选择模型，最早第 12 手切换。证据不足或针对性搜索未被采用时，保留基础概率。

```mermaid
flowchart TB
  H["前序手牌结算 · 仅公开行动"] --> P["分开记录八席 · 12 类机会与命中"]
  P --> I["个人信任度 · 短中长记忆 · 变招重置"]
  P --> K["可选整桌识别 · 仅在两手之间切换"]
  K --> A["本手固定采用一种模型与历史条件层"]
  X["己方底牌 · 公共牌 · 行动顺序 · 余额 · 房规"] --> B["合法动作与网络估值"]
  A --> B
  B --> Q{"该局面需要续局搜索吗"}
  Q -->|需要| S["按下注推断范围 · 同牌推演各动作"]
  Q -->|无需| N["直接使用网络分布"]
  S --> R["基础概率 P"]
  N --> R
  S -->|有证据且预算充足| T["按席修正范围 · 第二次续局"]
  N -->|符合多人翻前条件| U["全桌翻前增量估值"]
  I --> T
  I --> U
  T --> C["针对性概率 Q"]
  U --> C
  C --> G["按信任度混合 · 限概率偏移与局部损失"]
  R --> G
  I --> G
  G --> D["合法性校验 · 按概率选动作"]
  D -->|下一决策| X
  D -->|本手结束| H
```

[逐席记忆](include/wpk9_fusion/memory.hpp) · [概率混合与保护](include/wpk9_fusion/protect.hpp) · [整桌切换规则](tools/wpk9_selector/reader.mjs)

</details>

<details>
<summary><strong>策略如何训练和晋级</strong> · 自博弈、独立考官与同牌轮座对照</summary>

主模型使用本地模拟数据训练。外部 CFR、规则策略和大模型负责陪练。每轮按预设条件综合评估扣费后收益、最差 5% 百手场的平均损失和响应时间。

```mermaid
flowchart TB
  subgraph Learn["离线训练"]
    A["本地模拟牌局 · 历代策略互打"] --> B["估值网络 · 行为网络"]
    A --> C["公开行为训练样本"]
    B --> D["主场基线 t7pd"]
    B --> E["针对早期模型训练的 both"]
    C --> F["历史条件层 · 翻前全桌估值"]
  end
  subgraph Run["九人桌候选"]
    D --> S["静态 · 单挑观察 · 全桌观察"]
    D --> G["渐进组合 origin"]
    E --> M["第一代组合 memory1"]
    F -->|观察版| S
    F --> G
    F --> M
    G --> R["按桌调整 · 每手选择一套"]
    M --> R
    M --> H["可选河牌防守 river1"]
  end
  O["受限 CFR · 规则风格 · 独立考官 · 变招对手"] --> T["同牌序轮座对照"]
  S --> T
  G --> T
  M --> T
  H -->|复测| T
  R -. 收益待测 .-> T
  T --> V["分阵容净收益 · 差场损失 · 响应时间"]
  V --> W["三轮预设晋级规则"]
  W --> X["主场保留静态研究版"]
  L["DeepSeek · Kimi · Qwen"] --> Y["单列的陪练与接入检查"]
```

[训练配方](versions/wpk9-v2/config/training.json) · [晋级规则](tools/wpk9_play/graduation.mjs) · [独立验收结果](reports/wpk9-experiments.md)

</details>

要比较不同版本，下载后在浏览器打开 [`reports/wpk9-architecture.html`](reports/wpk9-architecture.html)。可切换 7 种策略，查看各自的决策路径、同牌收益和区间。按桌调整只完成了功能检查，收益对照待测。

## 九人桌实验与复现

**[九人桌实验总报告](reports/wpk9-experiments.md)** 记录从 v1 到 v2 的研究过程，汇总 32 组 v2 对照，其中 17 组为正式比较。附逐组统计记录、阵容敏感性分析与未完成项。运行 `make wpk2-checkpoint-verify` 复核当前阶段。

[主场实测](reports/wpk9-v2.md) · [350 行数据 CSV](reports/wpk9-v2.csv) · [训练与复现](docs/wpk9-v2.md)

克隆后可在本地打开 HTML 查看[交互看板](reports/wpk9-v2.html)、[第三轮阶段成绩](reports/wpk9-v2.html#latest)、[渐进组合与 400 手变招](reports/wpk9-v2-fusion.html)、[九种策略同桌赛](reports/wpk9-v2-round.html)和[逐手复盘](reports/wpk9-v2-hands.html)。

用 `make wpk2-play` [和八席 AI 同桌](docs/wpk9-v2-offline.md#和八席模型同桌)，结算后可让 AI 从同一副牌、同一位置替打并查看首次分歧。房规 0 里点「换桌」可选渐进组合、自博弈防守、分街记忆防守、稳健防守、按桌调整、三代对抗等策略。用 `node tools/wpk9_play/graduation.mjs` 查看默认策略和三轮验收。用 `make wpk2-demo` 看六个静态示例，`make wpk2-fusion-demo` 查看渐进组合的读牌与权重，`make wpk2-match WPK2_ROOM=0` 在本地 Trainer 跑短赛。

**[九人桌方舟实测](reports/wpk9-ark.md)** 已接入 DeepSeek V4.1 Flash 和 Kimi K3.2 Flash。首批同牌序对照共 24 手回放，33 次决策全部合法。默认训练不请求方舟。[交互看板](reports/wpk9-ark.html) · [接入、限额与密钥轮换](docs/wpk9-ark.md)

**[九人桌 WPK9 v1.0 离线实验室](docs/wpk9-lab.md)** 支持有断点的翻前训练、外部 CFR 和 GTOpen 陪练、多人续局、公开历史适应、本地语言模型和六档房规联赛。用 `make wpk9-smoke` 检查环境，用 `make wpk9-cycle UNTIL=2` 连跑两代。当前研究候选均未晋级。[实验看板](reports/wpk9-v1.html) · [对战结果](reports/wpk9-v1.md) · [各阶段实现](versions/wpk9-v1/README.md)

[视觉训练房](vision/README.md)支持本地 Trainer 九人模拟房的后台浏览器和 macOS 原生窗口截图识别、WPK9 决策、受控输入、离线回放与独立评分。默认只读。[后台浏览器验收报告](reports/vision-trainer-v1.md)记录了 10,800 手独立留出。[macOS 原生验收](reports/vision-macos-v1.md)单列只读、单步和连续自动对局。

## 其他版本与永久基准

正式版本支持双人单挑 100 BB。[微扑克九人桌 v0.4.1](docs/wepoker9-v0.4.0.md)可在独立研究分支进行满桌求解、提前计算、五类陪练和历史回归，提供[本地天梯看板](reports/wepoker9-v0.4.0-arena.html)、[人群对照](reports/wepoker9-v0.4.0.md)与[最新求解诊断](reports/wepoker9-v0.4.1.md)，尚未启用为正式策略。根据开局人数和完整规则选择，不会因某一街只剩两人而切换成单挑模型。见[场景与版本目录](versions/README.md)。

**永久基准 [hu100-v1](https://github.com/shikanon/TexasHoldem-AI/releases/tag/hu100-v1)** 已冻结。下载 [Apple Silicon 离线包](https://github.com/shikanon/TexasHoldem-AI/releases/download/hu100-v1/hu100-v1-portable.zip) 后，可在新仓库导入为本地对照版本。冻结程序的最低部署目标为 macOS 27.2。源码重新构建需另做兼容性验证。

```bash
python3 -B tools/scenarios.py resolve --players 2 --rules HU100-50-100-0-0-v1
python3 -B tools/import_reference.py ~/Downloads/hu100-v1-portable.zip
```

## HU100 1.6.0 RC1 多范围研究

使用 `--mode multi` 比较原生及混合先验下的河牌防守。保留默认基准。CFR 按 100 BB 交换座位，Slumbot 使用独立 200 BB 适配器，结果分别统计。[候选记录](versions/hu100-v1.6.0-rc1/README.md) · [求解方法](docs/multi-range.md) · [对战与局部评测](reports/hu100-v1.6.0.md)

## HU100 非标准下注研究

[范围研究 01](reports/hu100-range-01.md)比较四种河牌范围估计，验证相邻下注金额能解释哪些手牌分布。实验仅在离线评测中启用，沿用 1.5.0 实时引擎和原有回退。

## HU100 研究版 1.5.0

用 `--mode robust` 启用。河牌求解目标收紧到 0.10%。面对对手河牌第一次行动直接全下时，限制策略修正给对手增加的最佳响应收益。旧模式和默认基准保留。[版本卡](versions/hu100-v1.5.0/README.md) · [实现与数学边界](docs/robust-river.md) · [评测报告](reports/hu100-v1.5.0.md)

## HU100 研究版 1.4.0

[双人河牌求解](docs/river-plan.md)使用已有的 River v3 compact 模型。新策略在河牌开始时规划双方后续决策，遇到额外金额时锁定我方此前行动的分布再求解。用 `--mode plan` 启用。[版本卡](versions/hu100-v1.4.0/README.md) · [评测及已知退步](reports/hu100-v1.4.0.md)

## HU100 引擎

每手 100 BB，盲注 50/100，无抽水、无前注。庄位逐手轮换。Mac 单桌完全在本地运行，使用已有的 River v3 权重，转牌和河牌可选局部 DCFR 求解。当前版本不使用玩家画像，不做跨手学习。

[版本目录与离线恢复](versions/README.md) · [hu100-v1 版本说明](versions/hu100-v1/README.md) · [Slumbot 200 BB 扩样](reports/hu100-v1-slumbot-1024.md) · [河牌防守候选](reports/hu100-v1.1.0.md) · [低内存防守实测](reports/hu100-v1.2.0.md) · [三对手实战](reports/hu100-v1.2.0-strength.md) · [混合防守评测](reports/hu100-v1.3.0.md) · [首注全下修订与跨批实战](reports/hu100-v1.3.1.md) · [完整河牌策略实验](reports/hu100-river-plan-01.md)

**主入口是无界面的 C++ 引擎。** `make` 只构建对战与复盘程序。命令行、自动对打和验证都不启动浏览器或网页服务。单桌游戏、批处理和模拟使用同一套规则与策略代码。

| 使用场景 | 入口 | 传输方式 |
|---|---|---|
| TexasHoldem-Trainer 对手 | `build/hu opponent` | 常驻进程，按手号维护本手状态，不发牌、不返回隐藏信息 |
| 外部评测器、局面批量回归 | `build/hu batch` | 常驻进程，每行一条 JSON 请求，标准输出一行结果 |
| AI 自对弈与对手池 | `build/hu arena` | C++ 在内存中推进牌局。策略进程使用二进制消息，按需写逐手 JSONL |
| 带发牌和结算的交互 | `build/hu table` | 常驻 JSONL 牌桌，玩家座位 0，读写状态带版本号 |
| 人工排查单手 | `build/hu analyze`、`build/hu solve` | 一次性文本输入输出 |
| 手动试玩 | `build/hu play` | 纯终端，不依赖界面应用 |

已有构建时，在项目目录直接运行。源码首次使用先按下文安装。

```bash
printf '%s\n' '{"hand":"AsKd"}' '{"hand":"JcJs","actions":["r250"]}' | build/hu batch --seed 7
build/hu arena --mode base --opponent tag --deals 100 --seed 7
```

[纯文本协议与计时](docs/headless.md) · [本地验证记录](docs/validation.md) · [Trainer 接入](#trainer-接入)

## 选择模式

| 名称 | CLI | 行为 |
|---|---|---|
| 基础策略，默认 | `base` | 每次从 River v3 的合法动作分布抽样。 |
| 完整河牌决策，研究版 | `plan` | 使用本手的公共策略表，面对新的河牌下注金额时重新求解并保留已提交的策略。 |
| 河牌全下防守，候选 | `defense` | 只在河牌面对全下时考虑调整跟弃。首注全下允许混合，面对加注全下沿用 1.2.0。默认仍用 `base`。见[原理与验证](docs/river-defense.md)和[混合条件](docs/river-mixture.md)。 |
| 旁路求解 | `shadow` | 额外计算转河牌候选并返回诊断，以基础策略出牌。 |
| 河牌求解，实验 | `river` | 仅河牌允许采用通过局部检查的候选。 |
| 转河牌求解，实验 | `hybrid` | 转牌也尝试遍历全部河牌。时间、资源或质量不足时保留模型结果。 |

基础策略是可复测的速度和强度基线。有限下注树内的双边最佳响应不能证明整局 GTO。实验策略仍有可能增加整局漏洞，详情见 [本地验证报告](docs/validation.md)。

## 从源代码运行

验证环境为 Apple M5 Pro、48 GiB、Xcode 命令行工具、Apple Clang 和 Python 3。源码树不包含第三方大文件。首次安装从固定版本获取依赖并验证 SHA-256。已有文件通过校验后可离线复用。

```bash
make setup
make -j4
make test
build/hu play
```

若要复现本机的低延迟构建，使用 Python 3.12 一次性生成优化图。它复用全部权重，删除批次中统一屏蔽的 token，精简最后一层，生成后与原模型逐项对照。无优化图时仍能用原图，范围计算更慢。

```bash
bash tools/compact.sh
```

## Trainer 接入

人机练习统一使用 [TexasHoldem-Trainer](https://github.com/shikanon/TexasHoldem-Trainer) 的现有常规桌、发牌、结算和复盘。引擎不提供独立图形平台。在两个项目同级放置时，Trainer 的本地服务会自动发现 `../TexasHoldem-AI/build/hu`。如引擎在其他位置，启动 Trainer 前设置 `TEXASHOLDEM_AI_BIN` 为可执行文件的绝对路径。

```bash
cd ../TexasHoldem-Trainer
npm run dev
```

进入实战常规桌，选择「HU100 本机 AI」。仅此模式使用两人 100BB、盲注 50/100 和 0.01 BB 动作精度。原有的多人桌、锦标赛和 Rust 翻后求解保持独立。平台与引擎之间通过 `build/hu opponent` 逐行交换 JSON。调用方每次只给当前行动者底牌和可见公共牌，C++ 重放并交叉检查底池、座位、后手与本街投入。详见[接入协议](docs/headless.md)。

原牌谱保留每个对手动作的来源、状态和引擎用时。参阅 [Trainer 实测](docs/validation.md#trainer-本机接口) 和 [C++、Rust 与河牌解析解对照](reports/trainer-rust.json)。

## 分析与复盘

`c` 跟注，`x` 过牌，`f` 弃牌，`r250` 把本街累计投入加到 250。大小写按示例填写。牌面点数为 `23456789TJQKA`，花色为 `cdhs`。默认座位 0 是按钮。按历史重放推断行动者，输入的是该行动者的底牌，公共牌只给已发部分。

```bash
build/hu analyze --hand AsKd --seed 7
build/hu analyze --hand QsJs --board Kh9h4c2sAd --actions r250,c,x,x,x,x --mode shadow
build/hu solve --hand QsJs --board Kh9h4c2sAd --actions r250,c,x,x,x,x --wide
printf '%s\n' '{"hand":"AsKd","board":"Kh9h4c","actions":["r250","c","x"]}' | build/hu batch
```

- `analyze` 和 `batch` 每次处理独立局面。任意历史中的较早动作按双方基础模型估算。实战牌桌和竞技场会把本手已采用的完整根策略带入后续决策。
- `solve` 仅供离线参考。默认双方在未被公共牌阻断的组合上均匀分布。可用 `--range 文件` 指定按座位 0、1 排列的两个手牌权重对象，例如 `[{"AhAc":1,"QsJs":0.5},{"KsKc":1}]`。未列出的组合权重为零。该命令不按历史反推范围，也没有实时进程监护。
- `policy` 是合法动作及概率，`action` 为一次抽样。`source` 记录实际来源。`gap_pct` 以起始底池百分比计，0.3 表示 0.3%。`approximate` 表示历史存在菜单外动作的概率插值，本版禁止采用这类候选。
- `batch` 只接受 `hand` 及可选的 `board`、`button`、`actions`。每行一个 JSON，错误按行返回。实时请求最高允许 2,850 ms，可用 `--limit-ms` 缩短。固定 `--seed` 便于复算，负载变化仍可能改变搜索路径。

## 对手池与版本评估

**双人单挑 100 BB 的永久参考版为 [`hu100-v1`](https://github.com/shikanon/TexasHoldem-AI/releases/tag/hu100-v1)。** 固定标签、程序和权重摘要，不随新版本移动。不同人数、筹码深度或收费规则的策略需独立建档和评测。 见[首份基线和已发现的河牌风险](reports/hu100-v1.md)、[版本对照流程](docs/version-benchmark.md)及[同下注尺度实验](docs/cfr-menu.md)。版本比较会独立执行两个快照并按牌序配对。以下命令适用于已配置完整 CFR 环境的本机。

```bash
make -j4 eval-test
.local/cfr-env/bin/python tools/scorecard.py history
.local/cfr-env/bin/python tools/scorecard.py verify hu100-v1-aa
```

### 日常训练与复盘

```bash
build/hu arena --opponent list
python3 tools/league.py .local/train-01 --deals 2000
python3 tools/league.py .local/validation-01 --split validation --opponents river tag odd --mode river --old base --deals 100
build/hu arena --opponent lbr --deals 32 --threads 4 --seed 2867233 --output .local/lbr-check.jsonl
python3 tools/evaluate.py .local/lbr-check.jsonl
```

每次选择新目录。训练流程在运行前写出 `plan.json`，逐对手换座，重放筹码、随机牌序和动作，输出 `report.json` 与最多 50 个复盘局面。验证流程使用单独牌序，不产出训练牌例。用 `build/mine FILE.jsonl ...` 可重新筛选开发日志。分数按实际损失、低频分组和版本首次分歧排序，不能把一次损失当作策略错误。训练只做局面发现与回归，本版没有重新训练权重。

默认对手包括同源模型、六种打法、六种下注压力脚本。LBR 与 [外部 CFR](docs/cfr-opponent.md) 按需单独运行。盲测资产不参与本轮开发或自动调参。不要将简单脚本、均匀动作菜单或独立抽样的单手胜率用作强度认证。

## 工程与证据

- [River v3 基础策略对 CFR-NLHE-6max v0.5.3 的 10 万手换座评测](reports/cfr-v053.md) · [复现与回放](docs/cfr-opponent.md)
- [实现和测试记录](docs/validation.md) · [总体设计](docs/hu100-gto-plan.md) · [数学定义](docs/hu100-math.md)
- [对手池与统计协议](docs/hu100-evaluation.md) · [来源审查](docs/hu100-reuse-audit.md) · [前期组件基准](docs/hu100-m5-benchmark.md)
- [原始模型](https://huggingface.co/christianengel/river-hunl-rnad-v3/tree/ccbcf991fed64d8834e969f38b323660f5677890) · [River 观测约定](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/train/slumbot_eval.py) · [ONNX Runtime](https://github.com/microsoft/onnxruntime/tree/v1.30.0) · [JSON for Modern C++](https://github.com/nlohmann/json/tree/v3.12.0)

C++20 承担规则、推理、求解、进程监护和竞技场。Python 用于安装、离线统计、数值验证与可选的外部对手桥接。第三方许可见 `.local/models/LICENSE`、`.local/onnx/LICENSE` 和 [JSON 许可](third_party/nlohmann-json-LICENSE.txt)。
