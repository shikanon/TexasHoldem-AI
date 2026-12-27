# 微扑克九人桌 v0.2.0 离线研究版

**当前可从九人发牌打到净额结算，跨手结转并按用户 ID 和物理座位累计统计。** 本版本独立于 HU100。限满九人、52 张无限注现金局、每席前注、无抓盲、无鱿鱼、发一次。尚未获得可晋级的九人整局权重。所有演示用合成玩家和合成牌。

[技术方案与评测门槛](wepoker9-technical-design.md) · [规则约定](../versions/9max-wepoker/plan-v3.md) · [交互式固抽算例](wepoker9-fee-lab.html) · [本轮验证报告](../reports/wepoker9-v0.2.0.md)

## 本地运行

从此工作区根目录运行。依赖 C++20、Node 24、Python 3 和现有 JSON 头文件。首次缺少头文件时可运行 `bash tools/setup_json.sh`。九人版无需下载 HU100 模型或启动网页服务。把环境变量设为本机的 Trainer 检出目录即可。程序只读加载其 TypeScript 发牌与行动模块。

```bash
export TRAINER_DIR=/Users/bytedance/Documents/TexasHoldem-Trainer
make -j1 build/wepoker9
node tools/wepoker9_demo.mjs "$TRAINER_DIR"
node tools/wepoker9_match.mjs "$TRAINER_DIR" '{"ante":3,"mode":"fixed100","hands":2,"iterations":6000,"budget_ms":1350}'
make -j1 wepoker9-check TRAINER_DIR="$TRAINER_DIR"
```

- [三手演示](../tools/wepoker9_demo.mjs)固定发牌和大部分动作，验证毛池 98、100 和一手河牌面对全下的跟注枚举。同一对手跨大盲、小盲和按钮，最后读取合计入池和加注次数。
- [无脚本配对](../tools/wepoker9_match.mjs)让一个 AI 席对八个 Trainer 规则对手，再把该席换为规则策略重打。两边各自结转净额，仅在下一手不足强制注时补回指定起始深度。指定 `ante` 为 3 或 6，`mode` 见下表。可调 `seed`、`hands`、`rotations`（1–9）、`depth_bb`、`iterations`、`budget_ms` 和 `continuation`。轮换复用牌序，同一块内的牌局有关联。此工具不计保险。
- `make -j1 wepoker9-test` 只跑 C++ 和 Python，`wepoker9-check` 另跑原生好友桌、进程故障、保险和 SQLite 等测试。受限于机器共享安排，本轮只做轻量验证。

## C++ 无界面接口

[build/wepoker9 的源码](../tools/wepoker9.cpp)读取 JSONL，每行一条请求，返回一行结果或 `error`。字段白名单按操作区分，拒绝重复键与身份字段。位置从 0 到 8 顺时针，按钮由调用方给定。每席金额用整筹码，`stack` 为交强制注前余额。强制注不足、缺座和多次发牌暂不支持。每手只能选一个收费模式。

| 字段 | 可用值 |
|---|---|
| `profile` | `wpk9-each-1sb` 或 `wpk9-each-1bb` |
| `mode` | `flop_only` 见翻牌收 3%，`every_hand` 每手收 3%，均封顶 3 BB。`fixed100` 退回未跟注后合计满 100 收一次 100 |
| `rounding` | `floor`、`nearest`（半筹码向上）、`ceil`。比例抽水全手取整一次。固抽时此项保留，金额固定 |
| `allocation` | `proportional` 按各池毛额比例和最大余数分摊，或 `main_first` 主池优先。真实分摊方式待核 |
| `actions` | 按顺序的 `[物理座号,动作]`，动作为 `f`、`x`、`c`、`r12` 等。加到额是本街累计活注，不含前注 |
| `board` | 已公开的 0、3、4 或 5 张公共牌，按顺序连写。多人全下且已结算时提供完整五张 |
| `request_id` | 可选非负 int32，请求成功时回显。常驻进程自动生成 |

下面是一手可复算的牌。河牌面对 23 全下，跟注后毛池 100。即使本席四条 A 确定赢牌，跟注相对弃牌仍损失 23。第二行用于核验真的跟了之后的派彩。第三行按公开信息求翻前策略，不需要底牌。

