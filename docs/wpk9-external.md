# WPK9 v0.6 独立求解器对手

本模块为本地九人桌研究提供两份 OpenSpiel 全街对手和四张 GTOpen 翻前表。它们共用项目的公共牌桌规则，不读 WPK9 策略权重或其他席位私牌。所有策略均为本地生成。两种 OpenSpiel 对手属于同一算法族。GTOpen 与两种翻后规则拼接时，翻前也只算一个来源。对手强度需另行实测。

## 运行已冻结策略

在仓库根目录执行。C++20、项目现有 JSON 头文件和 Node.js 即可运行，实测 Node 24。Python、Rust 及上游库只用于离线重建和可选深度审计。

```bash
bash tools/setup_json.sh
make build/wepoker9 build/wepoker9_replay
bash tools/wpk9_external/build.sh
node tests/wpk9_external.mjs
```

只测试两种 OpenSpiel 可加 `--cfr-only`，加测主房规可用 `--main-only`。测试核对[冻结摘要](../tools/wpk9_external/data/SHA256SUMS)，逐行检查分布、遍历 UTG 的 1,326 种手牌，核对四条街、重复手牌、按钮轮转、短码、树外动作、未见回退与固定随机数。每张 GTOpen 表的全部路径都交给 `build/wepoker9_replay` 核对。若要固定本地指纹，先编译再开始同牌对局，不要在对局中途重建程序或更换策略。

[Node 接口](../tools/wpk9_external/index.mjs) 供同一桌串行调用。每个并行任务自建实例并在结束时关闭。

```js
import {createExternal} from './tools/wpk9_external/index.mjs'
const engine = createExternal({strictStacks:false, timeoutMs:2800})
try {
  // q 是 hand.decide 的投影，legal 是本次行动的 {call,raise,min,max}
  // u 是宿主给本次决策分配的 [0,1) 均匀数
  const result = await engine.decide('cfr_wide', q, legal, u)
  console.log(result.action, result.actions, result.prob, engine.identity)
} finally {
  engine.close()
}
```

- `cfr_narrow`、`cfr_wide` 始终用当前完整公开动作重建实际牌局。返回 `seen`、`average_updates`、`infoset`、`training_iterations`、`actions` 和 `prob`。缺行时 `fallback="unseen"`，免费过牌，需付费则按牌力档和价格跟弃。窄树面对便宜价格的跟注门槛为第 5 档，其他为第 8 档。宽树分别为第 7、11 档，档位从零计，便宜表示跟注额的三倍小于当前底池。若房间超出训练设置，`out_of_room` 标出前注或费用变化。短码按实际余额与加注权算合法动作，`stack_projection` 标出起始筹码偏离 100 BB。
- `gtopen` 仅查翻前，`approximate=true`。按 UTG 相对位置和完整行动路径精确匹配，拒绝将树外尺寸近似地映射到最近一档。默认只在所有起始筹码均为 50–200 BB 时借用 100 BB 的表，有偏差时返回 `stack_projection=true`。开启 `strictStacks` 后仅全员恰好 100 BB 才可用。路径缺失、尺寸不合法、固定门槛抽水、其他盲注或翻后返回 `null`，调用方另接固定规则。对支持的比例房规，资产缺失会抛错。
- `identity` 包含已加载的策略路径、SHA-256、版本和训练参数，OpenSpiel 还记录 CLI 摘要。其他进程故障、超时、动作不一致和模型损坏抛错。宿主须记录真实查表命中、缺失和外推，不能把回退算作求解命中。

## OpenSpiel 全街自博弈

