# 多范围河牌防守 · HU100 1.6.0 RC1

[评测约定](../reports/hu100-v1.6.0-protocol.md) · [整局结果](../reports/hu100-v1.6.0.md) · [代码](../include/hu/multi_range.hpp)

## 同一段历史的三个解释

每手独立。每个河牌前公开动作只计算一次 River v3 的 1,326 组合策略表，三个假设复用同一张表。实际下注金额决定后续筹码、底池和合法动作。菜单外下注只近似该次行动的概率，网络历史编码仍会使用相邻桶。河牌及后续牌不会提前输入网络。对手范围只使用公开数据。

设 d 是防守方手牌的原生到达率。针对对手的每手底牌，设原生模型的合法动作概率为 p，菜单大小为 n，以合并同金额动作后的菜单为准。三组假设分别累乘整个河牌前历史。

- 原生。沿用 p。缺失的下注尺寸按两侧概率线性插值。
- 分散。在每手底牌的合法菜单上计算 sqrt(p) 并除以整行平方根之和。加入 4% 均匀行动，尺寸缺失时插值变换后的概率。
- 弱化下注尺寸。保留原有总加注概率，在所有合法加注档之间平分。再混入 35% 均匀行动。过牌、跟注和弃牌同样混入均匀行动。

只允许对方有一次介于两个非全下金额之间的菜单外加注。无法覆盖的历史、资源不足或求解未达标，按既有控制器回退，不重新解释本手已执行的策略。缓存的键包含完整公开根、双方筹码和防守座位，不包含某手实际底牌。

## 选择防守策略

对手手牌 j 与防守方相容的总质量为 m[j]。对每个假设 k，令其对手权重为 r[k]，令 Z[k] = Σ r[k,j]m[j]。混合时先用 Z[k] 归一化，再按 0.60、0.25、0.15 求和。两手牌相容时的联合权重是 d[i] 乘上述结果。进入 DCFR 前再转回单方归一化表示。防守方范围保持不变。

在同一棵宽树上分别求解原生方案与混合方案。对手知道自己的手牌。固定防守策略后，给定手牌 j 时最佳响应的反事实收益 c[j] 只依赖防守方的权重和策略。求解器已将防守方到达率乘入这个数值。对每组假设，防守策略变化给进攻方增加的最佳响应收益按下式计算，单位为起始底池的百分点。

    Δ[k] = 100 × Σ r[k,j] × (c混合[j] − c原生[j]) / (Z[k] × pot)

只有 Δ[0] ≤ 0.15、Δ[1] < 0、Δ[2] < 0 时选择混合方案。两个候选均要求求解目标不超过 0.10%。通过检查的初始计划直接复用。这里是两个候选之间的风险控制，不是遍历所有策略的极小极大求解。三个先验概率分布的任意凸组合也满足增量不超过 0.15 个百分点，因为同一防守策略的对手最佳响应价值对相容联合权重线性。不能保证真实对手属于这个集合。

以上比较只约束初始宽树、首注全下修正前的单座风险。全下修正使用独立的原有约束，菜单外河牌下注按已锁定的本方策略扩树。离线报告对修正后的初始宽树另做直接枚举。两项上限的单位与范围不同，不能简单相加，均不能直接当作整局收益。

## 决策诊断

- `multi_delta_pct` 按原生、分散、弱化尺寸的顺序给出三种增量。
- `multi_used` 指选择了混合方案。应同时核对 `source=experimental_dcfr`，避免将之后超时的方案计入采用。
- `ok_multi_approx` 和 `approximate=true` 标明采用了单次历史金额插值。整局计数中将其单独列在成功采用内，排除在 `certified_local` 外。旧模式保持原来的检查。
- `unsupported_history`、`multi_incomplete` 和 `timeout` 均须保留在收益分母内。

## 复现

执行 `make multi-test` 检查先验、相容质量、采样、结算与完整性。候选模式需显式选择。常规 HU100 出牌接口维持 100 BB，Slumbot 的 200 BB 初始筹码通过专用程序传入基础和搜索进程。

```bash
make build/hu build/mine build/multi_audit build/slumbot_multi
build/hu analyze --mode multi --threads 2 --limit-ms 2550 --seed 3 \
  --hand AhKd --board Ts4d9d8c2s --actions r400,c,x,x,x,x
D=.local/multi-fresh
mkdir "$D"
for opponent in river maniac; do
  seed=527193480011
  if test "$opponent" = maniac; then seed=72402863103; fi
  build/hu arena --mode base --model .local/models/river-compact.onnx \
    --opponent "$opponent" --seed "$seed" --threads 2 --deals 1024 --output "$D/$opponent.jsonl"
done
python3 -B tools/multi_audit.py "$D" > "$D/audit.json"
python3 -B tools/multi_audit.py "$D" --score-only > "$D/rescore.json"
cmp "$D/audit.json" "$D/rescore.json"
```

整局配对评测使用已冻结的两个版本及指定 CFR v0.5.3 缓存。运行新测试会使用新牌流。保留本地原始记录时，可用以下命令只读验算原比赛。公开结果不包含 Slumbot 会话凭证和完整私牌记录。

```bash
.local/cfr-env/bin/python -B tools/plan_match.py .local/v16/paired --verify
python3 -B tools/multi_evidence.py cfr .local/v16/paired
python3 -B tools/multi_recheck.py .local/v16/paired
python3 -B tools/slumbot_pair16.py .local/v16/live --verify
python3 -B tools/multi_evidence.py slumbot .local/v16/live
```

本候选用 `plan_match.py`、`slumbot_pair16.py`、`multi_audit.py` 和显式指定 `--mode multi` 的单桌测试分别验证。常规发布评分流程中的基础模式检查不覆盖多范围求解，不能据此晋升版本。