```bash
build/wepoker9 <<'JSONL'
{"op":"decide","profile":"wpk9-each-1sb","mode":"fixed100","rounding":"floor","allocation":"proportional","sb":3,"bb":6,"button":8,"stack":[600,600,600,600,600,600,600,600,38],"actions":[[2,"f"],[3,"f"],[4,"f"],[5,"f"],[6,"f"],[7,"f"],[8,"r12"],[0,"f"],[1,"c"],[1,"x"],[8,"x"],[1,"x"],[8,"x"],[1,"x"],[8,"r23"]],"board":"AcAd2s5h9c","seat":1,"hole":"AsAh","seed":17,"iterations":128,"budget_ms":300}
{"op":"settle","profile":"wpk9-each-1sb","mode":"fixed100","rounding":"floor","allocation":"proportional","sb":3,"bb":6,"button":8,"stack":[600,600,600,600,600,600,600,600,38],"actions":[[2,"f"],[3,"f"],[4,"f"],[5,"f"],[6,"f"],[7,"f"],[8,"r12"],[0,"f"],[1,"c"],[1,"x"],[8,"x"],[1,"x"],[8,"x"],[1,"x"],[8,"r23"],[1,"c"]],"board":"AcAd2s5h9c","show":[null,"AsAh",null,null,null,null,null,null,"KdKh"]}
{"op":"solve","profile":"wpk9-each-1sb","mode":"fixed100","rounding":"floor","allocation":"proportional","sb":3,"bb":6,"button":8,"stack":[600,600,600,600,600,600,600,600,600],"actions":[],"board":"","seed":17,"iterations":64,"budget_ms":350,"continuation":"rollout"}
JSONL
```

**settle**　只接受已关闭的下注。摊牌的 `show` 为九项数组，未弃牌者填两张手牌，其余填 null。弃至一人时全填 null。输出 `paid` 已剔除退款，`won` 为净派彩，`net` 为本手牌局净额，`next_stack` 为结转筹码。每个池保留资格、赢家、费用与按席派彩。先扣费，再从按钮左侧顺时针分配平分零头。旧版 `build/wepoker9_replay` 继续只作公开回放与比例预览。

**solve**　不接收私牌，输出本手根节点的混合策略。各行 `prob` 按 `actions` 对齐，`visits` 为该类别实际样本数。`training_delta_vs_first` 是训练时动作收益相对首个候选动作的样本均值，单位为筹码。训练中其他席策略持续变化，不能把这些数值当作独立评测收益。

**decide**　只额外接收行动者 `seat` 和 `hole`。返回动作、诊断及可用的概率。普通求解不读取本席底牌，执行时才选择对应行。单独估算低样本保底动作时使用本席手牌。参数 `iterations` 为 1–1,000,000，`budget_ms` 为 1–2,400，`seed` 为非负 int32。任一上限先到就停止，最多保留 160,000 个遗憾表记录。宿主 [Worker](../tools/wepoker9_worker.mjs) 单请求串行，默认 2,800 ms 监护，最长设置为 9,000 ms，异常时销毁旧进程并合法过牌或弃牌。宿主若同时停调，仍需外部监护。

## 求解方法与后续训练

