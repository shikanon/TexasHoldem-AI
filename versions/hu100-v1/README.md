# hu100-v1 · River v3 基础策略

| 属性 | 固定值 |
| --- | --- |
| 版本 | 1.0.0 |
| 父版本 | 首版 |
| 策略模式 | base |
| 牌局协议 | HU100-50-100-0-0-v1 |
| 引擎 SHA-256 | `a2502d1718952b675219aec935cb940ac5afef5e50dec46aae5d7ecb0303e9c2` |
| 实际权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

## 版本说明

**双人单挑 100 BB 永久基准。** 后续候选始终与本版对照。不得覆盖原归档、移动同名标签或复用版本号。单挑无限注，盲注 50/100，每手重置 100 BB，无抽水、无前注。使用 River v3 compact 的基础策略、两线程 CPU 推理和按概率抽样。未开启自适应、转河牌局部求解，也没有训练新权重。

## 权重来源和用途

原模型来自 [Christian Engel 的 River v3 固定修订](https://huggingface.co/christianengel/river-hunl-rnad-v3/tree/ccbcf991fed64d8834e969f38b323660f5677890)，使用 [compact 转换脚本](../../tools/compact_onnx.py)优化 ONNX 计算图。原版与运行版 SHA-256 不同，分别见 [release.json](release.json)。本地归档保留实际使用的运行版权重、许可、引擎、动态库、源码和构建头文件。

## 评测证据

- [首轮评测与同版本验证](../../reports/hu100-v1.md)。14 个对手、56,000 手固定开发牌，另含两个小样本局部攻击探针。
- [CFR v0.5.3 原菜单](../../reports/cfr-v053.md)和[统一下注菜单](../../docs/cfr-menu.md)。分别 +36.96 和 +38.67 bb/100，共用 50,000 副牌。
- [Slumbot 200BB 扩展测试](../../reports/hu100-v1-slumbot.md)。复用基础权重和出牌代码，采用独立牌局适配器，未混入 HU100 升级判断。

## 已知局限

六个固定河牌子博弈中的平均局部可利用度为根底池的 25.27%。在 threebet_flush 的固定范围中，大盲面对无条件全下弃牌约 97.87%。不将局部计量换算为整局损失。未认证整局均衡、真实人类级别或新版进步。

## 下载与校验

[下载 GitHub Release](https://github.com/shikanon/TexasHoldem-AI/releases/tag/hu100-v1) 中的 `hu100-v1-portable.zip`，用[仓库固定的外层摘要](hu100-v1-portable.zip.sha256)校验。解压外层后按 `RESTORE.md` 操作。内层包由 archive.json 校验，可离线恢复引擎及运行版权重。单独下载 GitHub 自动生成的源码包不含模型。

## 复现边界

本机 Apple Silicon macOS 已离线重编译，产物与原二进制完全相同。运行时请使用 candidate/river-compact.onnx。外部 CFR 权重与 Python 环境单独准备。Slumbot 适配和在线报告在冻结后增加，随仓库评测代码保存，未改写本版压缩包。
