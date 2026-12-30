# 策略版本目录

| 版本 | 名称 | 模式 | 说明 |
| --- | --- | --- | --- |
| [wpk9-v2](wpk9-v2/README.md) | 九人桌估值与多人搜索 | 本地推理 / 模拟对战 | 六套房规按各自验收结果标记，可独立使用，保留原有策略入口 |
| [wpk9-v1](wpk9-v1/README.md) | 九人桌离线实验室 | run / cycle | v0.5 至 v1.0，独立评测、训练续跑和分房规晋级，未切换正式策略 |
| [hu100-v1](hu100-v1/README.md) | River v3 基础策略 | base | 1.0.0，双人单挑 100 BB 永久基准 |
| [hu100-v1.1.0](hu100-v1.1.0/README.md) | 河牌全下防守 | defense | 研究候选，需显式选择 |
| [hu100-v1.2.0](hu100-v1.2.0/README.md) | 低内存河牌防守 | defense | 沿用 1.1.0 的权重和防守规则，需显式选择 |
| [hu100-v1.3.0](hu100-v1.3.0/README.md) | 河牌混合防守 | defense | 使用公共范围选择混合比例，研究候选，需显式选择 |
| [hu100-v1.3.1](hu100-v1.3.1/README.md) | 河牌首注全下混合防守 | defense | 限制混合的应用条件，面对加注全下沿用 1.2.0，需显式选择 |
| [hu100-v1.4.0](hu100-v1.4.0/README.md) | 完整河牌策略 | plan | 研究版，支持新的下注尺度与先前策略锁定 |
| [hu100-v1.5.0](hu100-v1.5.0/README.md) | 河牌精度与直接全下防守 | robust | 研究版，对直接全下的策略修正设置双重风险上限 |

[hu100-v1.6.0-rc1](hu100-v1.6.0-rc1/README.md) 为多范围求解研究候选，保留独立的本地归档和实战记录。

[初次防守实验](hu100-defense-prototype-01/README.md)在两处受限局面退步，仅保留实验记录。

[全河牌策略实验 01](../reports/hu100-river-plan-01.md) 在离线受限树测试两种下注菜单，尚未接入对战。

## 按场景选择策略

[场景目录](scenarios.json)按每手开始时实际发到手牌的人数和完整规则编号匹配策略。六人开局后四人弃牌，剩两人争夺底池时仍属于六人场景。初始人数会影响位置、行动历史和范围估计。

| 系列 | 起手人数 | 规则 | 状态 |
| --- | ---: | --- | --- |
| `hu100` | 2 | 无限注现金局，盲注 50/100，每手重置 100 BB，无前注、无抽水 | 已启用，固定基准 `hu100-v1` |
| `6max` | 6 | 待定 | 仅预留命名 |
| `3max` | 3 | 待定 | 仅预留命名 |
| `9max` | 9 | [微扑克好友桌第三版方案](9max-wepoker/plan-v3.md) · [技术设计](../docs/wepoker9-technical-design.md) | [v0.4.1](../reports/wepoker9-v0.4.1.md)支持六套自博弈参数、多人求解与天梯回归，未注册为正式策略 |

在仓库根目录查询。返回值为 JSON。缺少人数或规则、规则不符、版本不存在、多人场景尚未启用时，查询会返回非零退出码。调用方应停止自动选取策略。

```bash
python3 -B tools/scenarios.py list
python3 -B tools/scenarios.py check
python3 -B tools/scenarios.py resolve --players 2 --rules HU100-50-100-0-0-v1
```

默认返回本场景的永久基准，指定 `--version 版本ID` 才会选择其他已登记版本。`check` 离线核对基准说明数据的 SHA-256、版本号、父版本链、规则和文件清单，实际运行包另用下方的 `verify` 命令校验。

未来每种起手人数、筹码深度、盲注、抽水、前注和筹码重置方式的组合需独立确定规则编号、引擎支持、权重、对手池和永久基准。多人系列正式命名时加入规则标识，例如 `6max-<规则标识>-v1.0.0`。目前没有注册为正式版本的多人策略。仅编辑目录状态无法启用单挑引擎处理多人牌局。不同系列不互设父版本，不合并收益统计。

## 版本号和父子关系

- 首版保留已有 ID `hu100-v1`，对应 1.0.0，不再创建重复的 `hu100-v1.0.0`。同一场景后续使用 `hu100-v主.次.修订`。关键接口不兼容时升主版本，模型、策略、搜索功能变更升次版本，兼容修复升修订版本。改变牌局规则时另开系列。
- 标题用自然语言说明这版的变化。快照 ID、说明目录名、建议 Git 标签名保持一致。对同一策略进行新的测量只增加报告。像 Slumbot 的 200BB 适配，用独立评测名记录，无需给 HU100 策略升版。
- 模型、代码或运行配置一旦发生影响决策的改动，分配新 ID。父版本标明从哪一版演进，评测报告另行记录对照的是哪个版本。“编号更新”和“实力进步”分别判断。
- 每版 README.md 是可编辑的版本说明，需记录目标、变更、数据和权重来源、许可、回归表现、局限和恢复方式。release.json 固定身份，archive.json 固定归档摘要和每个文件的清单。不要覆盖历史压缩包。敏感信息、会话凭据和训练原始数据禁止写入说明。