[搜索实现](../src/multi_search.cpp)借鉴[外部采样 MCCFR](https://papers.nips.cc/paper_files/paper/2009/file/00411460f7c92d2124a67ea0f4cb5f85-Paper.pdf)。每轮固定策略，九席中仍有行动权者分别更新。更新席枚举候选动作，对其他席抽样，整轮后统一应用遗憾。根节点累计平均策略。翻前根节点保留 169 类，翻后按牌力百分位分 32 档，其余席当前街响应使用 16 档。翻后抽象尚未充分表达听牌与阻断牌。

1. 从 1,326 个组合中排除与已知公共牌冲突的项。逐行动按当街可见信息更新各席组合权重，当前似然是可审计的启发式函数。整组九手牌碰撞时整组重抽，保留弃牌者牌张移除。河牌只需跟弃且只剩两人时，独立枚举一名对手的可行手牌，忽略弃牌席对该条件分布的影响。
2. 本街最多新增两次下注或加注。固抽根节点枚举 1–3 名跟注者的座位组合，考虑已投入、全下上限和退款，追加最多 24 个[临界候选额](../include/multi/threshold.hpp)。跟注将直接结束牌局且最佳情况下仍亏损时，移除跟注，保留可行加注。
3. `continuation=checkdown` 为协议默认，后续街过牌。无脚本对局默认 `rollout`，后续每街允许一次下注及跟弃。续局每席仅用其手牌和当前公开牌，重新采样 12 次估算对随机一手的权益，再按启发式模拟多人行动。两种估值共用[净结算](../src/multi_settlement.cpp)，均未把未知保险费率带入训练。当前没有九人全局均衡保证。
4. 目标行少于 32 次访问时，使用最多 128 组相同发牌逐动作估值。此时本街模型只考虑跟弃，新增下注增量不超过跟齐后底池一半。按相对首个动作的均值减一个标准误选择，少于 16 组则优先合法过牌或弃牌。该门槛是实验参数。用时与采纳率需一起看。

[批量导出](../tools/wepoker9_study.py)按每种前注、收费和深度生成 13 个局面，包括开池、多人平跟、挤压、大盲防守、面对再加注和四人翻牌，逐个比较两种续局。每个文件保存完整公开输入与输出，最后写入带摘要的清单。只接受新目录。可用 `--depth all` 扩展到 50、100、200 BB 和混合深度。短测只验证运行和概率归一化，禁止把低访问量的行当作正式策略表。

```bash
python3 -B tools/wepoker9_study.py build/new-study --iterations 24 --depth 100
```

## 对手与保险

[Trainer 桥接](../tools/wepoker9_trainer.mjs)从好友桌 `begin` 开始跟踪。每次按座位生成白名单请求，异步回包再验轮次和动作。下注结束后用 `hand.settle()` 生成终局证据，通过 [SessionStore](../tools/wepoker9_session.mjs) 提交，再用 `hand.balances(receipt)` 查余额。该路径独立完成净派彩，同一份余额禁止再调用 Trainer 的毛派彩。详见[演示](../tools/wepoker9_demo.mjs)。

- SQLite 默认驻内存，传入本地文件路径才会持久化。每手用来源、场次 ID 和手号去重，序号从 1 连续增长。同手冲突拒收。整手收据、余额与对手统计同一事务写入。每席交强制注前余额必须等于上手该 ID 余额加显式调整。新入座和身份未知者标为 `new_or_unknown`。只用来源内稳定的匿名用户 ID 字符串和物理座位，库中不保存底牌、登录凭据或昵称。
- [统计模块](../tools/wepoker9_stats.mjs)按来源、观察者、规则、用户 ID、相对位置和指标隔离，排除本席和未知身份。VPIP 以有翻前决策的手为分母，PFR 以有合法加注机会的手为分母。另含 3-Bet、4-Bet、面对 3-Bet 弃牌、持续下注、面对持续下注弃牌、摊牌及尺度分组。可指定 Beta 先验均值和强度，得到后验及标准差。
- `db.shadow(...)` 仅研究九人开局后剩两人、河牌前位过牌且面对下注可反加的场景。对当前本席枚举可能的胜、平、负，按对方弃、跟、加分别计算下注后遇加注即弃相对于过牌的差额范围。只查询相同对手、位置、规则、精确毛池及下注额的过往应对。三个响应的初始伪计数各为 2，至少 30 个样本且保守分数为正才列为复核项，`applied` 固定为 false。该分数只作研究筛选。应在提交本手前查询，回测使用独立空库按时间顺序推进。
- [保险模块](../tools/wepoker9_insurance.mjs)的 `chooseInsurance` 只接收当时报价。1–2 outs 满池，3–4 半池，0 或 ≥5 跳过。缺失、过期或无法精确匹配也跳过。先用报价的可保基数和选项，实际保费与赔付单列为外部钱包。多池同街重叠承保拒收，已买未赔付确认时整手暂不提交，零赔付也要填 0。报价与赔付由本地回放提供，未模拟平台费率。当前假设赔付不超过保额。
