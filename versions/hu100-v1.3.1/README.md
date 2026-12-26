# hu100-v1.3.1 · 河牌首注全下混合防守候选

| 属性 | 固定值 |
| --- | --- |
| 版本 | 1.3.1 |
| 场景 | 双人单挑 100 BB（hu100） |
| 父版本 | hu100-v1.3.0 |
| 策略模式 | defense |
| 牌局协议 | HU100-50-100-0-0-v1 |
| 引擎 SHA-256 | `eae628d9023cc85446ad83d23474d7aea6a827e857f932bf8b9d51db0183bf1f` |
| 实际权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

## 研究候选，暂不晋升

沿用 [1.2.0](../hu100-v1.2.0/README.md) 的 River v3 compact 权重、低内存推理和风险筛选。上游修订及文件摘要见 release.json，模型许可见包内 .local/models/LICENSE。未训练新模型。每手重置 100 BB，盲注 50/100，无前注、无抽水。

仅当对手本街第一次行动便直接全下且此前没有下注时才允许混合。我方先下注再面对全下，沿用 1.2.0。防守选择与具体发牌编号无关。首次实验中最大的已知退步消失，仍有个别受限局面退步，尚无整局强度提升的充分证据。永久默认基准保持 hu100-v1。

[本版实测和局限](../../reports/hu100-v1.3.1.md) · [混合数学和复现](../../docs/river-mixture.md) · [1.3.0 退步分析](../../reports/hu100-v1.3.0.md)

## 运行

恢复便携包后，在恢复目录显式选择 defense。

```bash
build/hu batch --model candidate/river-compact.onnx --mode defense --threads 2 --limit-ms 2550 --seed 32781
```
