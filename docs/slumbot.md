# Slumbot 200BB 外部评测

[前 256 手](../reports/hu100-v1-slumbot.md) · [独立 1,024 手](../reports/hu100-v1-slumbot-1024.md) · [当前策略说明](../versions/hu100-v1/README.md) · [官方 API 示例](https://slumbot.com/sample_api.py)

## 比较边界

线上牌局由 Slumbot 发牌，盲注 50/100、起始筹码 20,000。服务器以 client_pos=0 表示大盲、1 表示按钮位。用本街累计投入表示加注。客户端只向模型提供己方底牌、可见公共牌、按钮位置和已经发生的动作。归档中的 HU100 控制器限定 10,000 筹码，因此为外部测试单编译 [200BB 适配器](../tools/slumbot_player.cpp)。它复用已冻结的 game、common、river 三个编译单元、ONNX Runtime 和权重，使用同一分布计算和抽样规则，不调用在线求解器。

该入口只支持 hu100-v1 的基础策略，未调用任何人类账户或真实资金平台。它会验证编译单元、模型、运行库及首版清单。后续版本要另外确定可比的适配实现和版本身份。当前策略评测时的二进制和权重位于 `.local/bench/versions/hu100-v1/`，公开归档的独立恢复目录适合离线推理，复算线上报告还需要仓库的适配器和日志。

## 离线验证

```bash
make slumbot-test
.local/cfr-env/bin/python -B tools/slumbot_report.py .local/slumbot-v1-256
```

验证脚本会重新计算每个行动节点的决策分布与抽样动作，独立回放下注、弃牌、摊牌和结算，核对服务器逐手累计字段。校验清单绑定记录文件。模型对照测试使用 `.local/graph` 里的 Python ONNX Runtime。无需再次访问服务器。

默认输出与已归档的 256 手 JSON 保持兼容。新场次取得完成回执后，加上 `--include-baseline` 可单独计算相对自对弈的收益和区间。以下命令只读取指定目录，不会开启比赛。

```bash
.local/cfr-env/bin/python -B tools/slumbot_report.py .local/slumbot-v1-1024 --include-baseline
```

### 如何处理意外中断

完整场次的服务端计数在每次换会话后从头核对。若请求超时，客户端记录到达的手数、已采样的动作数与会话号。回放器按该记录对齐随机抽样流。只要有一次网络中断，报告就附带 `interruption_audit`。设已完成手数 n、实际净筹码 W、中断请求数 k，每次最多可能遗失一手。按漏掉的每手净损益极端值 ±20,000 筹码，均值的上下界为 (W ± 20,000k) / (n + k) bb/100。这只能描述漏记的影响，不能代替采样置信区间。

若进程意外退出且保留首段计划和日志，可在补样前写入带时间、摘要、剩余手数和独立种子的分段登记，按 `tools/slumbot_segments.py` 进行双段校验。首段本身若已有请求错误，该工具会拒绝合并。缺失首段原始日志时整组排除。任何时候都不得补写完成回执。

## 单独开一场新比赛

运行下列命令会与官方服务通信。每次指定新目录。遵守作者的[匿名研究对战说明](https://github.com/ericgjackson/slumbot2019/issues/49)和[串行请求建议](https://github.com/ericgjackson/slumbot2019/issues/51)。服务条款、可用性或线上策略可能变化，启动前核对最新说明。

```bash
make build/slumbot_player
.local/cfr-env/bin/python -Bu tools/slumbot_match.py .local/slumbot-repeat --hands 256 --seed 202612261705
.local/cfr-env/bin/python -B tools/slumbot_report.py .local/slumbot-repeat
```

种子仅控制本方抽样，不控制服务器牌序。计划在首手前固定，不按盈亏提前停赛。每次仅发送一个请求；会话令牌只保留在内存。遇到中途网络错误避免重发状态不明的动作，记录中断与已抽样次数，退避后重新开始会话。遇到 401、403、429 或累计 8 次异常会中止，缺少完成回执时拒绝发布完整成绩。出现丢失或未结算手牌时，即使补齐完成数也要报告选择风险。初次测试前的连通性请求不计入比赛。

## 指标

主指标为**实际收益**。`observed_winnings` 取每手 `winnings`，由本地牌局回放独立核对。胜负、平局和筹码结算只以实际结果为准。

辅助指标为**相对自对弈收益**。按 [Slumbot 官网 Help 中的 baseline 说明](https://slumbot.com/)和[作者 Eric Jackson 在第 109 楼给出的例子](https://forumserver.twoplustwo.com/29/news-views-gossip/hu-nlhe-bot-beats-pros-49-4-bb-100-a-1647923/index5.html)，`baseline_winnings` 已经是己方本手实际收益减去 Slumbot 用相同座位、相同底牌和公共牌自对弈的收益。例如己方亏 8,000 筹码、自对弈亏 20,000 筹码，相对值为 +12,000。报告直接汇总服务端返回的差额，每个会话分别从零核对 `session_baseline_total`，跨会话合计所有完成手牌。该差额不纳入实际结算，也无需再次相减。API 没有给出完整自对弈动作和采样过程，我们只能验证累计值，无法独立复原其计算或保证方差降低。

## 单位与区间

每个大盲为 100 筹码，两项指标的平均每手筹码数在数值上都等于 bb/100。`mean`、`t95`、`bootstrap95` 均以 bb/100 表示，`sample_sd_bb` 为单手标准差，单位为 BB。辅助指标另给出 `total_chips` 和 `total_bb`。两项指标源自同一批手牌，彼此相关。每项分别报告按手牌独立假设计算的近似 95% t 区间，以及固定座位样本数、在各座位内重抽再合并 10,000 次的 95% 百分位区间。两组区间分别解释，不作联合显著性结论。

相邻两手未使用同一副牌，不能使用 HU100 同牌换座的方差公式。短样本的大底池波动和服务器状态变化会限制区间解释。该测试不并入 100BB 评测池，不替代版本升级判定。
