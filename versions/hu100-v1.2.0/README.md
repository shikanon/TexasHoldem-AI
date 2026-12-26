# hu100-v1.2.0 · 低内存河牌防守候选

| 属性 | 固定值 |
| --- | --- |
| 版本 | 1.2.0 |
| 场景 | 双人单挑 100 BB（hu100） |
| 父版本 | hu100-v1.1.0 |
| 策略模式 | defense |
| 牌局协议 | HU100-50-100-0-0-v1 |
| 引擎 SHA-256 | `3f49033d9f46e1087b478112aea053907c891224356c563cea06c96e7286ee2b` |
| 实际权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

## 研究候选，须显式选择

父版本为 [hu100-v1.1.0](../hu100-v1.1.0/README.md)。双人单挑，每手重置 100 BB，盲注 50/100，零抽水、零前注。仍用 River v3 compact 权重，未重新训练。权重来源和许可随父版本，原始修订号记录在 release.json，模型许可原文随包放在 .local/models/LICENSE。永久基准和场景默认值均为 [hu100-v1](../hu100-v1/README.md)。

## 本次变化

基础策略保留独立进程，搜索模型按需启动，同一进程内共享 ONNX 会话。缩小推理批次，将翻前与翻后策略表分开缓存。macOS 发出内存警告时使用较低预算，危急时终止搜索。已有防守策略的触发机会因此改变。基础跟弃概率、求解器和风险筛选按原规则核对。

[内存、时延与历史局面回放](../../reports/hu100-v1.2.0.md) · [防守策略与局限](../../docs/river-defense.md)

## 使用

仓库内按版本选择。便携包恢复后可在恢复目录使用第二条命令。

```bash
python3 -B tools/scenarios.py resolve --players 2 --rules HU100-50-100-0-0-v1 --version hu100-v1.2.0
build/hu batch --mode defense --model candidate/river-compact.onnx --threads 2 --limit-ms 2550 --seed 32781
```

不指定 defense 时保留 base。单桌回放只验证资源占用及实际执行的策略，未证明整局胜率提升。本版本不能用于六人桌或 200 BB 评测。
