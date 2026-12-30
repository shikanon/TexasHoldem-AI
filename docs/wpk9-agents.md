# V0.9 公开行为适应与独立语言模型对手

要使用 DeepSeek V4.1 Flash 或 Kimi K3.2 Flash，请按[方舟接入说明](wpk9-ark.md)配置专用入口。该入口独立统计上游调用，支持同牌序比较。[实测报告](../reports/wpk9-ark.md) · [交互看板](../reports/wpk9-ark.html)

九人桌统一使用[席位接口](../tools/wpk9_agents/index.mjs)。`adaptive_hu` 只在剩两个活跃席位时尝试调整。`adaptive` 还允许多人共同证据充分的局面。`blueprint` 是外层对战器中关闭调整的对照。另有三种可独立入座的语言模型模式，以及[可选的匿名行为克隆](wpk9-imitation.md)。

## 生命周期和信息边界

```js
import {createAgent,createBudget} from './tools/wpk9_agents/index.mjs'

const budget=createBudget({maxCalls:300,maxUsd:0})
const agent=createAgent({kind:'llm',seat:7,budget,
  endpoint:'http://127.0.0.1:18979/v1/chat/completions',model:'qwen-local'})
// 每个决策等待上一步完成。q、legal 和 base 来自同一合法行动时点。
const reply=await agent.decide({q,legal,base,u,seat:q.seat,sequence})
// 由裁判复核并执行 reply.action。结算及账本通过校验后才更新。
agent.observe({button,bb,sequence,actions,live,saw_flop})
const publicStats=agent.stats()
agent.close()
```

- 每个牌序块、房规、候选版本、轮换和观察者各创建一个新实例。宿主负责固定九席身份。仅允许预算对象跨场共享。换人或换座必须新建实例，接口只处理桌内编号，无法识别坐在同一位置的替换者。
- 每手 `sequence` 从 1 开始连续递增。对所有已结算手调用 `observe`，即使该席没有行动机会。旧收据不重复计数，跳手、改变观察席、并发决策及决策过程中结算均被拒绝。关闭后停止接收决策和收据。
- `q` 来自 Trainer 的 `hand.decide`，包括本人底牌、可见公共牌、公共动作和开局筹码。传给模型的对象逐项构造，排除发牌种子、用户标识、其他玩家底牌、未来牌和训练参数。宿主传入同一行动时点的 `legal` 与 C++ 蓝图回包 `base`。适应模式按独立随机数 `u` 在 [0,1) 内同抽样对比。
- `observe` 的动作必须使用已验证的引擎公开事件。只投影席位、街道、底池、补齐价格、当前下注、最高下注、加注权限和动作。忽略胜负、结算筹码、底牌和摊牌牌面。所有对手统计都排除观察者本人。普通 `llm` 的公开评估统计仅用于事后报告，不用来出牌。

## 公开预测先于调整

[公开画像](../tools/wpk9_agents/profile.mjs)只评估面对正跟注额时的弃、跟、加机会，包括翻前盲注机会。按街道、是否可加注、相对跟注成本和位置分层。先用匿名群体观察收缩到固定先验，再将每席样本向该组收缩，两层的先验强度均为 12。每手所有预测都在该手统计入库之前打分。加注锁定时预测的加注概率为零。

`prediction.population` 和 `prediction.personal` 对同一批行动报告机会数、三分类 Brier 和自然对数损失。两项误差越低越好。`calibration` 按个人模型的最高置信度分为五档，给出分箱样本数、平均置信度与真实命中率。`periods` 分开统计第 1–50、51–100、101 手以后。合并报告时按机会数加权，避免把少量机会的小场次当作同等证据。

[有限调整策略](../tools/wpk9_agents/adapt.mjs)使用 VPIP、PFR 和面对同街同尺寸下注后的弃牌机会。VPIP 是自愿投入翻前筹码的比例，PFR 是有合法翻前加注机会时至少加注一次的比例。已付款且无人加注时的大盲过牌不会增加 VPIP。

| 门槛或情形 | 实际处理 |
|---|---|
| 冷启动 | 翻前 VPIP 与 PFR 各至少 24 次机会，翻后对应尺寸至少 20 次 |
| 置信度 | 基于其他席位和固定先验收缩，再混合本席整体与位置统计。按约两个后验标准差加位置偏移筛选，属于保守启发式 |
| 分类 | VPIP 上界低于 24% 视为紧手，PFR 下界高于 31% 视为高攻击，VPIP 下界高于 42% 且 PFR 上界低于 26% 视为松跟 |
| 风格变化 | 每席近期 12 次与此前 28 次可比翻前机会的 VPIP 或 PFR 相差至少 50 个百分点时，清空该席样本及对应群体计数，重新冷启动 |
| 多人 | 普通开池须所有在局对手有同向证据。隔离加注分别检查跛入者和身后尚可行动者。翻后只在其余所有在局者都已过牌且同向时尝试调整 |
| 风险 | 不能加注、短筹码、总风险过高或固定 100 收费线下禁用。只在已有概率至少 1% 的备选间转移 |
| 幅度 | 单次最多转移 5 个百分点，另受来源概率 20% 和目标概率 50% 的限制。保留原动作集合 |

