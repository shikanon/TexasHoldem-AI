# WPK9 满桌翻前策略复用

一个本地文件只对应一个精确的翻前公开局面。使用者主动选择加载，原有 Worker 和默认策略不变。策略文件仅供同一工作区内可信的离线训练使用。校验和可发现损坏，未对外部文件做来源认证。

## 构建和加载

在仓库根目录使用 Node 24 和已有的 `build/wepoker9`。以下命令在新目录建一份 ABA 3/6(3)、九人各带入 600、按钮位 8、无人行动、翻牌后抽水的策略文件。程序串行使用两个种子，拒绝覆盖同名文件。

```sh
book_dir="$(mktemp -d)"
nice -n 15 node tools/wepoker9_book.mjs "$book_dir/utg.json" '{"seeds":[17,29],"iterations":2704,"budget_ms":2400,"mode":"flop_only"}'
nice -n 15 node tests/wepoker9_book.mjs
```

可改 `profile`、`sb`、`bb`、`button`、`stack`、`mode`、`rounding`、`allocation` 和 `actions`。历史动作采用物理座位和动作码的二元数组，金额为本街总额。筹码用本手开始前的九人实际余额。程序只构建 `op=solve`、空公牌的请求，默认 `continuation=multiway`。可选 [v0.4 的 research 模式](wepoker9-v0.4.0.md)，它还校验有效样本量，拒绝传入私牌和身份字段。构建摘要中 `attempts` 显示每个种子的完成情况，`supported_classes` 给出样本量达标的类别数，`stable_classes` 是再通过种子间一致性检查的类别数。后者可以为零。

在使用 `openTrainerHand` 的本地脚本中可显式替换决策端。一个实例可跨多手串行复用，换桌或更换文件时新建实例。

```js
import { BookWorker } from './tools/wepoker9_book.mjs'

const worker = new BookWorker(file) // 也可传入多个不同根的文件路径数组
try {
  const q = hand.decide({continuation:'multiway',seed:42,iterations:128,budget_ms:400})
  const reply = await worker.decide(q,hand.legal())
  hand.apply(q,reply)
  console.log(reply.method,worker.stats)
} finally {
  worker.close()
}
```

## 采用条件

1. 按请求的模式，只接受当前引擎的 `wpk9_multiway_v3` 或 `wpk9_research_v4` 完整结果。预算截断、超时、方法不符、非法动作、错误概率和总访问数不一致的结果不参与合并。纳入的各轮必须具备相同的行动者、底池、跟注额、加注上下限和候选动作顺序。
2. 对每个起手类别只采用访问至少 8 次的种子，至少 2 个不同种子，合计至少 32 次。计算所有两两分布的总变差距离，即各动作概率差绝对值之和的一半。最大距离不超过 0.20 才合并。旧模式按访问数加权。研究模式还要求逐种子有效量至少 6、总有效量至少 24，并按有效量加权。未达标类别继续用普通在线求解。这些门槛只检验重复性，不能保证收益或均衡程度。
3. 载入时验证文件格式、摘要与二进制 SHA-256，再从各轮原始概率重算门槛。运行中发现二进制替换会丢弃驻留表并重启普通 Worker。局面、按钮、前注、筹码、抽水模式、历史、行动者和实时合法边界必须精确匹配，不把相近筹码归成一档。
4. 只有实时决策在本地按行动者自己的手牌查行。命中时通过公开局面和决策种子可复现地抽样，返回 `method=wpk9_book_v1`、类别、总访问数和最大距离。这里的种子用于选择动作，与建表种子分开。构建和查询的时间预算与迭代数可独立设置。未命中时回到原 Worker，最终动作仍由 Trainer 的 `hand.apply` 复核。

跨手保留筹码时精确命中率可能很低。应分开统计命中、普通搜索采用和保底估值，不能把同一文件重复查询计作新训练样本。
