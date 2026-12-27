# macOS 本地训练窗与 Apple Vision 辅助识别

[Node 适配器](../driver/native.mjs) 驱动本进程新建的专用 WKWebView。仅支持 [Trainer 本地测试服务](../server.mjs) 的合成房与无价值筹码。**默认只读。** 已用自建窗口和 ScreenCaptureKit 测试看牌、单步加注与连续自动对局，详见[原生窗口验收报告](../../reports/vision-macos-v1.md)。测试使用合成筹码和 AppKit 窗口内事件，系统选择器和人工点击授权对话框仍需单独验证。

## 使用原生窗口

在项目根目录按顺序运行。需要已准备好依赖的 TexasHoldem-Trainer，默认位置为 `$HOME/Documents/TexasHoldem-Trainer`，可用 `TRAINER_DIR` 指定。运行时训练窗会短暂占用前台，退出后自动关闭。

```bash
make -j1 build/wepoker9 build/wepoker9_replay vision-mac-offline
node vision/cli.mjs demo --driver macos --record
node vision/cli.mjs demo --driver macos --step --expect r87 --record
node vision/cli.mjs run --driver macos --auto --paired --hands 5 --seed 32 --limit 600 --record
```

- 首条牌局命令只显示建议。示例手为 AsAh，轮到主角时底池为 54，需跟 15，固定版本建议加注至 87。
- 原生单步通过启动时的原生提示授权一次指定动作，保持训练窗聚焦。可用 `r87` 加注至 87、`c15` 跟注 15、`x` 过牌、`f` 弃牌。只匹配第一手的首次行动。金额或动作不符即停止，退出码非零。加注的打开、聚焦、填入和确认分别重新看屏。
- 自动模式也会提示确认本次本地会话。遇到未知、超限或全下，保留日志并退出。不要在窗口运行时切换应用或操作鼠标键盘。按 Esc 或 Control + Option + Shift + K 急停。
- 每次生成独立目录。要核验录像，运行 `node vision/replay.mjs 目录`。完成单手的原生录制也支持 `node vision/review.mjs 目录 新文件.html`。
- 显示区域至少 1440 × 880 点。高度不足 900 时仅去掉桌面下方 20 点空白，输出在下边缘补齐至 1440 × 900。按钮没有缩放或偏移。仅标定后的经典主题可输入。实际测试为 2 倍 Retina，其他屏幕配置仍需复验。

## 构建和离线检查

在仓库根目录使用当前 macOS SDK、Swift 编译器和 Node 24。OCR 的最低部署版本为 macOS 14，原生训练窗运行时要求 macOS 15.2 或更新版本。

```bash
bash vision/macos/build.sh --test
build/vision/holdem-mac permissions
build/vision/holdem-mac ocr build/vision/mac-ocr-sample.png 0 100 600 120
```

不带 `--test` 时仅编译到 `build/vision/holdem-mac`。测试用 Core Text 绘制离屏样张，检查 `BET 87`、`POT 138`、裁剪偏移、错误隔离、URL、几何、撤销、单次提交和管道断开。有效的原生窗口连接在测试中由内存管道替代，拒绝测试只传入在权限预检前就会被拦截的参数。不会启动训练窗、请求权限、捕获桌面或发送实际事件。

`permissions` 仅调用系统预检 API，返回三个布尔字段 `capture`、`accessibility`、`post`，分别表示当前进程能否捕获、使用辅助功能和发送事件。它不会打开窗口或触发授权请求。三个字段都为真时，输入仍需用户单独确认本次会话。

离线测试还把带偏移的 2 倍图送入与宿主共用的 Core Image 裁剪、下采样、按钮校验和 PNG 编码路径。如有测试装置生成的 1440 × 900 标定页和指定的加注至 87 样张，可选跑以下三项。它们检查标定管道、普通按钮、编辑态和焦点边框，以及跟注 15、加注、输入 87 和确认文案。

```bash
node tests/vision-native-driver.mjs build/vision/palette.png
build/vision/test-mac build/vision/turn.png build/vision/edit.png build/vision/filled.png
node tests/vision-macos.mjs build/vision/turn.png build/vision/filled.png
```

## 只读 OCR

`holdem-mac ocr FILE.png [x y width height]` 输出一行 JSON。长驻调用 `holdem-mac ocr-stdio` 时，每行输入一个对象，例如 `{"id":1,"png":"<base64>","roi":{"x":1090,"y":540,"width":290,"height":80}}`。省略 `roi` 处理整张图片。仅接收单帧正向 PNG，至多 12 MiB、单边 8192 像素、总计 16,777,216 像素。

成功结果含 `ok,id,width,height,lines`。每行含 `text,confidence,alternatives,box`，边界框使用原图左上角为原点的整数像素坐标。失败返回 `ok:false,id,error`，批处理继续读取下一行。使用 [Apple Vision](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) 的准确模式，关闭语言纠错。首次推理有冷启动开销。该工具用于本地交叉核对，置信度未经牌桌语料校准，不能单独据此下注。

## 接入训练装置

[主调程序](../run.mjs) 选择 `driver:'macos'`。建议先用 `access:'preview'` 验证，再经授权测试单步。原生输入需要设置 `allowAllIn:false`、`maxChips:600` 或更低，最多 100 手，限经典训练皮肤。全下判定、逐帧数额校验、事务日志与提交后回读由 [Agent](../agent.mjs) 和 [动作检查](../guard.mjs) 负责。

