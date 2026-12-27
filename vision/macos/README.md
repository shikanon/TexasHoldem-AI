# macOS 本地训练窗与 Apple Vision 辅助识别

[Node 适配器](../driver/native.mjs) 驱动本进程新建的专用 WKWebView。仅支持 [Trainer 本地测试服务](../server.mjs) 的合成房与无价值筹码。**默认只读，尚未做真人授权下的窗口联调。** 离线测试覆盖 Swift 规则、OCR 和传输，真实的系统选择器、屏幕缩放、聚焦、遮挡及输入送达仍需分别验收。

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
- 显式 `allowInput:true` 还需系统辅助功能与发送事件权限，通过预检后须用户在训练窗确认本次授权。宿主不操作系统设置。建议备足至少 1440 × 900 点可见区域，保持窗口置顶且不移动鼠标。按 Esc 或 Control + Option + Shift + K 急停。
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

加注分展开、聚焦、填入和确认四步，各步骤独占一帧。填写前核对焦点边框与辅助功能报告的输入框角色和几何。只向自身 PID 发送全选与十进制数字，不发回车。每个回合只能提交一次。宿主返回 `ok:true` 只说明已经尝试发送，须另取新帧核对牌谱、轮次与余额才能确认成功。捕获使用 [ScreenCaptureKit 帧元数据](https://developer.apple.com/documentation/screencapturekit/scstreamframeinfo) 做坐标转换。无法解释的缩放、裁剪或坐标直接拒绝。
