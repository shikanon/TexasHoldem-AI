# 九人桌接入火山方舟

[首轮对照报告](../reports/wpk9-ark.md) · [打开实测看板](../reports/wpk9-ark.html)

使用方舟北京区标准按量 API。对照实验每次只换 G 桌一个模型席。受测策略、另外七个对手、发牌种子、座位和起始筹码保持一致。DeepSeek 和 Kimi 分别打完整对照，互相看不到对方的请求和回答。

| 命令名 | 版本 | 模型 ID |
|---|---|---|
| deepseek | DeepSeek V4.1 Flash | `deepseek-v4-1-flash-261214` |
| kimi | Kimi K3.2 Flash | `kimi-k3-2-flash-261221` |
| both | 先运行 DeepSeek，再运行 Kimi | 每个模型独立预算和存档 |

版本来自方舟 [Models API](https://console.volcengine.com/ark/region%3Acn-beijing/docs/models-api)，并分别做过实际请求。模型列表可见不代表已开通调用。若返回 `ModelNotOpen`，请核对[开通管理](https://ark.volcengine.com/region%3Acn-beijing/openManagement)中的账号和版本。[官方错误码](https://console.volcengine.com/ark/region%3Acn-beijing/docs/error-codes)

## 开始使用

先按[本地实验室](wpk9-lab.md)配置 Trainer、Node 24、C++ 引擎和外部策略。方舟入口调用系统 `/usr/bin/curl`。在 macOS 上可以用以下命令把新密钥存入本机登录钥匙串，密码在终端提示后输入。更新密钥也用同一命令。

```sh
/usr/bin/security add-generic-password -U -s WPK9.Volcengine.ARK -a wpk9 -l 'WPK9 · Volcengine Ark' -w
```

也可由外部凭据管理器提供环境变量 `ARK_API_KEY`，优先于钥匙串。代码、实验配置和存档均无需写入真实密钥。不要把密钥写在命令参数、Git 文件或报告里。

密钥若已出现在聊天或共享记录中，建议在方舟控制台创建替代密钥，按上面的命令更新钥匙串。如果设置了环境变量，请同步更新。确认其他使用该密钥的程序也已切换后，在控制台停用旧密钥。

以下对局使用真实方舟服务并可能产生费用，默认的本地联赛和测试不请求方舟。

```sh
make wpk9-setup
node tools/wpk9.mjs ark both .local/wpk9-runs/ark-next
node tools/wpk9.mjs verify .local/wpk9-runs/ark-next/deepseek --ledger
node tools/wpk9.mjs verify .local/wpk9-runs/ark-next/kimi --ledger
```

只测一个模型可将 `both` 换成 `deepseek` 或 `kimi`。两模型总表在输出目录的 `index.html`。单模型表在各自的子目录中。已完成的子目录按相同配置重新执行只读核验，不必再次调用方舟。中断后用相同命令恢复，未确认请求保留预算。执行遇到明确上游错误或实际回退的批次不能作为成功样本，保留失败档案后换目录重测。单独 `verify --ledger` 只重算公开动作、牌序与九席账本，不推理。

## 可调参数与费用

复制[方舟小样本预设](../versions/wpk9-v1/config/ark.json)，将新文件作为命令最后一个参数传入。更改参数应使用新实验目录。

- 每个模型 2 个独立牌序块，每块 3 手，1 次轮换，当前版与训练前先验各跑一遍，共 12 手。房规编号 0 到 5 和余额规则沿用本地实验室。
- `mode` 可为 `llm`、`llm_memory`、`llm_prior`，对应无记忆、加入已结算公开统计、加入轻量参考动作。`role` 可为 `neutral`、`tag`、`lag`、`station`。这是提示词要求，评测应看实际行动频率。
- 预设每模型最多 32 次上游调用，每次生成上限 64 Token，每个模型目录最多按 20,000 Token 预留。重试和格式修复也计调用次数。按请求字节数保守预留，核对方舟返回的输入、输出用量后释放差额。没有用量回执的请求保留全部预留。预算过小会停止有效对战。仅在 `ModelNotOpen` 且剩余时间允许时等待 500 毫秒再试一次，每批最多发起三次这种重试。不重试可能已经计费的超时请求。
- `ark-calls.jsonl` 是上游预留、返回计数与内容摘要，`ark-usage.json` 是汇总。基础引擎的 `usage.json` 只记录本机转译过程，里面的零美元不能视为方舟免费。最终扣费以方舟账单为准。[方舟计费说明](https://docs.volcengine.com/docs/ark/model-pricing?lang=zh)
- 只发送当前模拟席可见的牌、公开行动、筹码、规则和合法选项。关闭深度思考，要求模型给出单个离散合法动作。原始返回由现有动作检查器复核，调用失败或非法动作都计入审计。转译只在本批运行期间监听随机本机回环端口，使用一次性认证，目的地和模型受代码限制。核心裁判、旧联赛指纹和本地 Qwen 入口保持不变。
- 回放表中“我方”指受测的原版或先验。方舟席的收益按物理座位从逐手结算读取。两席收益会受另外七人和抽水影响。小样本用于判断接入、出牌合法性和延迟，无法据此推断胜率。

`verify --inputs` 额外比较当前引擎、对手数据和方舟适配器源文件与执行时的指纹。升级后可以继续离线复核旧账本，严格的输入一致性检查会标出发生变化的文件。

可用 `node tests/wpk9_ark.mjs ../TexasHoldem-Trainer` 做离线回归。该测试使用模拟返回，不调用付费服务。
