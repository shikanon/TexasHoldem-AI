# 多人德州扑克研究方向与实验设计

九人开局后，牌局可能在翻前结束，也可能只剩两人。先问谁还在池、谁还能行动，再问预测一个人有多准。对 WPK9，最值得验证的是个人牌风预测能否改善多人决策，以及这种改善能否迁移到陌生对手。

检索截至 2026 年 12 月 31 日。覆盖三人及以上德州扑克，重点放在六人、九人无限注现金桌，并单列锦标赛。按问题选取能核对实验设置的原始论文、学位论文、预印本和数据记录。分组代表主要证据场景。单挑和 Kuhn、Leduc 只作方法来源。这是主题综述，未做全数据库穷尽检索或效应量合并。

52 条来源包括论文、学位论文、工作坊稿、预印本、1 份配套补充材料和 2 条数据记录。年份按所引版本标注，预印本不等于已通过同行评审。方向和优先级是针对本项目的研究建议，不代表文献已经验证或全球首创。

[交互版](index.html) · [计数脚本](count_pots.py) · [逐街计数原始输出](counts.txt)

## 一份九人牌谱里有多少多人底池

九人历史样本中，49,106 手发出翻牌，15,442 手有至少三人仍在池，占见翻牌手数的 31.45%。22,724 手发出河牌，其中 2,005 手仍有至少三人在池，实际有三人或以上行动的只有 1,664 手，占全部发牌的 1.75%。研究河牌诈唬还要继续按具体下注机会、位置和底牌可见度筛选。

在池人数按本街第一张公共牌发出时尚未弃牌的人数计算，包含此前全押者。实际行动人数按本街出现弃、过、跟、下注或加注的不同席位计数，不含摊牌。它是事后描述，不能充当当时的输入。真正的决策输入应由当时尚有筹码、仍可行动及仍有加注权的人数分别构成。

| 来源 | 街道 | 总发牌 | 到达本街 | ≥3 人在池 | 占本街 | 占总手数 | ≥3 人行动 | 占总手数 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| HandHQ 九人 | 翻牌 | 95,246 | 49,106 | 15,442 | 31.45% | 16.21% | 15,163 | 15.92% |
| HandHQ 九人 | 转牌 | 95,246 | 30,510 | 5,052 | 16.56% | 5.30% | 4,704 | 4.94% |
| HandHQ 九人 | 河牌 | 95,246 | 22,724 | 2,005 | 8.82% | 2.11% | 1,664 | 1.75% |
| Pluribus 六人 | 翻牌 | 10,000 | 5,338 | 549 | 10.28% | 5.49% | 548 | 5.48% |
| Pluribus 六人 | 转牌 | 10,000 | 3,854 | 273 | 7.08% | 2.73% | 272 | 2.72% |
| Pluribus 六人 | 河牌 | 10,000 | 2,748 | 121 | 4.40% | 1.21% | 120 | 1.20% |
| WPK9 九人 | 翻牌 | 27,000 | 16,599 | 6,573 | 39.60% | 24.34% | 6,358 | 23.55% |
| WPK9 九人 | 转牌 | 27,000 | 11,853 | 3,517 | 29.67% | 13.03% | 3,248 | 12.03% |
| WPK9 九人 | 河牌 | 27,000 | 9,453 | 2,143 | 22.67% | 7.94% | 1,772 | 6.56% |

三组的年代、对手、前注、筹码与结算方式不同。以上是本次复算的样本描述，不能将组间差异解释为多坐三人导致的变化。

**HandHQ 九人**　Juho Kim 的 HandHQ 数据，2009 年 7 月。沿用项目三个分段各前 400 个完整文件，从 1,197,831 条记录中筛出九人均被发牌、无前注及额外盲注、起始筹码可读的记录。规则重放再剔除 39 手，共 95,246 手。已逐格对齐仓库中的六组行动计数。连续文件抽样，不能代表今天所有九人桌。 [筛选说明](../../docs/wpk9-v2.md)

