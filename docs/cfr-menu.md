# 同下注菜单对照实验

本实验测量双方在相同下注尺度约束下的换座收益。对方始终使用 [CFR-NLHE-6max v0.5.3](https://github.com/dberweger2017/CFR-NLHE-6max/releases/tag/v0.5.3) 完整发布策略。对照条件只改变我方的可执行动作，发牌前确定，不按赛后查表结果筛除任何手牌。

| 对手参数 | 我方 | 对方 |
| --- | --- | --- |
| `--opponent cfr` | 本来可执行的动作 | 官方 K50 策略及 v2 下注菜单 |
| `--opponent cfr-menu` | 基础模型概率投影到 v2 菜单 | 同上，保留映射和均匀回退 |

同菜单实验仅允许 `--mode base` 和可选的 `--old base`，可以指定不同的基础模型权重。基础模型每次按真实公共历史推理。当投影改变实际动作时，竞技场清除原动作的提交缓存。带搜索的模式还需要同步更新每个底牌组合的历史概率，因此本实验拒绝这些模式。

## 菜单与概率

[官方菜单](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/blueprint/abstraction.py#L79-L148)在双方都可加注时提供最小加注、跟注后底池的 0.5、1、1.5、2 倍加注和有条件的全下。各档按跟注后的本街已投入金额加上向下取整的增量，截到合法区间后去重。全下增量超过两倍跟注后底池且不属于唯一合法加注时，菜单不额外提供全下。可过牌时不提供弃牌。每个对方行动点都用官方返回的菜单核对 C++ 实现，规则不一致即中止。

固定投影版本 `cfr-v2-linear-v1`。保留弃牌、过牌、跟注及已有加注档的概率。若有概率 $p$ 的加注目标 $x$ 落在相邻档 $L<U$ 之间，将 $p(U-x)/(U-L)$ 加到 $L$，$p(x-L)/(U-L)$ 加到 $U$。高于最大可选档的概率全部分到最大档。总加注概率不变，档内插值保持加注金额的期望，截断会改变期望。投影后在新分布上用原本的同一次均匀抽样决定动作。

日志首尾写入 `menu_projection`。每手 `menu_trace` 与我方 `decisions` 逐项对应，依次记录历史事件下标、原始策略中菜单外动作的概率质量、其中超过最大档的质量。两项质量以每次决策的总概率为分母，表示模型分布受到的约束程度。`decisions` 的第五项为实际动作在投影后的概率。`cfr_trace` 和 `external_actions` 仍只统计对方的真实查询。

## 复现

先按[对手安装说明](cfr-opponent.md)备好上游环境、策略权重、只读缓存和 `build/cfr_deals`。下列命令在仓库根目录执行。比赛目录须未使用过。

```bash
make -j4 build/hu build/mine
clang++ -O2 -std=c++20 -Iinclude -isystem .local/include tests/cfr_menu.cpp src/cfr.cpp build/game.o build/common.o -o build/cfr_menu_test
.local/cfr-env/bin/python -B tests/cfr_menu_test.py
.local/cfr-env/bin/python tools/cfr_match.py .local/menu-repeat --jobs 8 --opponent cfr-menu --seed 202612261617
.local/cfr-env/bin/python -B tests/verify_cfr_match.py .local/menu-repeat --menu --workers 8 --sample-every 1
.local/cfr-env/bin/python -B tests/cfr_menu_probability.py .local/menu-repeat --every 100
```

单测使用上游原生规则和菜单核对双方按钮位、各街及非标准尺度。整局回放核对实际动作与结算。最后一条命令每 100 副取一副，换座两手均复查。它重新向 `hu batch` 请求我方基础策略，用独立的 Python 插值和官方菜单核对本方选中动作的概率与两项质量。仅复核新版本，不重抽动作，也不重算对方查表概率。

## 结果解释

同一批牌可比较自由下注和受限下注，按每副牌双座均值之差计算区间。相同牌序的两次实验不能合并为独立样本。对正式迭代应提前固定规则、种子组和样本量，使用新牌序验证。报告同时列出整体收益、两项投影质量、对方映射与回退率。即使完全共用菜单，也可能遇到未覆盖或零权重的表项。实验无法单独分离映射造成的因果影响、证明所有表项策略等效或给出整局可利用度。

## 首次实测

在与[原始对战](../reports/cfr-v053.md)相同的 50,000 副牌上复算，各自 10 万手。原版与同菜单版共享牌序，合计仍只有 50,000 个独立观测。对照方案在看过原始成绩后确定，结果仅供探索。

| 本方策略 | 收益 bb/100 | 双侧 95% 配对 t 区间 |
| --- | ---: | ---: |
| 原始下注 | +36.96 | [+28.86, +45.06] |
| 共用 v2 菜单 | +38.67 | [+30.54, +46.80] |
| 同菜单减原始 | +1.71 | [−4.26, +7.69] |

新实验中，CFR 的 238,884 次决策有 237,923 次直接命中、0 次映射、961 次均匀回退。本方 244,015 次决策中平均 16.75% 的概率需要重分配，其中占全部概率的 0.96% 超出最大档。全场保留 833 手发生回退的牌局。结果支持本方在此菜单下对完整发布版有优势，无法确定收窄下注档位的净效应。每副牌双座收益差重抽 2,000 次，95% 百分位区间为 [−4.20, +7.66]。

[同菜单汇总](../reports/cfr-v053-menu.json) · [双方菜单和结算全量复核](../reports/cfr-v053-menu-replay.json) · [500 副牌投影抽查](../reports/cfr-v053-projection.json) · [配对差](../reports/cfr-v053-menu-comparison.json)

比较工具要求两个目录均保存完整的 cfr.jsonl、report.json、rust-replay.json。将两次回放的标准输出分别重定向到各自的 rust-replay.json。

```bash
.local/cfr-env/bin/python tools/cfr_compare.py .local/cfr-match-v053 .local/cfr-menu-v053
```
