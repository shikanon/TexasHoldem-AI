# WPK9 九人桌离线实验室

在本地 Trainer 上比较不同策略、保留每次失败和训练断点。只在合成现金桌运行。没有自动接管客户端、发送牌谱或切换正式打牌策略的步骤。

[结果看板](../reports/wpk9-v1.html) · [首轮实测](../reports/wpk9-v1.md) · [版本卡](../versions/wpk9-v1/README.md) · [全部配置](../versions/wpk9-v1/config/) · [命令入口](../tools/wpk9.mjs)

可选的[方舟对手](wpk9-ark.md)支持 DeepSeek V4.1 Flash 和 Kimi K3.2 Flash，单独使用 `ark` 命令会产生上游请求。参见[同牌序复盘](../reports/wpk9-ark.md)和[交互看板](../reports/wpk9-ark.html)。普通联赛不调用方舟。

## 从一次对战开始

在仓库根目录使用 Node 24、C++20、Make、Python 3 和相邻的 `../TexasHoldem-Trainer`。如位置不同，先导出 `TRAINER_DIR`。首次编译若缺少 JSON 头文件，先运行 `bash tools/setup_json.sh`。九人桌不依赖 HU 的 ONNX 模型。外部策略数据随源码存放，运行时只编译本机执行器。

```sh
make wpk9-smoke
node tools/wpk9.mjs catalog
node tools/wpk9.mjs chart .local/wpk9-runs/preflop.json
make wpk9-check
```

冒烟配置覆盖六套房规、四种阵容和两个版本，逐手复核 2,304 手。输出在 `.local/wpk9-runs/smoke/index.html`。可直接用浏览器打开或打印。全量检查含原有 WPK9 回归、训练续跑、外部对手、隐私隔离、模拟 LLM 故障、联赛和账本反例，不请求云服务。

## 继续迭代

```sh
make wpk9-cycle UNTIL=1
make wpk9-cycle UNTIL=2
make wpk9-status
node tools/wpk9.mjs season .local/wpk9-runs/league .local/wpk9-runs/review-2.html
node tools/wpk9.mjs export .local/wpk9-runs/league .local/wpk9-runs/best-2.json 2
```

`UNTIL` 是期望达到的总代数。一次指定 4 会顺序跑到第 4 代。相同命令可恢复中断，只重打未完整落盘的块或尚未写完的训练代。导出文件列出每个房规的在位策略、引擎和权重指纹，不复制二进制。可以指定旧代导出，把其中对应房规的 `policy` 作为新赛季的 `baseline` 或新实验的一个 `arms` 条目。权重路径仍指向原档案，保留原目录。

| 赛程 | 用途 | 预设规模 | 自动换版 |
|---|---|---|---|
| [quick-league](../versions/wpk9-v1/config/quick-league.json) | 验证中断恢复和代际衔接 | 1 档，最多 4 代 | 不会 |
| [league](../versions/wpk9-v1/config/league.json) | 默认开发赛季，查找弱点 | 6 档，每档每代增加 16,384 次训练发牌，最多 12 代 | 每档只打 2 个留出块且没有校准，不会 |
| [guarded](../versions/wpk9-v1/config/guarded.json) | 带独立校准的完整筛查 | 房规 0，每档每代增加 65,536 次发牌，40 块校准，每代 40 块留出，最多 4 代 | 各门槛全部通过才更新研究参照 |

```sh
make wpk9-cycle WPK9_LEAGUE=.local/wpk9-runs/guarded WPK9_SCHEDULE=versions/wpk9-v1/config/guarded.json UNTIL=1
node tools/wpk9.mjs status .local/wpk9-runs/guarded
```

要把普通与混合续局一起放入候选池，用 [search-league](../versions/wpk9-v1/config/search-league.json)。它会更新翻前参数，同时让两个搜索候选和训练结果参加同一套选拔。只有开发前两名进入验证，不能保证搜索一定入选。整轮可能比默认赛程耗时长得多，尤其是串行留出。J 已用于上一轮校准，新赛季对它只能作为同家族复测。

```sh
make wpk9-cycle WPK9_LEAGUE=.local/wpk9-runs/search-season WPK9_SCHEDULE=versions/wpk9-v1/config/search-league.json UNTIL=1
```

扩大正式实验时先复制赛程，设置 `room_ids`、牌序种子、迭代次数和独立块数，再选择新目录。六档分别计分，不从优势房规借用证据。旧测试集被查看后只能用于回归。新赛季若复用同一个独立家族，只能称同家族新牌序复测。程序可约束本赛季的来源隔离，无法知道研究者在别处读过哪些结果。

### 一代如何工作

