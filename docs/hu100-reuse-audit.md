# 开源策略、求解器与独立验证

[回到设计方案](hu100-gto-plan.md) · [数学依据](hu100-math.md) · [评测协议](hu100-evaluation.md)

## 一、采信原则

同一仓库里的算法、权重、默认范围、基准脚本和战绩分别审核。下载成功只表明文件可读，跑得快只说明性能，单个对手的正收益只描述该比赛。每项证据分别保留作者报告、源码核查、本机复现和独立复算四栏，缺少的填“未验证”。

2026-12-26 读取 GitHub 公开仓库元数据时，[River](https://github.com/protortyp/river) 和 [Matteo](https://github.com/matteo-psnt/poker-solver) 各 0 星，[OpenSolver](https://github.com/weston/OpenSolver) 38 星，[CFR-NLHE](https://github.com/dberweger2017/CFR-NLHE-6max) 133 星。星数随时间变化，仅用于提醒维护与外部审查风险。强度排名不得使用星数。个人项目默认限于隔离对照，达到下述条件才进入候选运行包。

| 审查 | 需要存档的证据 | 不通过时 |
|---|---|---|
| 来源与可复现性 | 上游地址、提交、构建器版本、文件大小与摘要、依赖清单、代码及权重各自的许可。完整性校验之外，另查发布者与提交对应关系。 | 缺失来源、许可不清或依赖不可复现的材料不随产品分发。只保留可替代的算法说明。 |
| 隔离和输入契约 | 离线受限进程，禁止非必要联网和访问用户数据。优先读取受检查的 ONNX 与 safetensors，审查算子、形状、内存上界和外部数据引用，禁用任意自定义库。 | 不运行不透明二进制或来源不明的对象反序列化。 |
| 独立复算 | 固定规则、座位、筹码与下注树，对照另一实现的动作、支付与最佳响应；棋力由项目自己的保留对手评测。 | 隔离存在分歧的组件，保存最小失败牌例，禁止拿同源模型及其评价器互相证明。 |
| 更新与退出 | 每次升级锁定差异、重跑规则、性能与策略测试。发布包记录所有输入版本、基准结果和上一个可恢复版本。 | 不自动追随主分支，出现回归恢复上一完整组合，清理不匹配的缓存。 |

## 二、候选资源

| 候选 | 已核实的资源 | 在本项目中的用途与限制 |
|---|---|---|
| [River 源码](https://github.com/protortyp/river/tree/0d437f1091c087328f553349cbe6e2cf7a0d6eee) · [v3 预训练权重](https://huggingface.co/christianengel/river-hunl-rnad-v3/tree/ccbcf991fed64d8834e969f38b323660f5677890) | MIT。训练覆盖 100–200BB。ONNX 策略约 43.5 MB，另有约 47.6 MB 的策略参数和 18.3 MB 的河牌反事实价值网络 | 首选测量对象。ONNX 只允许作为基础策略候选，仓库求解器单独审查。两份策略是同一模型的不同用途版本。 |
| [CFR-NLHE-6max v0.5.3](https://github.com/dberweger2017/CFR-NLHE-6max/releases/tag/v0.5.3) · [模型卡](https://github.com/dberweger2017/CFR-NLHE-6max/blob/main/docs/releases/v0.5.3/MODEL_CARD.md) | 此版本专为单挑 100BB、50/100、无抽水设计。平均策略分三段压缩，合计约 3.2 GB，另需各街分桶表 | 原生 100BB 对手 A。查表失败可能退回均匀随机，必须记下未命中率及其对收益的影响。不能把击中这一漏洞算作接近均衡的证据。 |
| [matteo-psnt/poker-solver v0.1.0](https://github.com/matteo-psnt/poker-solver/releases/tag/v0.1.0) · [评测模块](https://github.com/matteo-psnt/poker-solver/blob/3e1bcd10ca9113f0350a3a2aa49ebd0cdacf6ce4/src/pipeline/evaluation/README.md) | 约 1.95 GB 的 100BB 整局策略包，含第 65,000 轮策略、牌面抽象和日志。仓库提供换座对战、局部最佳响应和受限公共树评测 | 原生 100BB 保留对手 B。锁定发行包，先核实实际打法是否启用了概率过滤。评测代码需要适配不同策略的输入输出。 |
| [OpenSolver](https://github.com/weston/OpenSolver/tree/e3aa3756006121bf833de440236d211dd69a8851) · [命令接口](https://github.com/weston/OpenSolver/blob/e3aa3756006121bf833de440236d211dd69a8851/docs/commands.md) | MIT。支持 Apple Silicon、CPU、Metal 和部分 GPU 后端。提供翻前树、翻后树、范围、下注路径和限时求解 | 作为独立对照，离线复核局面、生成常用开局的参考解。默认翻前树对后续街有简化，需要检查不同深度对开局价值的影响。 |

**已验证范围。** 已完整核验并运行 River ONNX，文件 SHA-256 为 `6477e8e723ae38543c3f6135b77e55a8742da15f7e855ba187c792bb7ca98ad5`。已在 Apple Silicon 编译运行 OpenSolver。两者为独立测试，详见[原始计时](hu100-m5-benchmark.md)。其他策略参数、价值网络和两套牌表只检查了文件清单或部分字节。尚未复现整局收益。

**为什么还要选拔。** River 作者在固定 v3、河牌价值网络和搜索的组合下，对 200BB Slumbot 打了 10,000 手，报告 −3.17 ± 20.99 bb/100。页面上较高的 +6.52 ± 8.55 来自多组配置合并。固定版本的结果跨过零，两个数字都不能预测 100BB 的胜率。[作者实验记录](https://github.com/protortyp/river#benchmarks-200-bb-hunl-50100)

## 三、数据和接入问题

**保留测试集。** Matteo 的 [preflop_chart](https://github.com/matteo-psnt/poker-solver/blob/3e1bcd10ca9113f0350a3a2aa49ebd0cdacf6ce4/src/pipeline/blueprint/preflop.py) 能按下注路径读取 169 类起手牌的动作分布，并标记未训练手牌。在首轮盲评揭晓前禁用这份表做策略设计、数据生成或调参。若使用，就降级为已知对手，另选盲测家族。

**一处已确认的数据问题。** [OpenSolver 随附的 100BB 无抽水预设](https://github.com/weston/OpenSolver/blob/e3aa3756006121bf833de440236d211dd69a8851/viewer/defaults/preflop/Heads-up/100bb/No%20rake.json) 标明使用累计范围权重。大盲拿 A6 同花面对 2.5BB 开局只跟注，加到 11BB 的权重为零。但沿“大盲加到 11BB，按钮再加到 25BB”的路径，同一大盲的 A6 同花又有跟注权重 1。按[项目的范围一致性检查](https://github.com/weston/OpenSolver/blob/e3aa3756006121bf833de440236d211dd69a8851/viewer/preflop_ranges.py#L399-L418)，这条路径不满足前后权重守恒。因此复用求解器，暂不导入这份预设作为完整策略。此发现只针对该预设文件。

**接入时先核对三个细节。**

1. [评测脚本](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/train/slumbot_eval.py) 默认起始筹码是 20,000。100BB 实验要同步检查状态编码、盲注、剩余筹码和合法加注上限。用固定牌例对照 ONNX 和原始策略的动作及加注分布。
2. [河牌价值网络加载器](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/cfv_net.py) 读取 PyTorch 检查点。公开参数为 safetensors，需按模型卡还原 v2 结构并逐项匹配。不能用改扩展名代替格式适配。
3. [River 的搜索代码](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py) 遇到非预设加注时可能用最接近分支更新范围。对手下注 83% 底池时，应保留真实金额，比较原实现和把 83% 加回上一个决策点重算的结果。若搜索改变了本手实际采用的策略，后续范围也必须与之同步。

## 四、River 专项核查

以下依据固定提交做静态审查。右栏是验证任务，未运行的行为风险不能写成实测漏洞。

| 源码中看到的差异 | 使用前必须验证 |
|---|---|
| [CPU 遗憾更新](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L1060-L1067) 先裁掉旧负遗憾，再加本轮遗憾。[DCFR 论文](https://arxiv.org/pdf/1809.04040) 中 β 为 0 的折扣系数为 1/2。 | 把上游变体与标准 DCFR 分成两个实验。对正负遗憾及前两轮平均权重逐项验算，检查更新次序。 |
| [未请求可利用度](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L838-L845) 和[无兼容组合](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L1240-L1257) 时都可能返回 0。 | 独立记录“已算”“未算”“输入无效”。无效范围拒绝求解，未计算不参与均值或达标率分子。 |
| 转牌的[迭代遍历](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L1004-L1017) 可以用河牌网络，[最佳响应路径](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L1101-L1116) 在对应终点用摊牌矩阵。 | 用独立、包含后续河牌下注的完整测试树复算。禁止用另一种续局的低误差给该网络背书。 |
| [CPU 与 CUDA 默认河牌样本](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/search.py#L698-L701) 分别为 16 和 48，代码按牌序取固定子集。 | 显式用 48 张公共候选并逐对底牌屏蔽冲突，再测采样。单独比较样本数、花色置换、尾部偏差和时间，避免把算法改变记为硬件加速。 |
| [策略采样、历史编码和批量概率](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/train/slumbot_eval.py#L579-L704) 存在裁剪、原始 softmax 两条路径，历史最多编码 32 项。[范围回放](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/train/slumbot_eval.py#L925-L1013) 另有平滑。 | 以真正执行的混合概率为准，先关裁剪与平滑，再独立做消融。对比同一组合的单次推理和批量推理，重点测对子、同花、重复金额与超长历史。 |
| [CFV 网络](https://github.com/protortyp/river/blob/0d437f1091c087328f553349cbe6e2cf7a0d6eee/src/gpu_poker/cfv_net.py#L1-L12) 的两个槽位按翻后先手、后手排列；评测客户端固定己方座号，按钮可变。 | 按实际位置往返映射 BB 与 BTN。交换物理座号并保持牌局角色，逆映射后 EV 和分布应一致。 |

**比较器独立性。** [OpenSpiel](https://github.com/google-deepmind/open_spiel) 用于小博弈精确评估，[PokerKit](https://pokerkit.readthedocs.io/en/stable/simulation.html) 用于规则对拍。[b-inary/postflop-solver](https://github.com/b-inary/postflop-solver) 可作停更的离线对照，单列 AGPL-3.0。若部署求解器也来自 OpenSolver，则 OpenSolver 的长时运行仅能测收敛差异，还需独立评估器。将同一实现的分支、同一训练种子的续训、共享教师的模型归为同一来源家族。

**云端备选。** [GTOpen](https://github.com/MatthewPDingle/GTOpen/blob/e9dc355e9ade28345a6663d2503d3204bb438960/docs/technical_reference.md#performance) 的 RTX 3090 两例约 6.67 和 11.11 秒，排除了建树和首次上传。[CUDA Poker Solver](https://github.com/JulienDanh/cuda-poker-solver/tree/3bdb0e09df48c7dde1ef369567cfa40e679ddc8c) 可离线测转牌。一律统一范围、树、精度及计时边界后再比较。云端仅加速离线工作。

## 五、现阶段不选的路线

- [ReBeL](https://arxiv.org/pdf/2007.13544) 适合借鉴范围和价值评估方法。作者未发布扑克实现，完整实验的数据生成使用 90 台各有 8 张 V100 的机器。首版无需复现整个训练流程。
- [DecisionHoldem](https://github.com/AI-Decision/DecisionHoldem) 可作为搜索方法参考。其公开版本另有[搜索源码完整性问题](https://github.com/AI-Decision/DecisionHoldem/issues/9)，暂不作为运行依赖。
- [Poker Sharingan](https://huggingface.co/markokraemer/sharingan-2) 面向六人桌。即使筹码同为 100BB，起始人数和范围也不同。
- [GTO Wizard Benchmark](https://arxiv.org/abs/2603.23660) 与 River 所用的 Slumbot 评测均为 200BB。需要外部标尺时独立建组，禁止与 100BB 成绩合并。
