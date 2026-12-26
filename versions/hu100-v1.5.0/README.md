# hu100-v1.5.0 · 河牌求解精度与有风险上限的首注全下防守

| 属性 | 固定值 |
| --- | --- |
| 版本 | 1.5.0 |
| 场景 | 双人单挑 100 BB（hu100） |
| 父版本 | hu100-v1.4.0 |
| 策略模式 | robust |
| 牌局协议 | HU100-50-100-0-0-v1 |
| 引擎 SHA-256 | `b04d5e0f1c4e7b07bc717f9e00c571ab5aee7a03526d1eef5143c7313188b9fb` |
| 实际权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

## 河牌求解精度与直接全下防守，研究预发行

每手重置 100 BB，盲注 50/100，无抽水、无前注。沿用 [1.4.0](../hu100-v1.4.0/README.md) 的 River v3 compact 权重。原始权重的仓库、修订和摘要见 release.json。模型许可为 MIT，版权归 Christian Engel，原文在恢复目录内的 .local/models/LICENSE。没有重新训练模型。

新增 `robust` 模式。将公开河牌计划的局部目标收紧至 0.10%，迭代上限 3,200。面对大盲直接全下，依据原模型的全下概率调整跟弃，并同时检查原范围与小幅范围偏移下的额外风险。仍然使用公共历史，保留之前已提交策略。基础模式和 1.4.0 的 `plan` 模式保留。

相同的 48 个新河牌局面上，1.4.0 至本版平均受限可利用度从 0.7153% 降至 0.5007%，47 项改善。旧六项的直接全下退步已修复，但两项略降。固定打法脚本与 CFR 实战的收益点估计均下降，尚无整局进步证据。河牌性能样本采用率 74.8%，不满足正式晋升目标。详见[评测报告](../../reports/hu100-v1.5.0.md)与[数学边界](../../docs/robust-river.md)。

## 运行

下载本版本 portable.zip，按 RESTORE.md 恢复后在 restored 中显式选择策略。仅下载 ONNX 不会启用新策略。预编译程序适用于 Apple Silicon，最低部署目标为 macOS 27.2。

```bash
build/hu analyze --mode robust --model candidate/river-compact.onnx --threads 2 \
  --limit-ms 2550 --seed 51 --hand 5c6d --board AdAs4h4c7d \
  --actions r250,r1125,c,x,r1125,c,x,r2250,c,r5500
```