```js
import {native} from './vision/driver/native.mjs'

// server 由本次本地合成训练装置创建，URL 留在协调进程内。
const surface = await native(server.url, {allowInput:false, picker:false})
try {
  const palettePNG = surface.palette
  await server.start()
  await server.waitForPaint()
  const framePNG = await surface.shot()
  // 观察器只接收 PNG 和预先声明的房规。
} finally {
  server.close()
  await surface.close()
}
```

- 适配器通过标准输入传入 `http://127.0.0.1:<端口>/training/<32位小写十六进制随机串>/#/friends`。端口须在 1024 到 65535 之间。严格限制标题为 `TexasHoldem Trainer · Vision Lab`，拒绝重定向、二次导航及房间前缀外资源。只接受本次装置创建的 URL，不记录或转发房间令牌。
- 单独启动只读 `#calibration` 窗，检查字形和 52 张牌的区分度。完全退出后再开正式训练窗。首个可用帧可能仍是加载页，须待服务端确认绘制后再读取牌桌。标定失败即停止。
- 默认预检屏幕捕获权限。显式 `picker:true` 改为由用户在系统选择器中手动选择两次本进程新建的空白训练窗口，各进程一次。错误窗口、取消选择或访问失败均停止。
- 显式 `allowInput:true` 还需系统辅助功能与发送事件权限，通过预检后须用户在训练窗确认本次授权。宿主不操作系统设置。保持窗口可见且不移动鼠标。按 Esc 或 Control + Option + Shift + K 急停。
- 时间上限 30 分钟。帧租约从请求系统截图前开始计时，有效期 150 毫秒，每次 `perform(command)` 必须先单独 `shot()`。输入前复核 PID、窗口、前台、遮挡、显示器、坐标、权限、弹窗和按钮颜色。人工干预、换屏、位置变化、超时、通道中断或无法验证的结果均须停止，不能自动重试已发送动作。

## 宿主协议

`build/vision/holdem-mac host - [--picker] [--allow-training-input]` 的首行为完整 URL。其后按行收发 JSON，正整数 `id` 递增，串行请求。不得把标准输出接入普通日志。成功的 `frame` 返回 `id,ok,frame,width,height,png`，其中 `png` 是 1440 × 900 的 Base64 PNG。首次启动可短暂返回 `not_ready`。异步终止使用 `id:-1` 或关闭管道。停止请求为 `{"id":9,"op":"stop"}`。

动作字段包括 `op,frame,x,y,hand,turn,amount`。Node 自动绑定最近一次帧号，`hand` 从 1 起算，`turn` 是本手已发生的自愿动作数加 1。坐标是 CSS 左上原点。点击的 `op` 为 `click`，另传 `role`。填金额时 Node 使用 `op:'fill',role:'focusAmount'`，发给 Swift 的 `fill` 省略 `role`。

| 操作 | 中心点 | amount |
| --- | --- | --- |
| fold | 296, 779 | 0 |
| check 或 call | 540, 779 | 过牌为 0，跟注为本次补入 |
| openRaise | 784, 779 | 目标本街总额 |
| focusAmount | 1230, 573 | 0 |
| fill | 1230, 573 | 与 openRaise 一致 |
| confirmRaise | 723, 779 | 与 fill 一致 |
| cancelRaise | 357, 779 | 0 |

加注分展开、聚焦、填入和确认四步，各步骤独占一帧。填写前核对焦点边框与辅助功能报告的输入框角色和几何。在自有 WKWebView 的已验证焦点内全选并填写十进制数字。通过本窗 AppKit 事件操作，不移动鼠标、不向系统事件流投递、不发回车。每个回合只能提交一次。宿主返回 `ok:true` 只说明已经尝试发送，须另取新帧核对牌谱、轮次与余额才能确认成功。捕获使用 [ScreenCaptureKit 帧元数据](https://developer.apple.com/documentation/screencapturekit/scstreamframeinfo) 做坐标转换。系统单次截图没有附加元数据时，只接受过滤器窗口区域、倍率和完整无阴影像素尺寸与系统实际窗口严格一致的图像。已有元数据但缺失字段、无法解释的缩放或裁剪直接拒绝。输入前若采帧耗时超过 110 毫秒，在交给观察器前丢弃，最多连续采三次。任何动作一旦尝试就不再重发。

## 受控回归

`bash vision/macos/build.sh --window-test` 单独构建只服务本地测试的 `holdem-mac-window-test`。它仅接受专用子命令和标准输入中的本机房间地址，不能选择别的窗口。测试专用程序不弹出人工会话确认，普通程序保留该确认，两者的控制协议入口分开。系统权限、焦点、遮挡、手数、筹码限制、操作时限和回执核验始终生效。以下命令会实际显示训练窗口，未加入默认构建或 CI。

```bash
node tests/vision-native-live.mjs --live-local-trainer read
node tests/vision-native-live.mjs --live-local-trainer step
node tests/vision-native-live.mjs --live-local-trainer demo
node tests/vision-native-live.mjs --live-local-trainer mix
node tests/vision-native-live.mjs --live-local-trainer fixed
node tests/vision-native-live.mjs --live-local-trainer nit
```

每条命令只执行一个预设场次。每阶段通过后再进入下一阶段。只读核对已有场次可用 `node tests/vision-native-live.mjs --audit 阶段名 运行目录`，不启动窗口。
