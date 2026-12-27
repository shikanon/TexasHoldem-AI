# 微扑克 9 人桌 v0.4.0 研究版

[实测摘要](../reports/wepoker9-v0.4.0.md) · [本地天梯看板](../reports/wepoker9-v0.4.0-arena.html) · [技术方案](wepoker9-technical-design.md) · [上一版](wepoker9-v0.3.0.md)

v0.4.0 复现基准为本地提交 `beaa211`。[v0.4.1](../reports/wepoker9-v0.4.1.md)改进了续局抽样，以下版本的数据分开保存。

使用已有的 C++ 无界面引擎和 TexasHoldem-Trainer 牌局，单桌串行运行。仅支持满九人发牌。多人局打到两人仍使用这一手九人开局的范围和账本。所有实验离线合成，无真实平台接入。旧版本、正式策略注册表及 HU100 权重保持原样。

## 满九人翻前

1. [训练器](../tools/wepoker9_train.cpp)把六种收费环境分开自博弈，各自使用独立的随机流。每次发牌轮转一个遍历席，对其他席按当前策略采样，遍历席枚举抽象树内每个可行动作。发牌结束后统一更新后悔值，按自身到达概率累计平均策略。训练深度包含 50、100、200 BB 和同桌混合深度，前注逐人支付。各次训练发牌独立，Arena 中筹码才跨手延续。
2. [有限树](../include/multi/blueprint.hpp)区分九个位置、六类翻前历史和十二档牌力。翻后再按街、在局人数和下注压力分组。采用弃、过或跟、小加、大加四类动作。训练限制翻前两次加注，翻后每街一次。公共节点的平均分布按累计概率压成三个字节，访问次数另占一个字节，六套参数合计 25,920 字节。低访问量、训练树外加注和不支持的状态保留先验。三个下注尺度以上的交锋主要靠局部搜索。训练基于[外部采样的蒙特卡洛反事实后悔最小化](https://papers.nips.cc/paper_files/paper/2009/file/00411460f7c92d2124a67ea0f4cb5f85-Paper.pdf)的思路，并加入先验正则和状态合并。多人、抽水、有限树和有限样本均限制结论。这里没有精确九人 GTO 或可利用度证书。
3. [研究求解器](../src/multi_search.cpp)保留更细的合法动作菜单和局部三次追加下注或加注，加入隔离、挤压等金额。用 72% 压缩策略和 28% 原有先验启动局部更新。翻前 1,326 种具体组合按 169 类分层。每轮随机打乱 169 类，按类抽一手等概率花色，再依照公开历史逐席抽取仍可用的组合，包括弃牌席的死牌。每席范围加入 0.5% 均匀质量。若当前类概率为 p、下一席可用组合的概率质量为 Z、剩余牌数为 n，则整次迭代权重为 169p 乘所有其余席的 Z / (C(n,2)/1326)。这是带权的顺序采样修正，防止只重抽冲突席造成系统性偏移。公开历史似然仍是模型近似。
4. 公开策略行累计权重并记录有效样本量 (Σw)²/Σw²。至少 32 次访问且有效量达到 24 才使用实时策略行。否则优先使用同一批假想牌比较动作的保守估计，保留回退原因。若总预算只有 64 次遍历，翻前每类最多一次访问，不能用该档评估成熟策略行。深度评测单列 5,408 次目标和时间截断。
5. [翻前策略库](wepoker9-book.md)按精确状态绑定房规、筹码、按钮、动作历史、求解模式和引擎哈希。每个种子要求完成、至少 8 次访问且有效量至少 6，至少两组，通过总访问 32、有效量 24、最大总变差 0.20 后，按有效量合并。允许多文件共用一个 Worker，单个文件至多 16 MiB、共计至多 32 MiB。命中前再次检查实际跟注和加注边界。未覆盖的牌局回到普通决策流程。缺座、异规则及其他筹码深度不能套用这些表。

## 多人翻后和单桌延迟

[翻后续局](wepoker9-continuation.md)沿用行动前可见的牌面和各席的公开行动范围。后续街为当前模拟行动者独立生成 12 组未知牌，兼顾短码、弃牌、不同边池资格和实际税后分配。原始有效量偏低时压平过于集中的权重，同时保留原始与调整后的诊断。模拟中后续行动采用有限策略，未来各街没有递归重解全部博弈，也没有根据树中每一步新动作精确重建所有范围。终局使用完整净结算。

[单桌脚本](../tools/wepoker9_table.mjs)支持 `continuation="research"`、单个或多个策略库文件与[对手思考时预计算](wepoker9-ponder.md)。预计算仅复用完全匹配且完整的结果，未命中时前台立即接手。每次 C++ 搜索最多给 2,400 ms，Worker 默认超时为 2,800 ms。这两个参数不能替代整机端到端压力实测。

## 两条独立天梯

| 赛道 | 同桌候选 | 基准 | 可以识别的变化 |
|---|---|---|---|
| population | 未训练先验、压缩自博弈、压缩自博弈加有限适应 | blueprint | 自博弈效果和适应带来的增量 |
| history | v0.2 rollout、v0.3 multiway、v0.4 research | v0.3 | 历史引擎兼容性、实际搜索与回退的合成结果 |

[五种模拟对手](wepoker9-population.md)对同一九人压缩策略施加风格偏移，另有混合桌。每个陪练只读取行动席自己的 Trainer 投影。身份在本桌以字符串用户 ID 和物理座位共同定位。[有限适应](wepoker9-adapt.md)仅使用已结算的公开行为，不读取画像标签。每次轮换都清空历史。记录激活次数、真正改变动作的次数和最大概率偏移。局部偏移限制不能保证整局安全。

[Arena](../tools/wepoker9_arena.mjs)用同一牌序、同一物理座位和按动作分配的随机流配对。每一臂独立演化余额。初始 100 BB，仅不足强制注时补回，补码不计利润。各组按钮移动，物理轮换从块编号模 9 开始。翻前未见翻牌免抽、每手均抽和总底池达到 100 固抽一次分别保留，另分 ABA 与 ABB。比例抽水 3%，封顶 3 BB。本次假设向下取整、主边池按比例分摊，先退未跟注的筹码。保险按原有 1–2 outs 满池、3–4 半池、其他不买的回放规则保留，因无真实保费，收益表统一不计保险。

- [历史回归](wepoker9-history.md)从固定提交独立重建 v0.2 和 v0.3，分别验证历史引擎和候选。回归动作变化仅作诊断。
- [天梯计分](wepoker9-rating.md)以独立牌序块为单位。每桌给出配对收益、各侧校正后的界、连续百手最差 5% 窗口损失和尾部差异。至少 20 块才报告尾部点估计，40 块才估计差值标准误。[汇总工具](../tools/wepoker9_scorecard.mjs)先在块内等权合并各桌，再计算跨块标准误。36 桌明细和 13 项边际统计各为独立的比较族，分别校正。不能把两组结果合起来声称一次整体显著。置信界为近似值，未处理序贯查看。
- [赛季](../tools/wepoker9_season.mjs)按预先固定的训练和留出牌序分两轮。训练时用六种房规中的最小平均配对差和六种 Reg 对局相对 −2 bb/100 的最小余量共同筛选。仅当最差余量为正才选择新候选。选择文件写入后才发留出牌，复核引擎版本并排除重复牌序。独立报告净增益、Reg 风险、尾部不恶化、覆盖和延迟，始终不自动晋级。小样本的筛查没有实战效力。本轮 20 块人群实验为一次独立对照，未用它训练赛季选择器。
- `plan.json`、每块战绩和最终排名均只写新文件。中断时用同一目录和参数恢复，不覆盖旧报告。已结束的战绩缺块、重复席位、牌序或版本不符都会拒绝。校验和只用于检查意外损坏，未对外部输入做认证。

## 复现

在本工作树根目录，使用 Node 24、Python 3 及已有 Trainer。先按[历史文档](wepoker9-history.md)准备本地历史引擎。以下命令串行执行，完整人群评测需独立安排资源。复测时另选新目录和独立牌序。

```sh
export TRAINER_DIR=/Users/bytedance/Documents/TexasHoldem-Trainer
run="$(mktemp -d)"
nice -n 18 make -j1 build/wepoker9_train build/wepoker9
nice -n 18 build/wepoker9_train > "$run/weights.hpp"
cmp "$run/weights.hpp" include/multi/blueprint_weights.hpp
nice -n 18 make -j1 wepoker9-check TRAINER_DIR="$TRAINER_DIR"
nice -n 18 python3 -B tools/wepoker9_probe.py "$run/probe.json" --continuation research
nice -n 18 node tools/wepoker9_library.mjs "$run/library" '{"panels":[0,5]}'
nice -n 18 node tools/wepoker9_arena.mjs "$TRAINER_DIR" "$run/pop" '{"track":"population","phase":"holdout","seed":81743,"blocks":20,"hands":100,"rotations":1,"rest_ms":60}'
nice -n 18 node tools/wepoker9_arena.mjs "$TRAINER_DIR" "$run/history" '{"track":"history","phase":"pilot","seed":71631,"blocks":3,"hands":4,"rotations":1,"rest_ms":35}'
nice -n 18 node tools/wepoker9_arena.mjs "$TRAINER_DIR" "$run/full" '{"track":"history","phase":"pilot","seed":36239,"iterations":5408,"budget_ms":2400,"blocks":1,"hands":2,"rotations":1,"room_ids":[0,5],"lineups":["mix"],"rest_ms":100}'
nice -n 18 node tools/wepoker9_arena.mjs "$TRAINER_DIR" "$run/rotated" '{"track":"population","phase":"pilot","seed":26877,"blocks":2,"hands":100,"rotations":9,"lineups":["reg","mix"],"rest_ms":200}'
node tools/wepoker9_scorecard.mjs "$run/pop" "$run/pop.json"
node tools/wepoker9_scorecard.mjs "$run/history" "$run/history.json"
python3 -B tools/wepoker9_dashboard.py "$run/pop.json" "$run/history.json" "$run/arena.html"
nice -n 18 node tools/wepoker9_season.mjs "$TRAINER_DIR" "$run/season" '{"seed":3207,"train_blocks":2,"holdout_blocks":2,"hands":2,"rest_ms":40}'
```

`panels` 编号按 ABA 的见翻牌抽、每手抽、固抽依次为 0、1、2，ABB 同序为 3、4、5。翻前库文件位于新目录内，示例 `book` 可传入 `["…/0-utg.json","…/0-iso_btn.json"]`。优先使用当前机器从源码构建的策略库。