1. C++ 训练器从上一代断点继续六档翻前自博弈。保持累积遗憾、平均策略统计和随机数状态。用 `open_to` 设置针对开池的训练分支，0 代表常规训练，18 代表 3 BB。前注另计。
2. 每档有独立的对策搜索。固定在位策略和其他七席，只调整第九席，测试反制者。另一组开发对局把反制者放回陪练阵容。从第二代开始加入上代候选及反制者组成的历史桌。该有限搜索不能证明不存在其他反制。
3. 在新翻前权重上成对调整 8 类公开局面的防守、加注和尺度系数，保持原概率为零的动作不变。按上轮验证集的负贡献优先安排局面。额外策略可放在 `variants`，如旧轻量版叠加适应。只有带 `weights` 的候选使用新训练的细分表。
4. 开发排名按主桌差值的 50%、各桌平均差值的 25%、最差桌差值的 25% 合成。先过滤不稳定候选，前两名再在验证牌序选出一个。训练和验证阶段允许查看结果。选择写入 `selection.json` 后才进入同牌留出。小样本排名只用于选人。
5. 留出只比候选和在位策略。留出成绩不进入下一代偏移量或局面选择。通过才把候选作为下一轮该房规的研究参照。未通过或证据不足都保留在位策略。失败候选仍保存在 `development`，可用于后续训练和排查。

`league.json` 冻结训练器、策略源文件、评测逻辑、Trainer 输入、外部数据和赛程。每代包含 `training/{state.bin,strategy.json,training.json}`、各房间的 `counter/train/validation/holdout`、选型、决策与 `complete.json`。后代关联前代摘要。状态命令复算已完成代的各阶段、选择和晋级，发现变更即停。校验和用于发现不一致，不抵御掌握写权限的人整体重写档案。切换二进制、改赛程、换机器或迁移绝对路径时新建赛季，保留原运行环境以便复核。

## 做独立的消融试验

```sh
make wpk9-setup wpk9-weights
cfg=versions/wpk9-v1/config
out=.local/wpk9-runs
node tools/wpk9.mjs run "$out/pilot" "$cfg/pilot.json"
node tools/wpk9.mjs run "$out/refine" "$cfg/refine.json"
node tools/wpk9.mjs run "$out/search" "$cfg/search.json"
node tools/wpk9.mjs verify "$out/search" --inputs --ledger
node tools/wpk9.mjs compare "$out/studies.html" "$out/pilot" "$out/refine" "$out/search"
```

运行命令自动导出 `results.json`、`results.csv` 和 `index.html`。若对战已完但缺报告，运行 `node tools/wpk9.mjs report 目录`。用 `compare 新页面.html --league 联赛目录 实验目录 ...` 加入代际结果。`season` 将历代每个房规的留出数据连同当时的晋级原因汇总到新看板。输出不覆盖旧文件。需要观察内存时，可用下列命令启动新批次。

```sh
node tools/wpk9/profile.mjs .local/wpk9-runs/rss.json run .local/wpk9-runs/profile versions/wpk9-v1/config/smoke.json
```

约每 200 毫秒对命令及其子进程采样，汇报 RSS 之和的采样峰值。共享页可能重复计数，短暂峰值可能漏采，不含独立启动的模型服务。正式时延测量用单桌，其他重负载停稳后复测。多并发结果仅估吞吐和筛查效果。

| 配置 | 对照 |
|---|---|
| [pilot](../versions/wpk9-v1/config/pilot.json) | A 八席同源、B 混合、C 双席替换、D 镜像。受测席为基础策略或训练前先验 |
| [panels](../versions/wpk9-v1/config/panels.json) | B 和启用近似查表的 P、移除松凶的 C1、移除松跟的 C2、匿名模仿 I、两名 18 BB 的 E 和全员 100 BB 的 Efull |
| [rules](../versions/wpk9-v1/config/rules.json) | 六档 B、C、H，基础策略、细化翻前、公开历史适应 |
| [refine](../versions/wpk9-v1/config/refine.json) | 只换我方翻前策略，比较基础、普通细分、面对 3 BB 开池专项 |
| [search-validation](../versions/wpk9-v1/config/search-validation.json) | 对照关闭搜索、普通续局、混合续局。另有 [search](../versions/wpk9-v1/config/search.json) 完整账本及[移除两席](../versions/wpk9-v1/config/search-pressure.json)复测 |
| [adapt](../versions/wpk9-v1/config/adapt.json) 和 [long-action](../versions/wpk9-v1/config/long-action.json) | 连续 200 或 400 手，Fbase 紧手不变、F 中途从紧到极凶、Fadapt 改为适应者。关闭、仅单挑启用、多人共同证据启用 |
| [llm](../versions/wpk9-v1/config/llm.json) 和 [llm-batch](../versions/wpk9-v1/config/llm-batch.json) | 本机模型的 48 手接线检查和 8,640 手分组回放。先启动本地服务，查看每批真实调用和回退 |

### 牌桌与对手

默认 3/6 盲注、100 BB 起始、无保险、无抓盲。房规 0、1、2 每人前注 3，3、4、5 每人前注 6。每组三档依次为见翻牌才收 3%、每手收 3%、底池达到 100 收 100。前两档向下取整，最多 18 筹码。默认结转余额，只有不足强制投入才补至初始筹码。可切换 `reset` 逐手复位或 `no_rebuy` 缺码即停。提前结束的场次计入描述性收益，不进行长度不一致的配对推断。

