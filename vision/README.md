# TexasHoldem 视觉训练房

从本机 Trainer 源码在内存中构建九人好友桌。八名陪练由训练宿主管理，主角只读牌桌 PNG，使用 WPK9 C++ 工具做决策。页面负责接收鼠标、数字键和正常的 Trainer 操作请求。训练用大字布局固定在 1440 × 900 CSS 像素。所有筹码、身份和报价均为合成数据。

[后台浏览器验收与逐场复算](../reports/vision-trainer-v1.md) · [设计依据](../docs/texasholdem-vision/README.md) · [训练房与评分器](room/README.md) · [跟踪、求解与日志](tracking.md) · [macOS 原生窗口](macos/README.md) · [原生验收](../reports/vision-macos-v1.md)

## 先运行一个例子

在独立 AI 工作树根目录使用 Node 24、C++20 和已准备好依赖的 Trainer。Trainer 目录应包含项目源码、Vite、React、Playwright 和对应的 Chromium。必要时将环境变量设置为该目录的绝对路径。程序既不写入 Trainer 目录，也不连接已有浏览器、房间服务或玩家账户。

```sh
export TRAINER_DIR="$HOME/Documents/TexasHoldem-Trainer"
make -j1 build/wepoker9 build/wepoker9_replay
node vision/cli.mjs demo
node vision/cli.mjs demo --step
nice -n 18 node vision/cli.mjs demo --auto --paired --record
```

默认只读，到第一次主角行动时返回建议并关闭。浏览器单步模式在启动它的交互式终端显示手号、牌面、跟注额、目标区域和剩余时间，输入 `yes` 后重读画面，最多提交一次，其他输入或超时终止。自动模式只对本次启动的隔离模拟桌有效。示例牌由可见的 AsAh、小盲 3、前位加到 18、其后六人弃牌构成。第一轮应看到跟注 15、底池 54。示例使用 169 次研究遍历和固定策略种子，便于验证金额转换。策略版本变化时应重新审查动作回归。

每次命令输出独立目录 `dir`。以最后一个命令产生的目录替换以下变量，即可查看离线回放。输出路径必须尚不存在。

```sh
dir=build/vision/runs/录制编号
node vision/replay.mjs "$dir" --overlay "$dir/frame.svg" --frame 8
node vision/review.mjs "$dir" "$dir/review.html"
```

离线重算不启动 Trainer 或输入驱动。单文件回放只接受已核验的一手、无外部策略库依赖的私有录制。可逐帧浏览原画面、识别区、决策与输入。模拟房收据只用于独立计分，截图中没有亮出的对手底牌不进入求解器。

## 自定义对局

```sh
nice -n 18 node vision/cli.mjs run --mode every_hand --ante 6 --lineup mix --hero 5 --hands 20 --policy blueprint --auto --allow-all-in --paired
node vision/cli.mjs run --mode fixed100 --ante 3 --policy research --iterations 2400 --budget 1900 --no-ponder
node vision/cli.mjs --help
```

| 选项 | 解释 |
| --- | --- |
| `--driver` | 默认 `browser` 使用后台浏览器。选择 `macos` 时会新建前台训练窗，限经典主题、每笔不超过 600、至多 100 手、不允许全下 |
| `--expect` | 只用于原生单步，启动前确认第一手的一个指定动作，例如 `--driver macos --step --expect r87`。不符时停止 |
| `--mode` | `flop_only` 见翻牌抽 3%，`every_hand` 每手抽 3%，均向下取整、最多 18。固抽 `fixed100` 先退未跟注筹码，底池至少 100 才整手扣 100。原生无费对照 `native` 仅验证界面 |
| `--ante` | 3 对应 ABA，6 对应 ABB。大小盲始终为 3、6 |
| `--hero` | 0 至 8 的物理座位，界面主座号码从 1 开始。主角固定显示在正下方 |
| `--depth` | 默认每席初始 100 BB，跨手保留，余筹不足下一手强制注时由测试宿主补码并独立记账 |
| `--lineup` | 默认 `mix`。支持 `nit`、`station`、`maniac`、`fit_or_fold`、`reg` 或原生陪练 `native` |
| `--policy` | 默认 `blueprint` 快速策略，可选 `research` 或 `prior`。研究模式可重复传 `--book 文件`，只有通过稳定性检查的完全相符局面才查库 |
| `--limit` | 跟注按本次追加，加注按本街目标总额设上限。全下需另传 `--allow-all-in`。超限时停机，不换成弃牌 |
| `--paired` | 关闭浏览器后用同一牌序、位置、阵容和策略再跑直接参照臂，核对第一处分歧、抽水和净额 |
| `--theme`、`--scale` | 经典双色 `classic` 或四色 `four`，Chromium 设备像素比 1 或 2。结果统一为固定 CSS 画面，不接受任意缩放 |
| `--record` | 诊断模式，最多十手，保存合成窗口 PNG、逐帧摘要及时间。默认只存本地脱敏日志与报告 |

