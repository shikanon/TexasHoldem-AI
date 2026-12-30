# WPK9 v1.0 · 九人桌离线训练与评测

**状态为研究系统已实现，默认实战策略不变。** 本目录保存可独立运行的配置。引擎仍使用项目原有九人桌规则，未更改 HU100 正式基准或现有场景路由。

[开始训练](../../docs/wpk9-lab.md) · [实测数据](../../reports/wpk9-v1.md) · [交互式看板](../../reports/wpk9-v1.html) · [预设](config/)

| 阶段 | 实现 | 验收入口 |
|---|---|---|
| v0.5 | [同牌裁判、封存和恢复](../../tools/wpk9/run.mjs)、[逐手复核](../../tools/wpk9/ledger.mjs)、[统计](../../tools/wpk9/metrics.mjs) | `make wpk9-smoke` |
| v0.6 | [分位置教材与风格](../../tools/wpk9/opponents.mjs)、[OpenSpiel / GTOpen](../../docs/wpk9-external.md)、[蒙特卡洛权益对手](../../tools/wpk9_equity/index.mjs) | pilot、panels |
| v0.7 | [翻前训练](../../tools/wpk9_train.cpp)、[断点](../../tools/wpk9_train_checkpoint.hpp)、[分层查找](../../src/multi_refinement.cpp) | refine、rules |
| v0.8 | [选择性搜索与续局对照](../../docs/wpk9-search.md) | search、search-validation |
| v0.9 | [公开信息适应与语言模型](../../docs/wpk9-agents.md)、[行为模仿](../../docs/wpk9-imitation.md) | adapt、long-action、llm-batch |
| v1.0 | [训练联赛](../../tools/wpk9/cycle.mjs)、[报告与版本复核](../../tools/wpk9/report.mjs) | quick-league、league、guarded |

从根目录执行 `make wpk9-check`。完整留出研究用 guarded，快速开发用 league。归档中的 `wpk9-1.0` 和 `wpk9-1.1` 是实验文件格式标识。后者支持翻前近似、行为模仿、独立权益估计，并统一选择性搜索跳过时的抽样。
