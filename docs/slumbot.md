# Slumbot 200BB 外部评测

[本版成绩](../reports/hu100-v1-slumbot.md) · [当前策略说明](../versions/hu100-v1/README.md) · [官方 API 示例](https://slumbot.com/sample_api.py)

## 比较边界

线上牌局由 Slumbot 发牌，盲注 50/100、起始筹码 20,000。服务器以 client_pos=0 表示大盲、1 表示按钮位。用本街累计投入表示加注。客户端只向模型提供己方底牌、可见公共牌、按钮位置和已经发生的动作。归档中的 HU100 控制器限定 10,000 筹码，因此为外部测试单编译 [200BB 适配器](../tools/slumbot_player.cpp)。它复用已冻结的 game、common、river 三个编译单元、ONNX Runtime 和权重，使用同一分布计算和抽样规则，不调用在线求解器。

该入口只支持 hu100-v1 的基础策略，未调用任何人类账户或真实资金平台。它会验证编译单元、模型、运行库及首版清单。后续版本要另外确定可比的适配实现和版本身份。当前策略评测时的二进制和权重位于 `.local/bench/versions/hu100-v1/`，公开归档的独立恢复目录适合离线推理，复算线上报告还需要仓库的适配器和日志。

## 离线验证

```bash
make slumbot-test
.local/cfr-env/bin/python -B tools/slumbot_report.py .local/slumbot-v1-256
```

验证脚本会重新计算每个行动节点的决策分布与抽样动作，独立回放下注、弃牌、摊牌和结算，核对服务器逐手累计字段。校验清单绑定记录文件。模型对照测试使用 `.local/graph` 里的 Python ONNX Runtime。无需再次访问服务器。

## 单独开一场新比赛

运行下列命令会与官方服务通信。每次指定新目录。遵守作者的[匿名研究对战说明](https://github.com/ericgjackson/slumbot2019/issues/49)和[串行请求建议](https://github.com/ericgjackson/slumbot2019/issues/51)。服务条款、可用性或线上策略可能变化，启动前核对最新说明。

```bash
make build/slumbot_player
.local/cfr-env/bin/python -Bu tools/slumbot_match.py .local/slumbot-repeat --hands 256 --seed 202612261705
.local/cfr-env/bin/python -B tools/slumbot_report.py .local/slumbot-repeat
```

种子仅控制本方抽样，不控制服务器牌序。计划在首手前固定，不按盈亏提前停赛。每次仅发送一个请求；会话令牌只保留在内存。遇到中途网络错误避免重发状态不明的动作，记录中断与已抽样次数，退避后重新开始会话。遇到 401、403、429 或累计 8 次异常会中止，缺少完成回执时拒绝发布完整成绩。出现丢失或未结算手牌时，即使补齐完成数也要报告选择风险。初次测试前的连通性请求不计入比赛。

## 指标

主指标使用每手实际 winnings。每个大盲为 100 筹码，所以平均每手净筹码的数值等于 bb/100。按普通独立手牌的近似 t 区间报告波动，另固定座位样本数，各自重抽再合并 10,000 次。服务器的 baseline_winnings 字段仅用于核对累计值。相邻两手未使用同一副牌，不能使用 HU100 同牌换座的方差公式。短样本的大底池波动和服务器状态变化会限制区间解释。该测试不并入 100BB 评测池，不替代版本升级判定。