保险单独在训练房结算器测试。仅 1、2 outs 匹配满池报价，3、4 outs 匹配半池报价，其余跳过。未收到真实的合成赔付记录就保留挂账，不把未知记成零。浏览器未提供保险购买控件。没有鱿鱼、抓盲或多次发牌。未发满九人时拒绝。

## 可信边界

1. [宿主](server.mjs)只在回环地址临时端口提供新房，随机房间路径，单订阅者。前端读取真实 Trainer 的主角投影，显示房号、前注、费用、主座和带序号的最后一条个人公开行动。渲染通知只给测试装置控制进度。
2. [协调器](run.mjs)独占模拟服务和窗口。独立 [Agent](agent.mjs) 进程收到标定样张、固定实验参数、计时和窗口 PNG。它拿不到页面句柄、牌序种子、对手画像或评分器。进程按接口隔离，仍在同一系统账户运行，不提供对恶意本地程序的操作系统级隔离。
3. [感知](perception/reader.mjs)从独立样张生成字形与 52 张牌模板，验证锚点、九席位置、余筹与控件。对数据完整性、全手手牌及行动顺序有疑问时停止。每次只推进一名陪练，给识别器稳定帧。此条件不代表任意快速切换的第三方页面。
4. [跟踪器](tracker.mjs)按公开动作重新计算九席下注和合法边界。[引擎](engine.mjs)只能对当前冻结状态给出牌局动作。对手思考时间的预计算最多三条同街分支，错误和受限结果不进入输入通道。
5. [动作检查](guard.mjs)核对独立新帧、倒计时、目标、合法区间、焦点和金额。协调器的[动作许可](driver/permit.mjs)再核一遍坐标、金额和顺序。每张新图最多用一次，150 毫秒后失效。点击后重新识别可见回执、个人行动序号与筹码变化。公开重放还会验证终局退款、收费和获奖资格。
6. [SQLite 日志](journal.mjs)在确认方案后预写，再采集用于输入的新帧，按房间、会话、手、轮次、主座去重。预写后中断可能尚未点击，退出时核对日志，缺少回执的操作保留未知，不自动重试。界面关闭、脱离上下文或触发急停时撤销许可。终端可用 Ctrl+C 停止。未知输入不能靠重开同一个会话继续投递。
7. 独立评分器先登记主角机会，再按已冻结的观察和决定评分。真值有权叫停实验，无权补读或修改决策。已在服务端结算但未经视觉核实的末手另列。对照实验不能用已完成子集冒充整组结果。

## 回归与放行

```sh
nice -n 18 make -j1 vision-unit
nice -n 18 make -j1 vision-check
nice -n 18 make -j1 vision-mac-offline
```

`vision-unit` 覆盖房规、公共重放、策略工具、确认、故障、日志和分组统计。`vision-check` 增加后台浏览器端到端、罕见边界及冷求解测试。Mac 目标只做离线编译、合成图和管道检查，不触碰系统窗口。

长试依次单进程启动。每次只开一桌，指定新的结果目录，旧报告保持只读。

```sh
nice -n 18 node vision/eval/suite.mjs pilot --auto-local-only
nice -n 18 node vision/eval/suite.mjs validation --auto-local-only
nice -n 18 node vision/eval/suite.mjs holdout --auto-local-only
```

套件预先保存源代码、引擎、Trainer 摘要与场次表。连续小试 100 手，六档验证合计 1,000 手。留出按独立牌序、六档规则与九席轮换，按主角决策次数检查至少 10,000 次，定向用例另计。脚本每个分组先写启动标记，崩溃后只能接续已完整合格的组。旧失败组不能自动重来。未开始组进入缺失清单。输出包括 `manifest.json`、分组报告、`summary.json` 以及各自的进度、日志和回执计数。

采帧开始到实际派发完毕按次计算时延。另报主角轮次更新到采帧、确认和完整轮次时延。主实验采用无联网模型的快速策略，研究搜索按固定局面单测。内存基于进程树 RSS 求和，每三秒采样一次，可能重复计算共享页，无法证明瞬时峰值。比较结果只能说明同一策略在受控模拟桌上的输入输出一致性。净额差为零不意味着策略有正收益。
