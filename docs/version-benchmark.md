# HU100 版本评测

目标是回答三个不同问题。新版本在冻结对手池中是否降低了最坏损失，哪些固定局面变脆弱了，单桌速度是否仍达标。每个版本都要与指定参考版重打同一批牌。不能从不同实验中拿两个平均数相减来判进步。

[首份基线与风险](../reports/hu100-v1.md) · [统计协议](hu100-evaluation.md) · [同菜单实验](cfr-menu.md)

## 日常使用

当前 Mac 已有可复用快照 `hu100-v1`。首次换机器时按 [README](../README.md) 和 [CFR 安装说明](cfr-opponent.md) 准备 compact 权重、Python 3.11、CFR 发布包与只读缓存，构建下列工具。快照含本机构建产物，放在 `.local/bench/versions`，不会入库。替换参考前需先确认其二进制、模式与权重。

```bash
make -j4 eval-test
.local/cfr-env/bin/python tools/scorecard.py history
.local/cfr-env/bin/python tools/scorecard.py verify river-v3-pilot
```

开发完成后为候选创建一次快照。例如使用当前源码和默认 compact 权重运行基础模式，依次做连通性检查和开发评测。版本名与评测名均不得覆盖。用其他权重时在 freeze 指定 `--model PATH`，只接受与 River 接口兼容的权重。使用 `--mode defense`、`--mode river` 或 `--mode hybrid` 时将 jobs 设为 1。

```bash
.local/cfr-env/bin/python tools/scorecard.py freeze next-base --mode base
.local/cfr-env/bin/python tools/scorecard.py run next-smoke --candidate next-base --reference hu100-v1
.local/cfr-env/bin/python tools/scorecard.py run next-pilot --candidate next-base --reference hu100-v1 --profile pilot --jobs 4
```

| 阶段 | 牌序与样本 | 用途 |
| --- | --- | --- |
| smoke | 3 个对手共享固定 32 副 | 检查程序和配对，不能证明进步 |
| pilot | 同源 River、独立 CFR、6 种风格、6 种下注压力共享 2,000 副。另取 32 副分别测两种 LBR | 发现回归、估计方差和正式测试成本 |
| confirm | 上述 16 个对手共享一批新牌，指定每对手副数，候选和参考各打双座 | 在预设规则下评定这个对手池；无法认证整局 GTO |

每轮先单独测时延，再评六个河牌局面，最后打整局。使用本方不同快照分别执行，交替安排对手上场顺序。动作和发牌随机流分别派生，相同牌组在各版本与对手之间对齐。每份日志由 C++ 重新发牌、检查动作、结算与计数。原日志、报告及摘要位于 `.local/bench/runs/<评测名>`。verify 复算文件摘要，能发现缺失和误改，不提供防恶意篡改的签名保证。未写完校验清单的实验不得用于结论。

快照复制可执行文件、候选权重、固定对手权重和 ONNX 动态库。CFR 使用共享适配器与只读资产，在比赛计划和加载器中核验。若公共规则、对手代码、范围更新、相关目标文件或运行库改变，跨版本对照会被拒绝。应固定同一对手实现重新构建两版，再建立新系列。历史系统负载、测量协议不同的性能数字不能直接排序。

## 怎样判定进步