B 按受测席左侧开始依次放置两种翻后规则配合的翻前表、外部抽象和风格陪练。实际顺序为 `gtopen, cfr_wide, guide_draw, cfr_narrow, guide, gtopen_draw, lag, station`。按块循环换邻座，块内按轮换改变座位和私牌分配。B 在定义上含规则回退。C 把最后两席换成宽树对手。J 使用两个紧型、两个松型蒙特卡洛权益估计对手和两个外部 CFR、两个教材对手。每个估算席只看本人私牌与公共牌，用 48 轮均匀未知范围近似翻后权益，不能把这类近似称为求解器均衡。

- [教材型策略](../tools/wpk9/opponents.mjs) 参考[极策 GTO 翻前指南](https://www.geecegto.com/blog/gto-preflop-strategy-guide)的分位置思路。自行排序 169 类、按 1,326 组合加权和边界混合。九席率先开池目标依次为 10%、11.5%、13%、15%、18%、22%、42.5%、35%、0。小盲补齐单列，大盲无人入池直接收池。具体矩阵、面对再加注和翻后都是本项目规则。
- [外部求解与数据来源](wpk9-external.md) 说明 OpenSpiel 窄树与宽树、四份 GTOpen 表、筹码和下注尺度近似。固定费用两档没有对应表，GTOpen 席翻前全部回退。外部 CFR 训练在房规 0，跨房规标外推。看板的近似匹配统计新投影，筹码近似可能与之重叠。
- [训练与搜索](wpk9-search.md) 说明细分支持、回退、五种续局和预算。1.1 对选择性搜索返回的概率沿用同一公共抽样，跳过的相同节点与基础策略一致。`experiment.changed` 为引擎内部抽样比较，不能当作外层实际改动作总数。
- [适应和 LLM](wpk9-agents.md) 说明隔离、角色、输出格式、预算以及本地服务启动与权重校验。默认赛程不启动模型，不付费。单个语言模型批次一次只跑一个并发。通用接口通过环境变量读取密钥，费用基于用户给出的费率。方舟专用入口也可读取 macOS 钥匙串，另记上游 Token 用量。请求前先落盘预算，断线和未确认的调用仍占用上限。失败后使用合法基础动作并保留记录。模型服务未启动时请先检查连接，不能把回退场次解释成有效模型对战。
- [行为模仿](wpk9-imitation.md) 随附合成样本模型，支持有授权的匿名公开动作。若更换，设置实验的 `clone` 路径，另起批次。未用真人历史训练。

自定义实验用 `custom` 声明八个顺时针席位，`lineups` 列出要运行的阵容，`arms` 至少两个版本。可用 `guests` 命名另一个冻结策略。配置中的相对引擎和权重路径从仓库根计算。只使用受信任的配置，配置可以指定本地可执行程序。完整字段见[参数校验](../tools/wpk9/config.mjs)。

## 如何判断是否提升

- 首要指标是实收净筹码 ÷ 6 ÷ 手数 × 100。单手盈利、百手盈利与摊牌胜出分开。百手按同一场连续、不重叠的 100 手统计。位置、首个决策的翻前路径和首次翻后决策人数用于诊断，条件收益受进入路径影响。净贡献用全部手数归一化。
- 每个牌序块合并所有轮换。对版本差值报告独立块上的配对 t 区间。看板中的双侧 95% 区间只描述对应预设对照。`blocksFor5` 以单侧 5%、80% 功效和目标差 5 BB/100 估算单项比较所需总块数。正式筛查按阵容、比较方向、指标、房规和预先安排的代数保守校正，不能看到有利结果就提早停止。
- 正式检查要求每场百手、九轮换、余额结转、单并发、每档至少 40 个独立块。主桌提升下界大于 0。每张强度桌的相对提升下界高于 −2。每张桌的最差 5% 百手平均损失增量上界不超过 5 BB。整块重采样、两版分别重排尾部，并与逐块剔除估计同时检查。零方差、证据不足或未校准时不晋级。净收益下界是否为正另判。
- 参照和候选均须无超时、受测决策最大耗时低于 3 秒、回退率不超过预设比例，默认 20%。压力桌的外部查表也按此比例检查。校准用单独牌序测基础和先验两个固定探针在压力桌相对主桌的差。两者校正后上界均低于 0，才有该桌整体更难的证据。校准结论局限于这两套策略和具体阵容。不能按某个对手名称认定实力。
- `verify` 从各块重新计算指标。加 `--inputs` 还要求当前运行环境与归档一致。加 `--ledger` 从种子重建牌序、核对可见信息、按原动作重新走 C++ 裁判、复算补码、边池及余额，不重问模型。默认为节省磁盘的逐手摘要，须事前设 `history: "ledger"` 才有完整结算记录。
