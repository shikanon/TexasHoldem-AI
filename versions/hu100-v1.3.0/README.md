# hu100-v1.3.0 · 河牌混合防守候选

| 属性 | 固定值 |
| --- | --- |
| 版本 | 1.3.0 |
| 场景 | 双人单挑 100 BB（hu100） |
| 父版本 | hu100-v1.2.0 |
| 策略模式 | defense |
| 牌局协议 | HU100-50-100-0-0-v1 |
| 引擎 SHA-256 | `2e7274f11503f353b22268395be6133db0f733ac4da9d03ae81041cf2b8b3767` |
| 实际权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

## 研究候选，暂不晋升

沿用 [1.2.0](../hu100-v1.2.0/README.md) 的 River v3 compact 权重、低内存推理和风险筛选。上游修订及摘要见 release.json，模型许可原文位于包内 .local/models/LICENSE。未训练新模型。每手重置 100 BB，盲注 50/100，无前注、无抽水。

在已经通过原筛选的河牌全下局面上，以公共范围最小化受限最佳响应，在基础模型与原求解策略之间选择一个比例。对手可以采用其他下注方式，局部优化无法保证整局安全。

[本版实测和局限](../../reports/hu100-v1.3.0.md) · [数学与复现](../../docs/river-mixture.md) · [上一版新牌实战](../../reports/hu100-v1.2.0-strength.md)

## 运行

需显式选择 defense。恢复便携包后，在恢复目录运行。

```bash
build/hu batch --model candidate/river-compact.onnx --mode defense --threads 2 --limit-ms 2550 --seed 32781
```

独立 96 个河牌起点上，相比 1.2.0 有 7 个局面退步。永久默认基准仍为 hu100-v1。