调用 [OpenSpiel 2.0.2](https://pypi.org/project/open-spiel/2.0.2/) 的 [ExternalSamplingSolver](https://github.com/google-deepmind/open_spiel/blob/master/open_spiel/python/algorithms/external_sampling_mccfr.py)，采用 SIMPLE 平均策略。发行包算法未改，两个算法源文件的摘要嵌入各表。手牌生成、信息抽象和牌桌封装分别见 [state.cpp](../tools/wpk9_external/state.cpp)、[abstraction.hpp](../tools/wpk9_external/abstraction.hpp)、[train.py](../tools/wpk9_external/train.py)。

| 项目 | 窄树 | 宽树 |
|---|---|---|
| 训练种子与牌序种子 | 719663 / 719664 | 719977 / 719978 |
| 迭代与按席遍历 | 40,000 / 360,000 | 50,000 / 450,000 |
| 有平均策略支持的信息集 | 934 | 5,977 |
| 牌力分档与翻前位置 | 11 档，5 组位置 | 15 档，9 个位置分开 |
| 翻前每类牌 20,000 次随机摊牌 | 对 3 名随机对手 | 对 5 名随机对手 |
| 翻后仅用当前可见牌 | 对 1 人采样 48 次 | 对 2 人采样 64 次 |
| 翻前和翻牌主动加注 | 约 2/3 池 | 1/3、3/4 池、全下 |
| 转牌及河牌主动加注 | 约 2/3 池 | 转牌 1/2、1 池及全下，河牌 1/2、1.5 池及全下 |
| 每街主动加注上限 | 2 次 | 3 次 |

加注份额以跟注后的底池为基数，目标裁至合法上下限并去重。加注上限约束自身菜单，其他席可输入任意合法金额。训练每手固定 600 筹码，盲注 3/6，逐人前注 3。见翻牌后抽 3%，向下取整、封顶 18，按比例分摊，不含保险。每次遍历预抽一副牌，只有摊牌才用完整牌面结算。翻前分档按 169 类牌的具体组合数加权。翻后估值仅依赖本席私牌和已公开牌。抽象忽略部分下注历史，SIMPLE 多人平均策略也有近似，收益不能解释成完整博弈的均衡保证。

### 重建训练

从根目录执行。Python 3.12 环境与依赖放在 `.local/`，`train.py` 独占新文件名，拒绝覆盖已有检查点。跨标准库的随机抽牌序列可能不同。新种子可通过 `--seed` 指定，牌序种子自动加一。训练以每 5,000 轮为间隔保存，冻结采用最后一轮，无按收益挑选。命令生成新文件，不换掉对战中的发布表。

```bash
D="$PWD/.local/wpk9_external"
python3.12 -m venv "$D/venv"
export PYTHON="$D/venv/bin/python"
"$PYTHON" -m pip install -r tools/wpk9_external/requirements.txt
bash tools/wpk9_external/build.sh train
export PYTHONPATH="$D"
"$PYTHON" -B tools/wpk9_external/train.py --tree narrow --seed 719663 \
  --iterations 40000 --checkpoint 5000 --out "$D/rebuild-narrow"
"$PYTHON" -B tools/wpk9_external/train.py --tree wide --seed 719977 \
  --iterations 50000 --checkpoint 5000 --out "$D/rebuild-wide"
cmp "$D/rebuild-narrow-40000.json" tools/wpk9_external/data/narrow.json
cmp "$D/rebuild-wide-50000.json" tools/wpk9_external/data/wide.json
```

用 `"$D/spiel9" "$D/rebuild-wide-25000.json"` 可单独加载中期检查点，按行读写 JSON。CLI 输入与 [Worker](../tools/wepoker9_worker.mjs) 的 `decisionInput` 一致，单行上限 256 KiB，可附带整数 `request_id`。CLI 按输入种子选动作，Node 对局使用宿主给定的 `u` 从同一概率分布重采样。Node 不发送牌堆、额外手牌、未来公共牌或对手标签。

## GTOpen 九人翻前表

基于 [GTOpen 固定提交 cce6233](https://github.com/MatthewPDingle/GTOpen/tree/cce623385cd9bf05868a8c05e0715b678b62ad06)，遵循上游 [Apache-2.0 许可](https://github.com/MatthewPDingle/GTOpen/blob/cce623385cd9bf05868a8c05e0715b678b62ad06/LICENSE)。[构建程序](../tools/wpk9_external/gtopen.py) 校验源码归档与原文件摘要，在 `.local/` 内解包和标注两处本地改动，保留上游许可。仓库中只提供项目适配和本次生成的策略数据，不分发第三方源码、网络权重或可执行文件。OpenSpiel 同样使用 [Apache-2.0](https://github.com/google-deepmind/open_spiel/blob/master/LICENSE)。

1. [原有导出器](../tools/wepoker9_gtopen.py) 与项目裁判核对起始账本。逐人前注为 3 或 6，分别对应 36 或 63 筹码起始池。GTOpen 的可下注筹码为 99.5 或 99 BB，死前注另付，SB/BB 已付活盲再扣除。每个前注档单独求解见翻牌抽费和每手抽费。
2. 上游 `rake_of` 原先按浮点数计算，适配后先还原筹码，再按 3% 向下取整，原有 3 BB 封顶和弃牌时退还未跟注部分的处理继续生效。训练表按模型叶端底池收费。真实对局由项目裁判按最终底池扣费。翻后网络输入仍是名义费率和封顶，无法精确预测未来每次取整和边池。
3. 采用有限翻前树。禁主动平入，开到 18，随后再加注至 54、162、全下。目标达到筹码的 80% 时改全下。一旦有人平跟本轮加注就不再挤压，4-bet 起仅允许此前加注者再加注。最后两项在本地调整上游动作树，用以控制 CPU 成本。此树不限制对局裁判。
4. [Rust 适配器](../tools/wpk9_external/gtopen.rs) 实际执行每表 46 轮 CPU DCFR，不剪枝，3 个计算线程。每 5 轮刷新双人 v4、三人 v1 翻后网络，使用精确双人类别对战胜率表及阻牌修正。多人底池的 `coupled_deck_v1` 采用潜在牌力采样，四人以上按过牌摊牌近似。完整多人阻牌相关性没有精确求解。参见[上游技术说明](https://github.com/MatthewPDingle/GTOpen/blob/cce623385cd9bf05868a8c05e0715b678b62ad06/docs/technical_reference.md#preflop-continuation-model)。
5. 每次求解有 3,209 个节点，其中 1,550 个为决策节点。仅保存已有非弃牌动作不超过两次的 248 条决策路径，覆盖首入、面对开池、开池加冷跟和直接反加后的部分决策。每路径 169 类，共 41,912 行。每行用 16 位累计概率存储混合策略。座位按 UTG 起顺时针编号，路径编码示例 `0r18.1f.` 表示 UTG 开到 18、UTG+1 弃牌。高低牌点以 2 为 0、A 为 12，同花编号为高点 × 13 加低点，非同花互换位置。

表中 `gaps` 为平均策略在这个受限近似博弈中的逐席最佳响应增益，单位 BB/手。它和 `evs` 都是模型内部诊断，不能当作实际净收益。每表只有 46 次迭代，未宣称收敛或达到 GTO。

### 从源重建和独立审计

需要 Python 3.12、Rust 1.98 以上及 Cargo。实测使用 rustc 1.101.0。第一次运行下载固定的 GitHub 源码归档和 Cargo.lock 依赖。只跑冻结表无须联网。编译和求解均在工作区内完成，不启动 HTTP 服务。

```bash
D="$PWD/.local/wpk9_external"
export CARGO_HOME="$D/cargo"
python3.12 -B tools/wpk9_external/gtopen.py --build --iterations 46
for t in tools/wpk9_external/data/gtopen-*.json; do
  cmp "$t" "$D/${t##*/}"
done
bash tools/wpk9_external/audit.sh
```

还可用 `--ante 3 --mode flop_only` 单独求解某一表。省略 `--build` 可复用已编译程序，迭代数为零仅检查树规模，1 到 5 轮只测速。完整重建结果留在 `.local/wpk9_external/`。使用 `--build` 会重新解包固定上游副本，避免在该副本内保存个人改动。上游使用本机指令集编译，跨平台比较时先核对配置和逐行概率，再检查二进制指纹。

可选 [Rust 审计](../tests/wpk9_external_audit.rs) 以每张表的实际配置重建相同动作树，逐节点通过独立 JSONL 裁判核对行动席、各席已投入筹码和实际底池。每表核查 117 个弃牌终局、1,542 个翻牌或全下叶端，以及从 0 到 5,400 筹码每个整数底池的应收费用。这里检查的是结算规则和转换，不对翻后模型估值准确性背书。

## 单独启用翻前近似压力实验

[投影模块](../tools/wpk9_projection/index.mjs) 不改变前面的 `gtopen` 对手。它只在原表查找失败后考虑近似路径。建议使用单独的阵容名，例如 `gtopen_project`。给每个工作进程创建一次投影实例，用原对手的文件摘要核验索引，关闭时由宿主释放原有外部引擎。

```js
import {createProjection} from './tools/wpk9_projection/index.mjs'
const projected = createProjection(engine)
const response = await projected.resolve(q, legal, u, v => rule('guide', q, view, v, evaluate))
```

1. `source='direct'` 表示原接口返回策略。它仍可能带有 `stack_projection`，表示直接查的是相同行动路径、相同座位和不同深度的 100 BB 研究表。
2. `source='projection'` 表示原接口未命中，采用按座位、行动顺序、弃跟加语义完全相同的先验。只用抽去尺寸的路径建索引，真实金额始终保存在 `actual_path`，源行在 `infoset`。例如实际有人开到 34，来源表开到 18 时再加到 54，实际建议仍按 3 倍加到 102。若无法保留整个合法菜单，放弃近似。字段 `projection=true` 独立于 `stack_projection`。
3. `source='rule'` 表示调用上层规则。回退原因保存在 `reason` 和 `fallback`，包括无同语义分支、尺寸超限、筹码过浅或过深、投入过大、菜单不合法和主动降权。遇到未建模的平入、额外跟注或再加注，不会捏造来源行。翻后可由上层直接执行指定翻后规则，保持翻前覆盖分母不变。

近似仅适用于原来四套房规。开启 `strictStacks` 时，非 100 BB 的近似同样禁用。行动者和已跟注或加注席的手前深度限定为 30–300 BB。开池需在 2–6 BB 内，再加注目标需为上次下注的 1.8–5.4 倍。排除超过行动席可下注筹码 60% 的历史投入、待跟金额对应的总投入和新加注目标。保留宿主真实跟注价格和合法上下限。

`confidence` 是人为固定的使用权重，不是统计置信度。取各涉及席手前深度相对 100 BB 的绝对二进制对数偏差最大值 D，各次实际加注倍数相对来源倍数的绝对二进制对数偏差之和 S，以及其余未弃牌且不在 50–200 BB 内的席位数量 N。使用权重为 `0.95 × exp(−0.32 D − 0.40 S − 0.06 N)`，低于 0.35 时禁用。其余情况由 `resolve` 按该权重选择先验或规则，对两个分支分别把随机数重新映射到完整的 [0,1) 区间。返回的 `prob` 描述选中先验时的条件动作分布。只想检查先验可调用 `await projected.decide(q,legal,u)`，不可用时返回 `null`。

```bash
node tests/wpk9_external_projection.mjs
node tests/wpk9_external_coverage.mjs ../TexasHoldem-Trainer 3
```

后一个命令复跑开发用 B 桌的前三个块。每次翻前既查原表又旁路试算投影，但实际只执行原对手。分别报告原表命中、满足近似条件、权重采纳、规则回退和原因。该诊断固定原行动轨迹，不能替代新阵容真实对打。把最后一个参数改为 40 可覆盖先前试跑的全部 B 桌牌序。


在[开发用 B 桌配置](../versions/wpk9-v1/config/pilot.json)种子 291251201、40 个块、每块 100 手、9 次轮换下，保持原对手动作不变得到以下覆盖诊断。每一行是 36,000 手回放，分母为两名 GTOpen 席实际遇到的翻前请求总数。

| 受测版本 | 请求数 | 直接查表 | 额外采用近似 | 规则处理 | 直接与近似合计占比 |
|---|---:|---:|---:|---:|---:|
| current | 77,079 | 4,158 | 25,951 | 46,970 | 39.06% |
| prior | 76,832 | 4,372 | 26,591 | 45,869 | 40.30% |

当前版 46,970 次规则处理里，21,530 次是语义路径缺失，12,099 次按权重回退，8,914 次超出涉及席深度范围，另有尺寸、承诺筹码、菜单及最低权重限制。不能把近似采纳计入原表直接命中率。
