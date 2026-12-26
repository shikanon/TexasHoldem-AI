# HU100 1.5.0 · 河牌求解与直接全下防守

场景固定为每手 100 BB，50/100，双人无限注，无前注、无抽水。显式选择 `--mode robust`。无跨手学习，无玩家画像。翻前至转牌的出牌与 1.4.0 相同。

```bash
make build/hu
build/hu analyze --mode robust --threads 2 --limit-ms 2550 \
  --model .local/models/river-compact.onnx --seed 51 --hand 5c6d \
  --board AdAs4h4c7d --actions r250,r1125,c,x,r1125,c,x,r2250,c,r5500
```

## 改动范围

[1.4.0 的公开河牌计划](river-plan.md)仍可用 `--mode plan` 复现。新模式保留原下注树、真实筹码、已提交策略锁定和整手回退规则。每次普通求解、扩展求解的停止目标从 0.30% 收紧到 0.10%，最多 3,200 轮。沿用交替更新和折扣遗憾最小化。[DCFR 论文](https://arxiv.org/abs/1809.04040)

若大盲在河牌直接全下，按钮位只剩跟注或弃牌。此时额外查询一次尚未有人行动的河牌根模型，估计每种大盲底牌的全下概率。**只在这个分支修正策略**。过牌后的全下、加注全下及其他下注不使用该修正。正常求解的范围不按全下动作重新筛选，对手保留改变下注的权利。

[安全与嵌套子博弈求解](https://arxiv.org/abs/1705.02955)讨论了子博弈之间的依赖。本版计算的是同一公共河牌根、相同范围和下注树下的数值上界。这里没有求得全局蓝图的逐手安全约束，也没有证明不同扩展分支拼接后仍然满足单次求解上界。

## 跟弃修正如何限制风险

设底池为 P，每方初始筹码为 S。i 指防守手牌，j 指进攻手牌。w、v 分别为河牌行动前的归一化范围，D 表示私牌兼容，sᵢⱼ 取 +1、0 或 −1 表示防守方摊牌胜、平、负。gⱼ 是 River v3 对手模型在根上直接全下的概率。所有金额以筹码计。

1. 跟注相比弃牌的未归一化条件收益为 Gᵢ = Σⱼ vⱼ gⱼ Dᵢⱼ (P/2 + S sᵢⱼ)。若收益为正，目标 yᵢ 为跟注，若为负则弃牌。零到达、零支持或近似平局保留原策略。目标只对该模型条件范围最优。
2. 以 t ∈ [0,1] 将原跟注频率 xᵢ 向 yᵢ 移动。xᵢ(t) = xᵢ + t(yᵢ − xᵢ)。每个进攻手牌的全下反事实价值 Jⱼ(t) = Σᵢ wᵢ Dᵢⱼ [P/2 − xᵢ(t)(P/2 + S sᵢⱼ)]。
3. bⱼ 为修正前该进攻手牌的根最佳响应反事实价值，已包含原全下选项。其余进攻选项不变，所以任一手牌的最佳响应增量不超过 dⱼ(t) = max(0, Jⱼ(t) − bⱼ)。由于 Jⱼ 对 t 仿射且 Jⱼ(0) ≤ bⱼ，dⱼ 单调不减。另一个座位的最佳响应不依赖自身原先的跟弃频率。
4. mⱼ = Σᵢ wᵢ Dᵢⱼ，Z = Σⱼ vⱼ mⱼ。名义范围下的增量上界 R = Σⱼ vⱼ dⱼ / Z。若将兼容后进攻手牌分布 vⱼmⱼ/Z 的 1% 替换成任意可达分布，保持每个 j 的防守条件范围不变，则增量上界为 0.99R + 0.01W，其中 W = max (dⱼ/mⱼ)，只取 mⱼ 大于零的项。**这个界只约束修正带来的额外损失**。它不覆盖修正前求解误差在分布偏移下的变化。
5. 乘以 50/P 换算成局部可利用度的百分点。名义增量最多 0.01 个百分点，压力增量最多 0.10 个百分点，另受原来 0.30% 总限额的剩余空间约束。先尝试 t=1，超出任一上限就二分 32 次，保留通过检查的下端点。允许不调整。上述预算为本项目的保守实验设置。计算使用双精度浮点，极小兼容质量的误差不属于严格区间算术证明。

返回的 `guard_mix` 是 t，`guard_bound_pct` 和 `guard_stress_pct` 为两个增量上界。直接全下时 `gap_pct` 为原求解残差加名义增量上界，其他分支沿用原来的根残差定义。历史金额需要插值、超时、内存压力或无法复现承诺时仍然回退。搜索进程只取得公开状态与全手牌策略表。

## 检查和复现

```bash
make robust-test
make memory-sanitize
build/plan_fixed --mode robust --model .local/models/river-compact.onnx --ranges tests/river_audit_ranges.json
build/expanded_audit --mode robust --model .local/models/river-compact.onnx --ranges FILE
build/river_stress --model .local/models/river-compact.onnx --ranges FILE
```

FILE 是由公开河牌起点组成的 JSON 数组，包含 id、button、board、actions、native_reach。对手在河牌之前的策略不传给决策进程。压力测试只在河牌切换脚本，精确处理脚本下注金额。错弃、错跟分别是保持加注不变、仅改选另一种终止行动的期望机会成本。先对兼容的对手底牌积分再判断收益正负。到达频率和策略都可能变化，机会成本不是对该对手的完整最佳响应。

以下命令依赖本地冻结的版本目录和相同的对手资产。输出目录使用新名称。第一项产生新牌序，第二项复用第一项选出的前 16 根，第三项使用独立新牌序。不要将多个进程的离线吞吐当作单桌延迟。

```bash
python3 -B tools/expanded_study.py NEW_PANEL --candidate hu100-v1.5.0 --jobs 3
python3 -B tools/river_stress.py NEW_PANEL NEW_STRESS
.local/cfr-env/bin/python -B tools/plan_match.py NEW_MATCH \
  --candidate hu100-v1.5.0 --reference hu100-v1.4.0 --deals 128 --opponents cfr
.local/cfr-env/bin/python -B tools/plan_match.py NEW_MATCH --verify
```