**Pluribus 六人**　Juho Kim 整理的 10,000 手公开 PHH，原资料来自 Brown 与 Sandholm。固定仓库版本 2834429a。每手重置筹码，直接数发牌与弃牌事件。未按私牌身份筛选。 [固定版本](https://github.com/uoftcprg/phh-dataset/tree/2834429a7bc1770d975b05d67648480a76f3cefa/data/pluribus)

**WPK9 九人**　只取 CalExam1 稳定混合桌 R、原渐进组合 active，54 组各 500 手，前注 0.5 BB，余额结转，见翻牌收 3% 且封顶 3 BB。使用原生公开行动重放器复原街道。这组本地模拟单独统计。 [对战报告](../wpk9-recalibrated.md)

原始牌谱由 Juho Kim 编制，HandHQ 使用 CC BY 4.0。此处只提供分段抽样、规则重放和汇总结果。原作者未参与本次分析。 [50 Kim 2024](https://arxiv.org/abs/2312.11753) · [51 Kim 2026](https://github.com/uoftcprg/phh-dataset) · [52 Kim 2026](https://doi.org/10.5281/zenodo.24632964) · [授权](https://creativecommons.org/licenses/by/4.0/)

## 四条文献阅读路线

**九人牌风与群体效应**　Ponsen 等的两篇研究分别处理单个对手的预测和同桌不同牌风的收益关系。结合 van der Kleij 的九人混淆矩阵，可以把问题从“多少手能贴标签”改为“什么局面下，哪种行为能比总体基线预测得更好”。 [01 Ponsen 等 2008](https://cdn.aaai.org/AAAI/2008/AAAI08-244.pdf) · [02 Ponsen 等 2009](https://www.sciencedirect.com/science/article/abs/pii/S1875952109000056) · [03 van der Kleij 2010](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf)

**六人实战与多人理论**　Pluribus 展示了职业水平的六人打法。自博弈能否保证跨对手表现，需要额外的博弈结构假设。2026 年多人重求解安全证书只在简化扑克上实验，向三人真实河牌扩展仍有研究价值。 [07 Brown 与 Sandholm 2019](https://doi.org/10.1126/science.aay2400) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [38 MacQueen 与 Wright 2023](https://arxiv.org/abs/2310.11518) · [42 Li 与 Huang 2026](https://arxiv.org/abs/2611.25981)

**跨手学习与反例**　ISO 研究跨手长期回报，Wang 等在小样本六人实验中发现，仅凭一名关键对手做策略调整可能适得其反。两篇的设定不同，宜统一对手、重置规则和预算后复验。 [13 Xia 等 2026](https://arxiv.org/abs/2602.08041) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6)

**锦标赛中的实证分歧**　Kim 和 Scott 等都观察到大筹码表现好于 ICM 预期，对短筹码则不完全一致。对照三人推弃的未来价值研究，可以区分模型数值精度和模型遗漏的博弈因素。 [20 Kim 2025](https://arxiv.org/abs/2506.00180) · [21 Scott、Sher 与 Paz 2025](https://www.ubplj.org/index.php/jgbe/article/view/2186) · [22 Li 与 Huang 2026](https://arxiv.org/abs/2608.09586) · [23 Inariba 2026](https://arxiv.org/abs/2610.06028)

## 从 WPK9 开始的三项研究

WPK9 的同一套模型在主实验三桌变招后，保留下注尺度时的 Brier 分数为 0.38864，屏蔽后为 0.39960。迁移桌四位变招者最后 200 手，保留时为 0.39042，屏蔽后为 0.37964。分数越低越好。两组来自不同场景，遮蔽实验只重算预测，未重新对战。 [尺度消融与迁移](../wpk9-recalibrated.md)

同一份报告中，变招后第 21 至 50 手的预测误差从 0.40606 降至 0.37672，但相对原渐进组合的扣费收益差为 +3.12 BB/100，配对 95% 区间为 [−97.62, +103.86]。不确定性很大，无法确认这一时段的盈利改善。 [分段统计](../wpk9-recalibrated-analysis.json)

全量后台学习提供了另一项现成对照。它把跨桌匿名样本用于共享预测，个人记录留在当桌。新对局中，全量版相对本桌后台版为 +20.24 BB/100，配对区间仍跨零。下一步可比较只用当前桌、全量历史和近期加权三种方法，单独检验旧对手历史是否妨碍适应新桌。 [全量后台学习](../wpk9-full.md)

### 1. 下注尺度何时会误导牌风识别？

最快验证 · 用现有模型

- **研究假设**　在固定对手池里能识别牌风的下注尺寸，换对手后可能变成噪声。主假设是相对个人的尺度分位比固定档位更能迁移。

- **设置**　对手主动程度保持不变时只改下注尺度，另设只改主动程度、两者都变、两者都不变。区分每次决策时可见的底池与未来结果。

- **对照**　比较不看尺度、原固定档位、相对底池尺度和按人滚动分位。将未见过的对手策略家族完整留出，不用测试结果重新调参。

- **判定**　主要预测指标是未见对手的首次翻前动作三分类 Brier 分数。另开独立配对赛检验扣费净收益。若仅概率改善，只能声称改善预测。

[01 Ponsen 等 2008](https://cdn.aaai.org/AAAI/2008/AAAI08-244.pdf) · [02 Ponsen 等 2009](https://www.sciencedirect.com/science/article/abs/pii/S1875952109000056) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6)

### 2. 个人判断何时能转化为多人底池收益？

主推选题 · 需要新增对照

- **研究假设**　当后位仍可行动时，只针对一个对手调整策略，收益可能被第三方拿走。检验整桌建模的增益是否超出简单降低调整幅度。

- **设置**　九人满桌中抽取相同的两人、三人、四人以上决策节点。保持自身底牌与公共信息不变，分层控制位置、底池、有效筹码及尚未行动人数。

- **对照**　比较冻结基础策略、只针对一人、按人数收缩、只处理牌张互斥、再加入顺序响应。先在同样决策点分支模拟，再让每版从整场开局独立对战。

- **判定**　主比较是完整方案对按人数收缩的配对净收益差。另报每个座位净额变化、最差 5% 场次损失、全弃概率校准和耗时。若只胜单人方案，尚不能把改善归于联合推断。

[07 Brown 与 Sandholm 2019](https://doi.org/10.1126/science.aay2400) · [09 Abou Risk 与 Szafron 2010](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf) · [11 MuCFVnet 2021](https://ieeexplore.ieee.org/document/9727939/) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6) · [39 Ganzfried、Wang 与 Chiswick 2024](https://arxiv.org/abs/2212.06027)

### 3. 九人缩成两人，要保留哪些历史？

算法论文 · 从河牌起步

- **研究假设**　弃牌不会改变其他人已经拿到的牌，但如果强牌更少被弃，看到多位玩家弃牌就会改变对剩余牌的估计。检验把弃牌者可能拿走的牌也纳入推断，能否改善收尾决策。

- **设置**　先在可枚举的小牌库验证，再在九人开局、仅剩两人且只能跟或弃的河牌局面评估。固定公共牌、价格、位置与可见行动。

- **对照**　对比忽略已弃范围、仅按位置移除、按完整公开历史联合采样。用无信息随机弃牌作为负对照。裁判可以持有真实私牌，策略始终不能读取。

- **判定**　主要指标是相对高精度参考估值的决策损失。报告行动翻转率、有效样本量和 P99 延迟。若只提升权益精度，需说明有多少估值跨越了跟注阈值。

[03 van der Kleij 2010](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [09 Abou Risk 与 Szafron 2010](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf) · [39 Ganzfried、Wang 与 Chiswick 2024](https://arxiv.org/abs/2212.06027)

## 15 个方向与 60 个研究问题

每项的四个问题均为建议实验。文献说明研究起点和适用范围。

### 01　牌风识别与样本量 · 先做

**观察了 200 手，究竟能判断哪些行为？**　先为每个行为确定合法机会，再按玩家、位置与桌况估计。一个人的跟注机会和河牌大额决策相差几个数量级，统一手数门槛很容易误导。

[01 Ponsen 等 2008](https://cdn.aaai.org/AAAI/2008/AAAI08-244.pdf) · [03 van der Kleij 2010](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf) · [26 Potter van Loon 等 2015](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0115479) · [27 Hergueux 与 Smagghue 2023](https://www.sciencedirect.com/science/article/pii/S0144818822000758)

- **冷启动学习曲线**　分层贝叶斯、总体频率和个人频率做前向预测。按第 10、25、50、100、200、500 次有效机会比较对数损失与区间覆盖率。

- **位置与选择偏差**　分开统计前面全弃时的首加注、面对开池且无人跟注时的再加注、开池后有人跟注时的挤压加注。比较按位置共享参数与每个位置独立估计。

- **牌风是类别还是连续量**　对比固定的紧凶、松弱标签，混合概率和连续玩家向量。评价跨场次稳定性及少见加注的召回率。

- **个人效应与桌况效应**　在相同位置、筹码与价格下交换同桌阵容，估计玩家自身差异和阵容引起的差异。真人牌谱另控制换桌选择。

### 02　多人底牌与联合范围 · 先做

**甲跟注后，乙的强牌概率应如何变化？**　同一张牌只能出现一次。甲的选择也改变了乙看到的价格和后续玩家的判断。先隔离牌张互斥，再检验行为相关性还能解释多少。

[01 Ponsen 等 2008](https://cdn.aaai.org/AAAI/2008/AAAI08-244.pdf) · [03 van der Kleij 2010](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf) · [09 Abou Risk 与 Szafron 2010](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf) · [39 Ganzfried、Wang 与 Chiswick 2024](https://arxiv.org/abs/2212.06027)

- **无放回联合推断**　对照独立边际近似、排除撞牌后的乘积分布与联合粒子模型。用小型枚举真值测总变差、权益误差和每秒有效样本。

- **弃牌留下多少信息**　逐步加入弃牌者位置、弃牌前价格、跟注后再弃牌等证据。先在同一河牌状态比较保留与忽略弃牌范围的行动价值差。

- **摊牌样本的选择偏差**　对比只用亮牌、把未展示牌积分掉、模拟真值三套训练。真人未亮牌不可直接当标签，另做缺失机制敏感性分析。

- **阻断牌与范围上限**　保持自身成牌强度近似不变，改变关键花色与顺子阻断。分两人、三人和四人以上比较对手坚果牌概率与下注价值。

### 03　多人底池的行动顺序 · 先做

**同样的牌力和底池赔率，为什么后面还有人会改变决定？**　例如九人开局，前位下注，中位跟注，你在按钮位，小盲还没表态。分别估计所有人弃牌、至少一人跟注、后位再加注以及各自的收益。

[07 Brown 与 Sandholm 2019](https://doi.org/10.1126/science.aay2400) · [09 Abou Risk 与 Szafron 2010](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf) · [11 MuCFVnet 2021](https://ieeexplore.ieee.org/document/9727939/) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6)

- **全桌弃牌概率**　比较直接相乘、按实际行动顺序连乘条件概率和整条路径模拟。分尺度检验所有对手都弃牌这一事件的概率校准。

- **挤压与后位风险**　在同一可见局面改变待行动玩家的范围与筹码。估计平跟后被再加注的概率和损失，区分封闭行动与仍可被加注。

- **多人持续下注与诈唬**　在干燥、同花听牌和连张牌面上比较过牌、小注与极化下注。按剩余人数、位置与筹码底池比分层计算行动价值，不直接套用单挑防守频率。

- **两人收尾的历史价值**　匹配牌面、位置、底池和有效筹码，比较单挑开局与九人缩至两人。消融前序弃牌、冷跟及不同开池者的输入。

### 04　变招、记忆与双向适应 · 先做

**预测越来越准时，给对手模型多大决策权才合适？**　连续牌局里，牌风会变，你的行动还会影响对手下一手怎么打。先区分真实变招、短期牌运和模型对训练对手的过拟合。

[13 Xia 等 2026](https://arxiv.org/abs/2602.08041) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6) · [15 Lin 与 Hou 2026](https://arxiv.org/abs/2604.04157) · [25 Smith、Levere 与 Kurtzman 2009](https://pubsonline.informs.org/doi/10.1287/mnsc.1090.1044) · [34 Johanson 等 2007](https://poker.cs.ualberta.ca/publications/NIPS07-rnash.pdf)

- **变化点和误报**　对照累计统计、指数衰减、隐马尔可夫模型与在线变化点检测。模拟突然、渐变、错峰和完全不变，报告检测延迟与每千手误报。

- **下注尺度能否迁移**　保留跟弃加概率，仅改变下注大小的分布，再做反向干预。对照原始尺度、底池归一化、相对个人分位和遮蔽尺度。

- **何时减少针对性调整**　比较只看关键一人、按在池人数缩小调整、按全桌预测分歧缩小调整。测新对手净收益和最差 5% 场次损失。

- **对手也会学习**　把静态对手、会应对你的对手与定期换人的对手混合。打乱历史或替换身份做负对照，观察长期优势是否衰减。

### 05　阵容、座次与策略生态 · 先做

**对一个人采取针对性策略，收益会不会被第三人拿走？**　在多人桌，常见的两两胜率表看不到某类玩家加入后其他人的收益重分配。需要保留完整阵容，记录每个座位的变化。

[02 Ponsen 等 2009](https://www.sciencedirect.com/science/article/abs/pii/S1875952109000056) · [04 Nicolai 与 Hilderman 2010](https://www.scitepress.org/PublishedPapers/2010/30630/30630.pdf) · [35 Lanctot 等 2017](https://arxiv.org/abs/1711.00832) · [36 Omidshafiei 等 2019](https://www.nature.com/articles/s41598-019-45619-9) · [38 MacQueen 与 Wright 2023](https://arxiv.org/abs/2310.11518)

- **第三方收益转移**　固定八位对手，只替换焦点玩家的策略。按相同牌序记录九席净额变化和费用差，分开观察目标对手及其余七席。

- **左右邻座与位置**　固定同一批玩家，分别只转动按钮和重新排列两侧邻居。分离位置优势、座次邻近和玩家构成效应。

- **循环克制与排名反转**　对规则、搜索、模仿及自适应策略池做交叉对战。比较平均收益、最差阵容结果与 α-Rank，记录谁克谁的条件。

- **跨桌泛化**　按策略家族、下注菜单和来源整体留出。比较只换随机种子与真正换对手两种测试，报告分布外损失。

### 06　多人均衡与可利用性 · 理论

**自博弈表现好，能否说明没有人能通过单独改变策略获益？**　无抽水时九席筹码总和守恒，但九个独立决策者仍不同于两方常和对抗。某人遵循一个均衡策略也不能靠它对任意其余八人保证非负收益。

[10 Gibson 2013](https://arxiv.org/abs/1305.0034) · [19 Ganzfried 与 Sandholm 2009](https://ijcai.org/proceedings/2009/34) · [30 Zinkevich 等 2007](https://proceedings.neurips.cc/paper/2007/hash/08d98638c6fcd194a4b1e6992063e944-Abstract.html) · [38 MacQueen 与 Wright 2023](https://arxiv.org/abs/2310.11518) · [40 Ganzfried 2026](https://arxiv.org/abs/2606.25997) · [41 Ganzfried 2026](https://arxiv.org/abs/2606.29169)

- **单方偏离收益**　固定其他人策略，轮流为每席寻优。小局面枚举最佳响应，大局面只报告找到的可行偏离收益和估计误差，不能将近似下界当成安全上界。

- **均衡选择与第三方**　在三人可枚举局面找到多个近似均衡。比较其中一席采用不同解时另外两席的收益分配与策略兼容性。

- **两两近似的有效范围**　用两两收益之和拟合完整多人收益。按平跟人数、全押和边池分层测剩余交互误差，并检验该误差能否预测泛化失败。

- **收敛目标的选择**　从 Kuhn 到 Leduc 再到缩小的三人河牌，比较 CFR、虚拟博弈和投影下降。分别测平均策略、最终策略和联合经验分布的偏离收益。

### 07　局部搜索与下注抽象 · 可扩展

**哪些局面值得多花计算时间？**　先用离线基础策略覆盖完整动作历史，再决定是否在当前节点重新求解。关键在于深度截断、遗漏的下注额和变化后的对手回应。

[07 Brown 与 Sandholm 2019](https://doi.org/10.1126/science.aay2400) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [09 Abou Risk 与 Szafron 2010](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf) · [11 MuCFVnet 2021](https://ieeexplore.ieee.org/document/9727939/) · [33 Ganzfried 与 Sandholm 2013](https://cdn.aaai.org/ocs/ws/ws1109/7185-30512-1-PB.pdf) · [42 Li 与 Huang 2026](https://arxiv.org/abs/2611.25981)

- **限深搜索的叶节点**　比较固定过牌到底、规则续局、多种续局策略和价值网络。在可算到终局的三人子局测候选动作排序错误。

- **非标准下注**　对照就近映射、概率映射和动态插入原金额。保留原始底池与合法行动权，专查最小加注、半池附近和全押边界。

- **重新求解的安全条件**　在简化三人河牌逐个计算其他玩家最佳响应差距的增量，超界保留原策略。另测抽水和模型误设时条件是否仍满足。

- **多人缩减与子局复用**　比较直接继承、按到达范围重新加权和完整重算。固定时间预算，按前面已弃人数和仍能下注人数比较收益差。

### 08　强化学习与计算效率 · 可扩展

**相同机器、相同决策时限下，训练什么最划算？**　训练预算、单次行动预算和模型可以看到的信息要分别控制。研究可从小型对照起步，再评估九人桌上新增算力的边际价值。

[12 Shi 等 2022](https://www.mdpi.com/1099-4300/24/6/774) · [13 Xia 等 2026](https://arxiv.org/abs/2602.08041) · [31 Lanctot 等 2009](https://proceedings.neurips.cc/paper_files/paper/2009/hash/00411460f7c92d2124a67ea0f4cb5f85-Abstract.html) · [32 Brown 等 2019](https://proceedings.mlr.press/v97/brown19b) · [35 Lanctot 等 2017](https://arxiv.org/abs/1711.00832) · [43 Li 与 Huang 2026](https://arxiv.org/abs/2605.19928)

- **自博弈与对手池**　比较仅和自身历史快照训练、混合对手池、按弱点新增响应策略。对照未见策略家族与循环克制场景。

- **集中训练与分散行动**　评价网络在训练期可选全局信息，执行网络只能看己方手牌和公共历史。置换不可见牌并固定随机数，检查出牌分布是否意外变化。

- **可变人数的表示**　对比固定九席向量、按相对位置编码的注意力模型与带行动顺序的集合模型。分别测试三、六、九人以及缺席情况。

- **算力怎么分配**　固定总时限，对照多采样、多下注尺度和更深续局。报告每秒有效样本、P99 延迟、内存和超时回退率，单挑并行加速需重测。

### 09　评测、方差与因果识别 · 先做

**预测改善多少，才可能带来可信的实战收益？**　同一条历史可以比较预测器，却无法直接展示改换行动后对手将怎样反应。另开完整对局评估策略，对整组牌序配对。

[04 Nicolai 与 Hilderman 2010](https://www.scitepress.org/PublishedPapers/2010/30630/30630.pdf) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [26 Potter van Loon 等 2015](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0115479) · [37 Timbers 等 2022](https://arxiv.org/abs/2004.09677) · [44 White 与 Bowling 2009](https://ijcai.org/proceedings/2009/326) · [45 Burch 等 2018](https://cdn.aaai.org/ojs/11481/11481-13-15009-1-2-20201228.pdf)

- **预测和收益分开验收**　固定行为流比较对数损失、Brier 分数和加注召回率。随后让各版独立出牌，用扣费后每百手净赢大盲和配对区间评价。

- **重复发牌与降低方差**　比较原始收益、同牌轮座、全押后公共牌枚举、能取得正确策略概率时的 AIVAT。检查区间覆盖率和单位时间精度。

- **长局有效样本量**　把同一牌序衍生的所有阵容、轮座和版本放在同一组。先用开发组估计配对差的波动，再设计主实验所需组数。

- **分层和事后选择**　整场收益为主结果。固定起始节点再比较两人或三人底池的局部差异，避免按新策略自己造成的入池人数筛选后宣称因果。

### 10　现金桌规则与边池 · 可扩展

**标准桌上的策略遇到前注、抽水和不等筹码，哪些判断会翻转？**　费用若随行动和底池变化，所有玩家的净收益和也会变化。先逐池核对资格和费用，再研究策略。以下是规则实验建议。

[07 Brown 与 Sandholm 2019](https://doi.org/10.1126/science.aay2400) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [28 Dertwinkel-Kalt 等 2024](https://www.sciencedirect.com/science/article/pii/S0899825624001131) · [49 Kim 2024](https://arxiv.org/abs/2308.07327) · [50 Kim 2024](https://arxiv.org/abs/2312.11753)

- **收费制度**　固定牌序切换无抽水、见翻牌才收、按比例封顶和固定门槛。报告毛收益、费用及净额，定位决策翻转的价格带。

- **前注与额外盲注**　比较无前注、每席前注、大盲前注和额外盲注。固定有效筹码与强制投入中的一项，分解底池赔率与行动顺序的作用。

- **主池与边池**　构造短筹全押、两名深筹还有后续行动的局面。逐层核算可争资格、退款、平分和重新加注权，对照单一总池估值。

- **跨手筹码与结算风险**　分开测试每手重置和余额结转。固定行动后再比较一次或多次发牌、保险及费用，分开报告期望值、尾部损失与后续深度变化。

### 11　锦标赛与筹码价值 · 专项

**为什么筹码相同，位置或奖金结构不同就会改变全押范围？**　独立筹码模型（ICM）用筹码分布换算名次和奖金权益。两篇真人研究都观察到大筹码超预期，对短筹的结论却有差异，适合统一样本定义重做。

[18 Maugin 与 Cazenave 2025](https://arxiv.org/abs/2509.22387) · [19 Ganzfried 与 Sandholm 2009](https://ijcai.org/proceedings/2009/34) · [20 Kim 2025](https://arxiv.org/abs/2506.00180) · [21 Scott、Sher 与 Paz 2025](https://www.ubplj.org/index.php/jgbe/article/view/2186) · [22 Li 与 Huang 2026](https://arxiv.org/abs/2608.09586) · [23 Inariba 2026](https://arxiv.org/abs/2610.06028) · [24 Lee 2004](https://www.iza.org/publications/dp/1345/prize-and-risk-taking-strategy-in-tournaments-evidence-from-professional-poker-players)

- **ICM 偏差复验**　统一阶段、筹码分组、相对盲注与技术代理变量，按赛事留出。比较短中长筹码的奖金残差与名次概率校准。

- **未来牌局价值**　在三人全押或弃牌情形加入未来几手的盲注轮换。比较静态 ICM、有限步前瞻和完整小局求解，再开放小加注。

- **泡沫期与赏金**　固定筹码改变奖金跳级、卫星赛席位或渐进赏金。分离本手筹码、即得赏金、未来赏金和生存价值。

- **千人赛到决赛桌**　对照快速 ICM、模拟排序和带异质技术的淘汰模拟。分别评价数值误差、计算时间和真实赛果拟合度。

### 12　真人行为与风险偏好 · 专项

**同一个人今天打得更松，牌运、桌况和心理各能解释多少？**　用玩家内比较和匹配对照研究可观察行为。职业选手录像、线上现金桌和比赛终局的结论适用人群不同。

[02 Ponsen 等 2009](https://www.sciencedirect.com/science/article/abs/pii/S1875952109000056) · [24 Lee 2004](https://www.iza.org/publications/dp/1345/prize-and-risk-taking-strategy-in-tournaments-evidence-from-professional-poker-players) · [25 Smith、Levere 与 Kurtzman 2009](https://pubsonline.informs.org/doi/10.1287/mnsc.1090.1044) · [26 Potter van Loon 等 2015](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0115479) · [27 Hergueux 与 Smagghue 2023](https://www.sciencedirect.com/science/article/pii/S0144818822000758) · [28 Dertwinkel-Kalt 等 2024](https://www.sciencedirect.com/science/article/pii/S0899825624001131) · [29 Slepian 等 2013](https://business.columbia.edu/faculty/research/quality-professional-players-poker-hands-perceived-accurately-arm-motions)

- **大输后的短期变化**　匹配同一玩家的位置、筹码和对手，在大赢、大输和普通手后比较入池率、尺度与恢复时间。筹码变化也可能是中介变量。

- **学习与退出**　把所有新玩家和最终积累长记录的人分别建模。比较经验积累、水平差异与退出概率，测幸存者偏差。

- **风险与收益分布**　从两方全押扩展到多方边池。控制预期回报、方差与偏度，估计不同风险展示方式对选择的关联。

- **行为线索的增量价值**　仅用获授权录像或同意采集的计时数据。控制下注额、牌面、剪辑与网络延迟，整人留出，报告相对纯行动模型的增量。

### 13　语言模型与跨手记忆 · 可扩展

**语言模型更擅长记忆、估计概率、选择动作，还是复盘解释？**　拆开静态牌题、完整对战、跨手适应和解释忠实度。每个模块都需要同资源的非语言基线。

[05 Gupta 2023](https://arxiv.org/abs/2308.12466) · [06 Huang 等 2024](https://arxiv.org/pdf/2401.06781#page=11) · [13 Xia 等 2026](https://arxiv.org/abs/2602.08041) · [14 Wang 等 2026](https://arxiv.org/pdf/2612.08993#page=6) · [15 Lin 与 Hou 2026](https://arxiv.org/abs/2604.04157) · [16 Singla 等 2026](https://arxiv.org/abs/2606.13815) · [17 Zhuang 等 2025](https://arxiv.org/abs/2501.08328) · [18 Maugin 与 Cazenave 2025](https://arxiv.org/abs/2509.22387)

- **结构化记忆与文本摘要**　对比无记忆、概率表、自然语言摘要与二者组合。保持历史可见范围与预算一致，交换玩家身份做负对照。

- **语言模型与求解器分工**　比较直接出牌、只更新对手范围、只选择搜索深度、只负责解释。计算合法率、决策损失、推理成本与时延。

- **推理是否忠实**　固定底牌和行动，单独改变位置、阻断牌或后位人数。验证理由中声称关键的因素改变时，动作和概率是否按解释变化。

- **静态题到完整对局**　把九人首入池题、六人题库和新对手长期联赛并列。测动作匹配、混合概率校准与净收益排名是否一致。

### 14　公平性与防串通 · 专项

**怎么区分共同看到牌面后的正常相关性与异常合作？**　优先在有真值的合成场景核对，以复核线索为目标。真实玩家之间出现异常相关时仍需排除共同策略、相同历史与偶然性。

[46 Mazrooei 等 2013](https://cdn.aaai.org/ojs/8674/8674-13-12202-1-2-20201228.pdf) · [47 Bonjour 等 2022](https://proceedings.mlr.press/v180/bonjour22a.html) · [49 Kim 2024](https://arxiv.org/abs/2308.07327) · [50 Kim 2024](https://arxiv.org/abs/2312.11753)

- **条件信息依赖**　控制位置、共同牌面、底池价格及前序行动后再分析两席间关联。以不同桌的匹配玩家作负对照。

- **异常收益转移**　用已知对手的模拟建立正常基线，将牌运、合法避险与长期异常转移分开。按组合报告误报率、精确率及检测延迟。

- **多人组与多重比较**　九人共有 36 个二人组合。比较逐对检验、群组模型和保留桌内相关性的置换检验，控制重复告警。

- **数据最小化与申诉**　只保留任务所需的匿名公开记录，评估删除身份与时间特征后影响。输出带不确定性的可复核证据，避免自动定性。

### 15　数据标准与可复现性 · 先做

**研究者如何确认两篇论文比较的是同一种游戏？**　把原始数据版本、实际发牌人数、当前在池人数、可行动人数、下注权、收费规则和可见信息写入实验清单。每项统计注明分母。

[03 van der Kleij 2010](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf) · [08 Brown 与 Sandholm 2019](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf) · [48 Lanctot 等 2019](https://arxiv.org/abs/1908.09453) · [49 Kim 2024](https://arxiv.org/abs/2308.07327) · [50 Kim 2024](https://arxiv.org/abs/2312.11753) · [51 Kim 2026](https://github.com/uoftcprg/phh-dataset) · [52 Kim 2026](https://doi.org/10.5281/zenodo.24632964)

- **九人桌公开基准**　分开现金桌、锦标赛和代理联赛，记录盲注、前注、抽水、余额重置和玩家更替。输出按人数和街道分层的频次表。

- **真实与模拟的差距**　对齐规则和筹码后再比较人数分布、加注尺度与位置频率。先测模拟器能否复现真人可观察量，再解释策略强弱。

- **防止数据泄漏**　同一发牌种子、轮换副本、相同对手策略不得跨训练和最终测试。用当时可见信息重放，检查未来牌和摊牌标签是否进入输入。

- **独立裁判与复现**　用两套规则引擎重放短码、退款、边池、平分和再加注边界。保存拒绝原因、版本、随机种子与聚合统计，原始身份不进入报告。

## 实验设计检查表

- **先定义研究对象**　分别记录牌桌上限、实际发牌人数、各街开头仍在池人数、当前可行动席位和本轮待响应席位。一人全押后仍可争池，但不能继续下注。

- **先冻结对照与主要指标**　提前锁定一个主要比较、指标和测试范围。按独立牌序组估计精度，重放与轮座保留在组内。若同时检验多个假设，报告多重比较处理。

- **把观察和干预分开**　先在相同公开行动流上做逐手前向预测，随后用共同随机数配对，从各自完整轨迹估算扣费净收益。真实牌谱无法展示未选动作的结果。

- **隔离未来信息**　模拟裁判可见全牌用于结算和事后标签。策略只看本席私牌及当时公开历史。行动开始前冻结该手预测，牌局结束后再学习。

- **分开报告三个目标**　预测用概率损失和分组校准。现金桌用扣费净额 BB/100 和配对区间。锦标赛用奖金权益、实际奖金与名次分布。另报尾部损失、P99 和回退率。

- **如何判读失败**　区间跨零时保留不确定结论。某个牌池胜出只说明对该阵容有效。对未见对手测试失败时，先拆分尺度、身份记忆和局面构成，再决定是否更换模型。

## 52 条文献、补充材料与数据来源

52 条来源包括论文、学位论文、工作坊稿、预印本、1 份配套补充材料和 2 条数据记录。年份按所引版本标注，预印本不等于已通过同行评审。方向和优先级是针对本项目的研究建议，不代表文献已经验证或全球首创。

**01**　[Bayes-Relational Learning of Opponent Models from Incomplete Information in No-Limit Poker](https://cdn.aaai.org/AAAI/2008/AAAI08-244.pdf)  
Ponsen 等 · AAAI · 2008 · 含九人。最多九人真人现金桌。8 人平均曲线在约 200 手后总体随样本增加改善。随机留出评估，不能推出读懂个人的固定手数。

**02**　[An evolutionary game-theoretic analysis of poker strategies](https://www.sciencedirect.com/science/article/abs/pii/S1875952109000056)  
Ponsen 等 · Entertainment Computing · 2009 · 含九人。原始样本 318,535 手、20,441 位真人，2 至 9 人混合。用经验收益研究牌风组合的演化，未隔离桌型的因果效应。

**03**　[Monte Carlo Tree Search and Opponent Modeling through Player Clustering in No-limit Texas Hold’em Poker](https://www.ai.rug.nl/~mwiering/Tom_van_der_Kleij_Thesis.pdf)  
van der Kleij · 格罗宁根大学硕士论文 · 2010 · 含九人。九人子集 50 万手。表 4.5 动作准确率约 74.2%，几乎不预测加注。原始九人数据中始终预测弃牌也有约 65.1%，与测试集的分母不同。

**04**　[Algorithms for Evolving No-Limit Texas Hold’em Poker Playing Agents](https://www.scitepress.org/PublishedPapers/2010/30630/30630.pdf)  
Nicolai 与 Hilderman · ICEC · 2010 · 含九人。九个程序的重复锦标赛，轮换同一牌序的座位，以名次评估进化策略。对手组成会影响生存排名。

**05**　[Are ChatGPT and GPT-4 Good Poker Players? — A Pre-Flop Analysis](https://arxiv.org/abs/2308.12466)  
Gupta · 预印本 · 2023 · 含九人。九人桌翻前前面全弃时的首个入池决策。适合检验位置理解，未覆盖多人翻后。

**06**　[PokerGPT: An End-to-End Lightweight Solver for Multi-Player Texas Hold’em via Large Language Model](https://arxiv.org/pdf/2401.06781#page=11)  
Huang 等 · arXiv 版本 · 2024 · 含九人。图 11 比较 2 至 15 人，包括九人，每档 1,000 手，对手按牌力权益行动。Slumbot 对战是单挑。

**07**　[Superhuman AI for multiplayer poker](https://doi.org/10.1126/science.aay2400)  
Brown 与 Sandholm · Science · 2019 · 多人德州。Pluribus 在六人无限注中与职业牌手比赛。离线自博弈形成基础策略，局中限深搜索。没有九人均衡证明。

**08**　[Superhuman AI for multiplayer poker — Supplementary Materials](https://noambrown.com/papers/19-Science-Superhuman_Supp.pdf)  
Brown 与 Sandholm · Science 补充材料 · 2019 · 多人德州。与上篇属同一研究。详述每手重置、搜索和多人 AIVAT。在该实验中方差约降至九分之一，个别人类的未知策略限制校正。

**09**　[Using Counterfactual Regret Minimization to Create Competitive Multiplayer Poker Agents](https://poker.cs.ualberta.ca/publications/AAMAS10.pdf)  
Abou Risk 与 Szafron · AAMAS · 2010 · 多人德州。三人限注德州。一家弃牌后嫁接两人子局，适合研究哪些前序信息必须保留。

**10**　[Regret Minimization in Non-Zero-Sum Games with Applications to Building Champion Multiplayer Computer Poker Agents](https://arxiv.org/abs/1305.0034)  
Gibson · arXiv 版本 · 2013 · 多人德州。三人德州竞赛与多人理论分析。CFR 可排除迭代严格劣势行为，赢得竞赛仍不能证明收敛到纳什均衡。

**11**　[Imperfect Information Game in Multiplayer No-limit Texas Hold’em Based on Mean Approximation and Deep CFVnet](https://ieeexplore.ieee.org/document/9727939/)  
MuCFVnet · Chinese Automation Congress · 2021 · 多人德州。用均值近似把多方互动压缩成两方问题，以虚拟动作和反事实价值网络搜索。适合作为显式多方建模的低成本对照。

**12**　[Optimal Policy of Multiplayer Poker via Actor-Critic Reinforcement Learning](https://www.mdpi.com/1099-4300/24/6/774)  
Shi 等 · Entropy · 2022 · 多人德州。六人实验，训练时评价网络可看更多信息，执行时策略网络只能看允许的信息。主要与程序对战，不能把标题里的 optimal 当作最优性证明。

**13**　[Implicit Strategic Optimization: Rethinking Long-Horizon Decision-Making in Adversarial Poker Environments](https://arxiv.org/abs/2602.08041)  
Xia 等 · 预印本 · 2026 · 多人德州。ISO 在自建的六人 100 BB、离散尺度环境中用 1 万手评估长期回报，涉及规则、强化学习和语言模型对手。尚需开放尺寸与真人检验。

**14**　[When Not to Exploit: LLM Poker Agents with Hierarchical Opponent Memory and Confidence Gates](https://arxiv.org/pdf/2612.08993#page=6)  
Wang 等 · 预印本 · 2026 · 多人德州。第 5.6 节仅 200 手六人重置筹码实验。依赖关键对手判断的策略落后于只用记忆的版本。提出随活跃人数降低调整幅度，未确定机制。

**15**　[Readable Minds: Emergent Theory-of-Mind-Like Behavior in LLM Poker Agents](https://arxiv.org/abs/2604.04157)  
Lin 与 Hou · 预印本 · 2026 · 多人德州。三人代理实验，将记忆和领域知识交叉消融。语言描述复杂度与真实决策价值需要分别验证。

**16**　[Poker Arena: Multi-Axis Profiling of Strategic Reasoning and Memory in LLMs](https://arxiv.org/abs/2606.13815)  
Singla 等 · 工作坊稿 · 2026 · 多人德州。七席起始，50 场合计 1,000 手。筹码与行为量表排名不同，跨场记忆收益依模型变化。

**17**　[PokerBench: Training Large Language Models to become Professional Poker Players](https://arxiv.org/abs/2501.08328)  
Zhuang 等 · AAAI · 2025 · 方法迁移。六人桌背景的 1,000 道翻前与 10,000 道翻后题。对战验证采用单挑，静态答题不能代替多人收益。

**18**　[SpinGPT: A Large-Language-Model Approach to Playing Poker Correctly](https://arxiv.org/abs/2509.22387)  
Maugin 与 Cazenave · ACG · 2025 · 锦标赛。三人 Spin & Go 的示范学习与强化学习。带容差的决策匹配和 Slumbot 单挑对战测量不同能力。

**19**　[Computing Equilibria in Multiplayer Stochastic Games of Imperfect Information](https://ijcai.org/proceedings/2009/34)  
Ganzfried 与 Sandholm · IJCAI · 2009 · 锦标赛。在三人无限注赛事的全押或弃牌限制下，事后计算每个玩家单方改变策略的最大收益。范围受限。

**20**　[Empirical Validation of the Independent Chip Model](https://arxiv.org/abs/2506.00180)  
Kim · IEEE CoG · 2025 · 锦标赛。大样本实证的剩余至多十人分组中，独立筹码模型低估大筹码、高估短筹码表现。分组结论不能直接转成特定牌局的下注建议。

**21**　[In the Money: An Analysis of Monetary Value of Chips and Player Outcomes in No Limit Texas Hold’em Poker Tournaments](https://www.ubplj.org/index.php/jgbe/article/view/2186)  
Scott、Sher 与 Paz · JGBE 网页发布年 · 2025 · 锦标赛。25 场 WSOP 巡回赛事、17,852 个参赛名额。决赛日大筹码略超预期，短筹接近模型。含最终九人名次分析。

**22**　[ICM Out! Better Tournament Strategy from Computed Continuations, vs. Solvers and LLMs](https://arxiv.org/abs/2608.09586)  
Li 与 Huang · 预印本 · 2026 · 锦标赛。三人全押或弃牌，用后续局面价值对比静态 ICM。位置轮换与盲注义务有价值，完整下注树待检验。

**23**　[Near-Exact Computation of Independent Chip Model Placement Probabilities for Thousands of Players](https://arxiv.org/abs/2610.06028)  
Inariba · 预印本 · 2026 · 锦标赛。大规模名次概率的数值计算。计算更精确并不说明 ICM 假设更符合真人比赛。

**24**　[Prize and Risk-Taking Strategy in Tournaments: Evidence from Professional Poker Players](https://www.iza.org/publications/dp/1345/prize-and-risk-taking-strategy-in-tournaments-evidence-from-professional-poker-players)  
Lee · IZA 讨论稿 · 2004 · 锦标赛。利用职业比赛研究奖金激励与风险选择。可用作研究奖励结构的起点，注意电视赛样本选择。

**25**　[Poker Player Behavior After Big Wins and Big Losses](https://pubsonline.informs.org/doi/10.1287/mnsc.1090.1044)  
Smith、Levere 与 Kurtzman · Management Science · 2009 · 真人行为。比较大赢和大输后的玩牌倾向，样本含六人上限的现金桌。群体变化不能直接诊断某个玩家的心理状态。

**26**　[Beyond Chance? The Persistence of Performance in Online Poker](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0115479)  
Potter van Loon 等 · PLOS ONE · 2015 · 真人行为。研究历史表现的持续性。图 1 的约 1,471 手和 6,512 手来自不同极端组的模拟盈利比较，与识别个人牌风所需手数不同。

**27**　[The dominance of skill in online poker](https://www.sciencedirect.com/science/article/pii/S0144818822000758)  
Hergueux 与 Smagghue · International Review of Law and Economics · 2023 · 真人行为。91,439 位玩家、40 个月、逾 8,500 万手。区分个体学习和不同水平者的退出选择，未限满九人。

**28**　[Skewness preferences: Evidence from online poker](https://www.sciencedirect.com/science/article/pii/S0899825624001131)  
Dertwinkel-Kalt 等 · Games and Economic Behavior · 2024 · 真人行为。约 445 万次两方摊牌风险选择，用于研究收益偏度和保险偏好。多人主池、边池要另行建模。

**29**　[Quality of Professional Players’ Poker Hands Is Perceived Accurately From Arm Motions](https://business.columbia.edu/faculty/research/quality-professional-players-poker-hands-perceived-accurately-arm-motions)  
Slepian 等 · Psychological Science · 2013 · 真人行为。考察观察者能从职业选手的手臂动作中判断多少牌力信息。小范围录像证据，跨人、跨赛事增益仍需检验。

**30**　[Regret Minimization in Games with Incomplete Information](https://proceedings.neurips.cc/paper/2007/hash/08d98638c6fcd194a4b1e6992063e944-Abstract.html)  
Zinkevich 等 · NeurIPS · 2007 · 方法迁移。反事实遗憾最小化（CFR）基础。双人零和中的平均策略结论有明确前提。

**31**　[Monte Carlo Sampling for Regret Minimization in Extensive Games](https://proceedings.neurips.cc/paper_files/paper/2009/hash/00411460f7c92d2124a67ea0f4cb5f85-Abstract.html)  
Lanctot 等 · NeurIPS · 2009 · 方法迁移。MCCFR 用采样减少遍历成本。采样方案的理论性质和九人自博弈的泛化需要分别检验。

**32**　[Deep Counterfactual Regret Minimization](https://proceedings.mlr.press/v97/brown19b)  
Brown 等 · ICML · 2019 · 方法迁移。神经网络逼近反事实遗憾。可对比显式分桶与神经表示，保留双人与多人的理论边界。

**33**　[Action Translation in Extensive-Form Games with Large Action Spaces: Axioms, Paradoxes, and the Pseudo-Harmonic Mapping](https://cdn.aaai.org/ocs/ws/ws1109/7185-30512-1-PB.pdf)  
Ganzfried 与 Sandholm · AAAI 工作坊 · 2013 · 方法迁移。研究下注不在候选菜单时的映射误差。可扩展到多人行动重开和跨越费用门槛的情况。

**34**　[Computing Robust Counter-Strategies](https://poker.cs.ualberta.ca/publications/NIPS07-rnash.pdf)  
Johanson 等 · NeurIPS · 2007 · 方法迁移。受限纳什响应平衡模型正确时的收益与模型错误时的损失。原德州实验为双人。

**35**　[A Unified Game-Theoretic Approach to Multiagent Reinforcement Learning](https://arxiv.org/abs/1711.00832)  
Lanctot 等 · NeurIPS · 2017 · 方法迁移。策略空间响应预言机（PSRO）维护策略池并学习响应。论文含三人 Leduc 简化扑克。

**36**　[α-Rank: Multi-Agent Evaluation by Evolution](https://www.nature.com/articles/s41598-019-45619-9)  
Omidshafiei 等 · Scientific Reports · 2019 · 方法迁移。从演化动力学评估循环克制关系。排名受所选元博弈影响，不能替代全局最优性证明。

**37**　[Approximate exploitability: Learning a best response in large games](https://arxiv.org/abs/2004.09677)  
Timbers 等 · arXiv 修订版 · 2022 · 方法迁移。以学习到的近似最佳响应探测策略弱点。在固定其他策略时，可行偏离的真实收益只能给出最优偏离收益的下界，估计值另有抽样误差。

**38**　[Guarantees for Self-Play in Multiplayer Games via Polymatrix Decomposability](https://arxiv.org/abs/2310.11518)  
MacQueen 与 Wright · NeurIPS · 2023 · 简化扑克。近似分解为两两常和交互并满足子博弈稳定性时，可约束自博弈策略的脆弱性。实验证据来自 Leduc。

**39**　[Opponent Modeling in Multiplayer Imperfect-Information Games](https://arxiv.org/abs/2212.06027)  
Ganzfried、Wang 与 Chiswick · arXiv 修订版 · 2024 · 简化扑克。三人 Kuhn 扑克中，利用重复互动估计多个对手的行为。完整德州里的隐牌和动作空间大得多。

**40**　[Variable Bound Tightening for Nash Equilibrium Computation in Multiplayer Imperfect-Information Games](https://arxiv.org/abs/2606.25997)  
Ganzfried · 预印本 · 2026 · 简化扑克。以三人 Kuhn 评估变量界限对数值求解速度的影响。适合构造小规模精确对照。

**41**　[Projected Exploitability Descent for Nash Equilibrium Computation in Multiplayer Imperfect-Information Games](https://arxiv.org/abs/2606.29169)  
Ganzfried · 预印本 · 2026 · 简化扑克。在扩展三人 Kuhn 中，直接优化偏离收益的替代目标并与虚拟博弈、CFR 比较。尚无完整九人结果。

**42**　[Safe Subgame Resolving in Multiplayer Games](https://arxiv.org/abs/2611.25981)  
Li 与 Huang · 预印本 · 2026 · 简化扑克。用条件性证书控制重求解导致的最佳响应差距增量。三人 Leduc 和至多六人 Kuhn 实验，未证明完整多人德州安全。

**43**　[Real-Time Parallel Counterfactual Regret Minimization](https://arxiv.org/abs/2605.19928)  
Li 与 Huang · 预印本 · 2026 · 方法迁移。CPU 与 GPU 批量处理限深搜索，在单挑无限注验证。多人树的并行效率与内存应独立测量。

**44**　[Learning a Value Analysis Tool for Agent Evaluation](https://ijcai.org/proceedings/2009/326)  
White 与 Bowling · IJCAI · 2009 · 多人德州。用历史数据学习控制方差所需的价值函数，包含六人限注德州。适合比较不同对手群体的估值误差。

**45**　[AIVAT: A New Variance Reduction Technique for Agent Evaluation in Imperfect Information Games](https://cdn.aaai.org/ojs/11481/11481-13-15009-1-2-20201228.pdf)  
Burch 等 · AAAI · 2018 · 方法迁移。使用已知策略和局面价值估计减少评测噪声。单挑实验为主，多人版本见 Pluribus 补充材料。

**46**　[Automating Collusion Detection in Sequential Games](https://cdn.aaai.org/ojs/8674/8674-13-12202-1-2-20201228.pdf)  
Mazrooei 等 · AAAI · 2013 · 简化扑克。从可疑合作给各方收益带来的影响检测串通，在三人简化限注德州验证。不能据单手不寻常动作认定作弊。

**47**　[Information theoretic approach to detect collusion in multi-agent games](https://proceedings.mlr.press/v180/bonjour22a.html)  
Bonjour 等 · UAI · 2022 · 简化扑克。从行为之间的信息依赖识别可疑合作，扑克实验使用三人 Leduc。完整桌上公共牌和行动顺序都会诱发相关性。

**48**　[OpenSpiel: A Framework for Reinforcement Learning in Games](https://arxiv.org/abs/1908.09453)  
Lanctot 等 · 开源环境论文 · 2019 · 研究工具。多智能体博弈环境。适合对照简化游戏的枚举解与近似解，移植时要逐条核实规则。

**49**　[PokerKit: A Comprehensive Python Library for Fine-Grained Multi-Variant Poker Game Simulations](https://arxiv.org/abs/2308.07327)  
Kim · IEEE Transactions on Games 修订稿 · 2024 · 研究工具。细粒度扑克模拟与手牌评估，适合独立核查筹码、行动、全押与边池。

**50**　[Recording and Describing Poker Hands](https://arxiv.org/abs/2312.11753)  
Kim · IEEE CoG · 2024 · 研究工具。PHH 牌谱格式。记录换街、筹码、动作与发牌，便于分离历史可见信息和事后标签。

**51**　[Poker Hand Histories · PHH](https://github.com/uoftcprg/phh-dataset)  
Kim · 数据仓库 · 2026 · 数据资源。公开仓库含 Pluribus 的 10,000 手。匿名 HandHQ 全集需查看具体 Zenodo 版本，牌桌大小混合。

**52**　[A Dataset of Poker Hand Histories · HandHQ](https://doi.org/10.5281/zenodo.24632964)  
Kim · Zenodo 固定版本 · 2026 · 数据资源。本次九人重算使用项目已缓存的指定分段。2009 年 7 月的连续文件片段，非随机九人样本。

## 如何复算

从项目根目录运行。使用 Python 3.9 以上版本及项目已有的本地缓存、原始模拟记录和裁判。Pluribus 输入是脚本顶部指定版本的仓库压缩包，可以单独运行。脚本只读，不需要访问账号。若缺少本地缓存，可省略相应选项。

```sh
make build/wpk2_phh build/wpk2_public
python3 -B reports/multiplayer-holdem-survey/count_pots.py --handhq .local/wpk2/phh --wpk .local/wpk2/CalExam1 --phh phh.tar.gz
```