1. 看单桌是否违约。每个版本先发一个新进程冷请求，接着发 300 个固定热请求。其中转河牌共 150 个。对比 defense 时两臂各追加相同的 32 个河牌全下请求。要求每次低于 3 秒，所有请求不超过 10 秒。无效动作、应急出牌、丢失响应与采样内存超 8 GiB 也计失败。连续两小时耐久和高内存压力另行验收。竞技场还会保守地将所有达到 3 秒的本方动作标记失败。
2. 看局部弱点。对六个冻结局面逐项比较受限基础策略的可利用度。若任一处上升超过数值容差 0.0000001 个百分点，暂停认定进步。对局参考的是整套实际出牌逻辑，对 defense 使用[独立全树验证](river-defense.md)额外计算完成求解后的跟弃。其他搜索模式的河牌审计只读取基础权重。离线求解不能替代带实时回退的实战评估。
3. 看整局。对每个对手，把我方收益取相反数作为对手收益，取其中最大值并以零为下限，得到对手池最坏风险 W。用每副牌双座平均计算候选减参考的差值。各家族内等权，再跨家族等权。保留实际触发的超时降级、均匀回退和映射牌局。使用联合按副重抽 2,000 次检查波动，主判定用同时 t 区间。最坏风险之差以两个版本区间端点交叉相减，比较保守。
4. 控制反复比较。第 k 次 confirm 运行先登记，分配总错误率 0.05 / [k(k+1)]，轮内按对手、版本、家族和总体比较做 [Bonferroni 校正](https://www.itl.nist.gov/div898/handbook/prc/section4/prc473.htm)。同系列保留 `.local/bench/looks`。失败尝试也消耗额度。报告兼容字段 `simultaneous95` 的实际置信度至少为名义 95% 的目标，具体预算见 `bonferroni.familywise_alpha`。t 区间为独立牌序下的近似推断，跨手运行压力相关时应另做分块复核。不得看到结果后临时加手或重置预算。
5. 判定只用于这批冻结对手。风险差区间上界小于零且各家族收益差下界都高于 −2 bb/100 才可标记 `improved_on_panel`。如风险差上界低于 +1、各家族仍通过且复杂 P95 至少降低 20%，可标记 `faster_on_panel`，仅说明该轮性能优势。风险差下界超过 +1 或任一家族差值上界低于 −2，标记 `reject`。真实搜索采用率或时限内合格覆盖未达 95%、零方差家族、参考异常、样本精度不足等保留 `inconclusive`。结果不会自动替换线上版本。

确认实验需先根据试跑中的配对标准差、最小实际差异、功效、对手数量与用时确定副数。命令形式如下，N 为已确定的每对手副数。程序最低允许 2,000 副，并不保证有足够功效。两个版本和 16 个对手每副共 64 手，搜索版或 LBR 可能耗时数小时以上。先预算时间和日志空间。确认集由本机临时生成，属于新牌验证，不具备第三方封盲条件。

```bash
.local/cfr-env/bin/python tools/scorecard.py run next-confirm --candidate next-base --reference hu100-v1 --profile confirm --deals "$N"
```

## 河牌的数学口径

在每个固定公共历史上从两侧各 1,326 个组合的范围出发，排除重复和被公共牌阻挡的组合。范围由冻结的参考网络逐步条件化，后续版本不能重新生成。每个决策先对所有兼容对手底牌按到达概率求和，再就本方行动取最大值，避免最佳响应偷看底牌。对两个座位分别计算精确最佳响应净值，和的一半再除以根底池，即表中的可利用度。两人零和定义与 [OpenSpiel 实现](https://github.com/google-deepmind/open_spiel/blob/master/open_spiel/python/algorithms/exploitability.py) 一致。

受限树允许过牌、弃牌、跟注、75% 底池开注、跟注后底池 60% 的再加注、全下，最多两次非全下下注或加注。基础模型未列出的金额按距离投到最近的可用加注档，平局取较小值。此处与同菜单整局实验的线性拆分规则不同。两者都应在新旧版本中保持固定。

用 DCFR 1,600 轮参考策略的双方最佳响应值夹住该局面博弈值。将博弈值区间减去模型面对最优攻击的保障值，得到各座位的最坏情形 EV 损失上下界，单位 BB。它与逐动作错误损失、实际出现频率和全局每百手收益不同。单独的枚举器验证面对全下时的跟弃解和无条件全下攻击。整局 [LBR](https://arxiv.org/abs/1612.07547) 对手基于固定参考网络，在河牌使用两套有限动作集合；它不是针对每个候选重新优化的完全最佳响应。

```bash
build/river_audit --model .local/models/river-compact.onnx > build/local-river.json
build/river_audit_verify .local/models/river-compact.onnx build/local-river.json
```