`reasons` 区分 `insufficient` 机会不足、`uncertain` 分类证据不足、`conflict` 多人意见冲突、`heads_up_only` 仅单挑、`risk` 风险限制、`no_alternative` 无合适备选、`same_draw` 调整后抽样未变和 `changed` 动作确实改变。`signals` 单列触发的策略方向。这些门槛尚未用真实人群验证，预测更准确也不能直接证明收益提升。

### 固定按钮位诊断

```bash
node tests/wpk9_agents_isolation.mjs ../TexasHoldem-Trainer 10000
```

固定 BTN 手牌 Q♥J♠、身前两名跛入者、100 BB 和每人 3 前注。先用 100 手人工构造的已结算行动分别触发紧盲和高反加盲画像。实际续局让两名跛入者都按松跟规则出牌，只切换小盲、大盲的风格。每个风格和首动作使用相同的 10,000 组后续发牌和按席位分配的随机流，后续我方固定使用蓝图。将四个首动作分支的实际净筹码按原策略与调整后的概率分别加权。计入前注和抽水。

| 两个盲位 | 隔离加注 | 隔离后被盲位反加 | 我方进入至少三人翻牌 | 原净 BB → 调整净 BB | 配对差及标准误 |
|---|---:|---:|---:|---:|---:|
| 紧手 | 58.35% → 63.35% | 11.39% → 11.32% | 35.12% → 32.04% | 4.2100 → 4.1986 | −0.0114 ± 0.0194 |
| 高反加 | 58.35% → 53.35% | 52.92% → 53.03% | 24.02% → 23.50% | 6.1164 → 6.2456 | +0.1292 ± 0.0282 |

首动作分支的净贡献以 BB 计。弃牌、跟注、加至 27、加至 46 四项之和为每次到达此局面的平均净收益。

| 场景 | 弃牌 | 跟注 | 加至 27 | 加至 46 |
|---|---:|---:|---:|---:|
| 紧手，蓝图 | −0.0761 | 1.4141 | 1.5824 | 1.2896 |
| 紧手，调整 | −0.0761 | 1.1466 | 1.5824 | 1.5457 |
| 高反加，蓝图 | −0.0761 | 2.4740 | 2.0125 | 1.7059 |
| 高反加，调整 | −0.0761 | 2.9419 | 2.0125 | 1.3672 |

紧盲时增加隔离加注未显示收益改善。高反加时减小隔离加注比例，条件净收益有所提高。历史与前置行动为人为固定，对手手牌没有按真实跛入范围重新抽样，绝对值可能偏高。这些结果只核对单个条件分支，不能外推为整桌 BB/100。分支重放和风格复用同一批牌，标准误以每组牌的加权收益差计算。

## 语言模型模式、预算与审计

| 选项 | 决策可见内容 |
|---|---|
| `kind: "llm"` | 当前行动者投影和独立合法菜单 |
| `kind: "llm_memory"` | 另加该观察者的已结算匿名统计。每席列出 VPIP、PFR、三下注的命中数与机会数 |
| `kind: "llm_prior"` | 另加一项已校验的蓝图参考动作，不传策略概率 |
| `role` | `neutral`、`tag`、`lag`、`station` 分别给出中性、紧凶、松凶、松跟提示。是否具有行为差异应以实测行动判断 |

`llm_memory` 可另开 `summarize: true`，让模型只接收匿名数字统计，返回某一对手下一次面对下注且仍可加注时的弃、跟、加权重。摘要调用看不到当前底牌、牌面或原手牌历史。只对之后手牌的机会打分，按 75% 数值预测加 25% 摘要预测与纯数值预测比较。`summary_prediction` 给出两者同一批机会的分数。默认 `useSummary: false`，摘要不参与出牌。只有预测留出检验有改善，才建议另开实验测试 `useSummary: true`。摘要模式应使用单独的 `llm_memory` 阵容。

动作由模型选择合法编号，离散加注总额依据公开价格、底池和合法上下界计算，与蓝图概率及候选动作无关。另设 `freeSizing: true` 让模型用 `raise_to` 提交合法整数街总额，其他动作用 0。默认开启 JSON Schema，接口不支持时可显式关闭 `structured`。格式或动作错误允许修复一次。超时、仍非法、调用预算耗尽或服务不可用时，零跟注成本过牌，正跟注成本弃牌。回退也算入实际表现。