## 保存下一版

先准备 Markdown 正文，以下为新版本命令示例。脚本本地构建、冻结、打包、独立重编译、验证摘要并创建说明页，不执行远程发布。正式创建以后把新说明页加到本目录索引。权重不变时可略去 model 参数。已有快照可先用 version_archive.py pack，再给 version_card.py 传 --existing，仅登记归档。

```bash
python3 -B tools/version_card.py hu100-v1.6.0 --parent hu100-v1.5.0 --mode base \
  --scenario hu100 --players 2 --rules HU100-50-100-0-0-v1 \
  --title '基础模型更新' --notes path/to/notes.md --model path/to/model.onnx
```

此处版本号仅作命令示例。既有脚本只传完整的 `hu100` 版本号时，名称本身已指定场景。若指定 `--players` 或 `--rules`，需同时传入两项，并与版本号的场景一致。

如果模型是独立训练或取得的权重，发布前在说明里补齐上游仓库、完整 revision、文件路径、文件 SHA-256、授权、训练或转换过程。自定义模型的许可和第三方再分发权需单独检查。首次快照使用 [上游固定版本](https://huggingface.co/christianengel/river-hunl-rnad-v3/tree/ccbcf991fed64d8834e969f38b323660f5677890) 转化后的 ONNX，保留了原始许可。

## 如何存放代码和权重

1. GitHub 仓库保存源码、`versions/`、测试和脱敏报告。发布时让标签指向包含对应源码的提交。普通 Git 可提交当前 41.51 MiB 的权重，但持续纳入二进制版本会扩大 Git 历史。单文件超过 50 MiB 会警告，超过 100 MiB 会阻止，网页上传上限 25 MiB。[GitHub 文件限制](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)
2. 现阶段建议用同名 GitHub Release 备份经验证的离线包和独立校验值。单个附件必须小于 2 GiB。Git LFS 也是选择，适合希望检出代码时同时拉取权重的团队。[GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [Git LFS](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)
3. 开始训练自有模型、共享多个权重或需要独立下载时，建议把实际运行版权重和模型卡另外存入 Hugging Face。GitHub 记录 repo_id、完整 commit、文件路径、SHA-256 和对应策略版本，不依赖可移动的 main。可先用私有仓库。只有上游原版、尚未上传转换版时，应区分上游引用和本地运行版摘要。[指定修订下载](https://huggingface.co/docs/huggingface_hub/guides/download) · [模型卡](https://huggingface.co/docs/hub/model-cards)
4. 本地 `.local/` 已被 Git 忽略。Git 提交或打标签不会自动备份归档。应把恢复包另存到独立介质或获授权的远程存储。从 GitHub 恢复时要下载对应 Release 的便携包，用标签中的校验值验证。

## 在新仓库恢复永久基准

新版仓库可直接从 [GitHub Release](https://github.com/shikanon/TexasHoldem-AI/releases/tag/hu100-v1) 的便携包离线导入。请保留下载的压缩包。冻结二进制的部署目标为 macOS 27.2、Apple Silicon。

```bash
python3 -B tools/import_reference.py ~/Downloads/hu100-v1-portable.zip
python3 -B tools/scenarios.py check
.local/bench/versions/hu100-v1/build/hu analyze --hand AhKd --mode base --seed 111
```

导入时以仓库登记的摘要为准，校验内外两层包，并创建 `.local/bench/versions/hu100-v1`。不执行包内代码，不覆盖既有快照或不一致的运行库。该快照指向当前仓库的评测工具。首次编译新候选和配置外部对手仍需按源码安装说明准备依赖。直接运行离线引擎也可按压缩包中的 RESTORE.md 操作。

## 验证与恢复本地内包

```bash
python3 -B tools/version_archive.py verify hu100-v1
python3 -B tools/version_archive.py restore hu100-v1 .local/restored-hu100-v1
cd .local/restored-hu100-v1
build/hu analyze --model candidate/river-compact.onnx --mode base --hand AhKd --seed 111
```

恢复目标必须不存在。内部 ZIP 去除了相同文件的重复副本，解压后需要恢复工具补全。单独携带时可使用带恢复脚本的 portable.zip，按包内 RESTORE.md 操作。验证代码和二进制属于特定平台，其他平台需另行构建、评测并记录产物摘要。

在仓库根目录用 `python3 -B tools/portable_release.py 版本ID` 创建便携包，已存在时拒绝覆盖。用 `--report 报告文件名` 可附带 reports 目录下的指定 Markdown 或 JSON 文件，可重复指定。该工具不会收集本地牌谱、令牌或虚拟环境。先自行检查拟分发的版本说明与报告，再发布。外层 ZIP 的校验值写入同目录的 .sha256 文件。

## 研究候选与永久版本的边界

[hu100-v1.1.0 实验报告](../reports/hu100-v1.1.0.md)区分有时间预算的实测与离线策略复算。研究版本必须显式选择。`hu100-v1` 的 Git 标签、发行包和默认场景映射均保持不变。版本包封存可运行引擎，封存后增加的分析工具随 Git 研究分支保留。恢复后复现实验还需要另存的原始日志。
