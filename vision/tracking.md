# 九人训练房的牌局跟踪与提交日志

仅用于本地 Trainer 合成局。输入按**物理座位** 0 到 8 排列，屏幕槽位先由感知层旋转回物理座位。跟踪器不读取页面、服务器、昵称、对手手牌或未来牌。它可以检查画面之间的规则一致性，无法证明一组自洽的错误读数等于真实牌面。窗口、时限、遮挡、重复采帧和执行权限由外层独立验证。

## 一手一个 Tracker

```js
import {Tracker, Replay} from './tracker.mjs'
import {Engine} from './engine.mjs'

const replay = new Replay()
const engine = new Engine({allowPaired: true})
const tracker = new Tracker({
  hero: 0, ante: 3, sb: 3, bb: 6, mode: 'flop_only',
  room: 'local-training', session_id: 'run-1', startStack: 600, replay
})
const opts = {continuation: 'research', seed: 29, iterations: 169, budget_ms: 900}
async function processFrame(frame) {
  const state = await tracker.observe(frame)
  if (state.actor !== state.q.seat) {
    engine.ponder(state, opts)
    return
  }
  return engine.decide(state, opts)
}
```

示例预算用于协议探针。每手结束调 `engine.cancel()`、`tracker.close()`，新一手按实际余额建新实例。共享的 `replay` 和 `engine` 在整个会话结束时分别 `close()`。串行等待每次观察。未提供共享 replay 时 Tracker 自己管理一个常驻进程。

- 配置 `mode` 支持 `flop_only`、`every_hand`、`fixed100`，前注等于小盲或大盲。默认向下取整、按比例分摊。无抽水的原生 UI 对照局不能当作已验证收费局。
- 画面需要 `hand` 从 1 起、`street` 从 0 到 3、`actor`、`button`、`ante`、`bb`、`hole`、`board`、`pot`、九项 `stacks`、`bets`、`folded`。手牌形如 `AsAh`，翻前公共牌为空串。余额为支付后的余额，下注额为本街累计。已弃席下注额可用 null。主角行动时另需实际可跟金额 `call` 和布尔值 `canRaise`，其他席行动时两者均为 null。结算画面交外层单独核验。
- 首帧在刚付强制注时绑定。可用 `startStack` 指定九席相同起始筹码或九项数组，省略时按强制注加回并重放核对。没有可信开局时必须同时提供起始筹码和独立识别的完整公开记录 `tracker.observe(frame, {visibleActions})`。记录从第一项自愿动作起，格式为 `[[2,'r18'],[3,'f']]`，加注金额为本街目标总额。禁止将服务器真值用作补帧。
- 未传完整记录时按余筹变化推导最多两步、32 个候选。C++ 只接收公开六字段。必须唯一匹配街、行动者、九席余额、下注、弃牌、底池和可见控件。牌面回退、冲突和歧义撤销快照并抛错。外层立即取消引擎及待执行操作，无可靠证据时停止当前手。
- `state.turn_seq` 为已核实动作数。快照、历史和合法边界均冻结。仅当前实例签发且仍有效的对象可用于引擎，复制对象或复用旧摘要会被拒绝。`hash` 绑定会话、房间、手号和决策状态，不能充当点击许可。

## 决策边界

`decide` 只接受主角轮次。可选 `new Engine({book:[路径]})` 加载完全匹配的翻前研究库。然后尝试同一手、同一历史、同一请求参数和边界的预测结果，未命中才启动前台计算。后台仅考虑紧邻主角的上一位有效行动者，最多三条同街分支，不猜公共牌。跨手、错误观察、过期、撤销及不匹配均舍弃。前台同轮重复调用返回已采样结果，换参数会被拒绝。

返回值保留引擎元数据，并附 `source`、`state_hash`、`engine_sha256`、`decision_ms`。来源有 `book`、`ponder` 和 `engine`。支持 `research`、`blueprint` 和 `prior`。默认允许完成 128 次配对采样的 `paired_multiway`，可设置 `allowPaired:false` 禁用。单项强制菜单须有完整边界。受限求解、预算不足、未知方法、非法动作和通信故障均抛错，不把默认过牌或弃牌交给执行器。

## 持久化提交

`new Journal(path,{run,room})` 创建或打开本地私有 SQLite 文件。使用稳定的合成会话与房间号，重启后沿用同一文件。每次最终提交前同步调用 `reserve({hand,turn:state.turn_seq,seat,action,hash:state.hash})`。返回的随机 ID 只对应本次预写，按会话、房间、手号、轮次和席位去重。跟注可传本次 `amount`，加注按令牌内目标金额记录。

外层独立核验公开行动和新状态后调 `confirm(id,{evidence:'visible_action',ms})`。无法核实时调 `unknown(id,reason)` 并停机。任何未决行都阻断后续预写，重启检测到未决行直接拒绝打开。仅可人工对账，禁止自动重发。数据库事务无法涵盖页面点击，预写后崩溃可能漏做。结束时调用 `close()`。

`note({hand,kind,detail})` 只保留白名单数值和事件码。未识别的说明、错误和证据统一归为 `other`。日志保存会话及房间摘要，不写原始身份、聊天、底牌、截图和完整引擎回复。调用方仍须只传合成标识和已核验事件。

## 本地检查

```sh
nice -n 18 make -j1 build/wepoker9 build/wepoker9_replay
nice -n 18 node tests/vision-tracker.mjs
nice -n 18 node tests/vision-journal.mjs
```

协议测试覆盖强制注、18 种座次与前注组合、跨街恢复、过期、预测、查库和进程异常。日志测试使用临时目录验证并发排重、确认、锁定、脱敏及进程异常退出。两组测试均不操作页面，不证明真实识别率或策略收益。