- 默认总时限 2,800 ms，覆盖摘要、排队、模型响应、解析和唯一一次修复。默认温度为 0，最大输出 128 tokens，不要求内部推理。
- `createBudget({maxCalls,maxUsd})` 在每次发送前同步预留调用和金额，跨所有席位、房间和实验臂复用同一对象。超时或缺失用量时保留整笔预留。外层运行器另可用调用日志跨中断恢复预算。
- 兼容 Chat Completions 的完整端点只允许回环地址 HTTP 或显式 HTTPS。拒绝 URL 中的凭据、查询串、片段和重定向。本地默认不带密钥。通用远端接口使用环境变量 `WPK9_LLM_KEY` 或 `keyEnv` 指定的变量，并要求显式预算和正的 `inputUsdPerM`、`outputUsdPerM`。仅用授权的合成对局。本页的本地模型实验未调用付费服务，方舟实测用量在[单独报告](../reports/wpk9-ark.md)中列出。
- 本地 API 金额为零，未计电力和硬件成本。远端按配置的每百万 token 单价和接口返回用量估算，预留按请求字节上界和输出上限计算。异常计价超过预留时阻止后续调用。服务方真实扣款仍需按账单复核。
- `audit(event)` 可接收任务类别、请求与提示摘要哈希、响应哈希、耗时、用量、最终合法动作或回退原因。不记录凭据与未校验的响应正文。诊断文件另保留可复核的合成输入。统计分开记录原始动作非法率、最终执行非法数、回退原因和延迟分位数。

## 本地模型复现

Apple 芯片 macOS 运行时使用 [llama.cpp b13792](https://github.com/ggml-org/llama.cpp/releases/tag/b13792) 的 MIT 发行包。权重为 [Qwen2.5-0.5B-Instruct 官方 GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67) 的 Q4_K_M，Apache 2.0，491,400,032 字节。模型别名为 `qwen-local`。固定来源、版本与 SHA-256 如下。若已经有相同文件只需校验并启动。

```bash
mkdir -p .local/wpk9-llm
cd .local/wpk9-llm
curl -fL --retry 3 https://github.com/ggml-org/llama.cpp/releases/download/b13792/llama-b13792-bin-macos-arm64.tar.gz -o server.tar.gz
curl -fL --retry 3 https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf -o qwen2.5-0.5b-instruct-q4_k_m.gguf
echo '9a8e82addf5aefb2f08de4264abaa7f9cf4647c045371f86dd74c5feba30abd2  server.tar.gz' | shasum -a 256 -c -
echo '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  qwen2.5-0.5b-instruct-q4_k_m.gguf' | shasum -a 256 -c -
tar -xzf server.tar.gz
./llama-b13792/llama-server -m qwen2.5-0.5b-instruct-q4_k_m.gguf -a qwen-local --host 127.0.0.1 --port 18979 -c 4096 -np 1 -t 4 --no-webui --offline
```

只在两个校验都通过后启动。此配置仅监听本机回环地址，没有设置服务端认证。完成后在启动终端按 Ctrl+C 退出。另开仓库根目录终端运行诊断。无参数运行只生成并校验题库，不发请求。

```bash
make -j1 build/wepoker9
node tests/wpk9_agents_test.mjs
node tools/wpk9_agents/diagnose.mjs > .local/wpk9-llm/problems.json
node tools/wpk9_agents/diagnose.mjs '{"endpoint":"http://127.0.0.1:18979/v1/chat/completions","model":"qwen-local"}' > .local/wpk9-llm/diagnostics.json
node -e "console.log(require('./.local/wpk9-llm/diagnostics.json').summary)"
```

## 200 题实测

2026 年 12 月 29 日用上面固定版本和配置运行中性、无记忆、离散动作测试。20 种行动历史各配 10 套独立合成可见牌，覆盖前、中、后位，翻前到河牌，含多人、短码和已形成边池的局面。每题通过 C++ 校验，各自建立新实例。用其中 20 道另做同题复测和只平移桌内座号的对照，共 240 次本地请求。分位数和用量只统计前 200 题。

| 指标 | 实测 |
|---|---|
| 需要补筹码的 140 题 | 120 弃牌、0 跟注、20 加注 |
| 可过牌的 60 题 | 57 过牌、3 下注 |
| 原始非法、最终非法、修复、超时、回退 | 均为 0 |
| 端到端 p50 / p95 / p99 | 91.14 / 112.05 / 125.68 ms |
| 输入和输出 tokens | 56,225 和 2,980 |
| 完全相同的复测 | 20/20 相同 |
| 所有座号和按钮平移四席，位置与局面不变 | 18/20 相同 |
| 240 次 API 费用 | $0 |

合法率受到结构化生成约束的帮助。零跟注和两次仅换编号就改变动作都值得警惕。该模型可用于检验对手接口与偏差，当前结果不能证明它有竞争力。独立局面成绩不进入正式整桌收益排名。
