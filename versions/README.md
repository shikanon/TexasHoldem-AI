# 策略版本目录

| 版本 | 名称 | 模式 | 说明 |
| --- | --- | --- | --- |
| [hu100-v1](hu100-v1/README.md) | River v3 基础策略 | base | 1.0.0，双人单挑 100 BB 永久基准 |

## 版本号和父子关系

- 首版保留已有 ID `hu100-v1`，对应 1.0.0，不再创建重复的 `hu100-v1.0.0`。后续使用 `hu100-v主.次.修订`。规则或关键接口不兼容时升主版本，模型、策略、搜索功能变更升次版本，兼容修复升修订版本。若改为其他筹码深度的正式产品，另开系列。
- 标题用自然语言说明这版的变化。快照 ID、说明目录名、建议 Git 标签名保持一致。对同一策略进行新的测量只增加报告。像 Slumbot 的 200BB 适配，用独立评测名记录，无需给 HU100 策略升版。
- 模型、代码或运行配置一旦发生影响决策的改动，分配新 ID。父版本标明从哪一版演进，评测报告另行记录对照的是哪个版本。“编号更新”和“实力进步”分别判断。
- 每版 README.md 是可编辑的版本说明，需记录目标、变更、数据和权重来源、许可、回归表现、局限和恢复方式。release.json 固定身份，archive.json 固定归档摘要和每个文件的清单。不要覆盖历史压缩包。敏感信息、会话凭据和训练原始数据禁止写入说明。

## 保存下一版

先准备 Markdown 正文，以下为新版本命令示例。脚本本地构建、冻结、打包、独立重编译、验证摘要并创建说明页，不执行远程发布。正式创建以后把新说明页加到本目录索引。权重不变时可略去 model 参数。已有快照可先用 version_archive.py pack，再给 version_card.py 传 --existing，仅登记归档。

```bash
python3 -B tools/version_card.py hu100-v1.1.0 --parent hu100-v1 --mode base \
  --title '河牌防守调整' --notes path/to/notes.md --model path/to/model.onnx
```

如果模型是独立训练或取得的权重，发布前在说明里补齐上游仓库、完整 revision、文件路径、文件 SHA-256、授权、训练或转换过程。自定义模型的许可和第三方再分发权需单独检查。首次快照使用 [上游固定版本](https://huggingface.co/christianengel/river-hunl-rnad-v3/tree/ccbcf991fed64d8834e969f38b323660f5677890) 转化后的 ONNX，保留了原始许可。

## 如何存放代码和权重

1. GitHub 仓库保存源码、`versions/`、测试和脱敏报告。发布时让标签指向包含对应源码的提交。普通 Git 可提交当前 41.51 MiB 的权重，但持续纳入二进制版本会扩大 Git 历史。单文件超过 50 MiB 会警告，超过 100 MiB 会阻止，网页上传上限 25 MiB。[GitHub 文件限制](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github)
2. 现阶段建议用同名 GitHub Release 备份经验证的离线包和独立校验值。单个附件必须小于 2 GiB。Git LFS 也是选择，适合希望检出代码时同时拉取权重的团队。[GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [Git LFS](https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage)
3. 开始训练自有模型、共享多个权重或需要独立下载时，建议把实际运行版权重和模型卡另外存入 Hugging Face。GitHub 记录 repo_id、完整 commit、文件路径、SHA-256 和对应策略版本，不依赖可移动的 main。可先用私有仓库。只有上游原版、尚未上传转换版时，应区分上游引用和本地运行版摘要。[指定修订下载](https://huggingface.co/docs/huggingface_hub/guides/download) · [模型卡](https://huggingface.co/docs/hub/model-cards)
4. 本地 `.local/` 已被 Git 忽略。Git 提交或打标签不会自动备份归档。应把恢复包另存到独立介质或获授权的远程存储。从 GitHub 恢复时要下载对应 Release 的便携包，用标签中的校验值验证。

## 验证与恢复

```bash
python3 -B tools/version_archive.py verify hu100-v1
python3 -B tools/version_archive.py restore hu100-v1 .local/restored-hu100-v1
cd .local/restored-hu100-v1
build/hu analyze --model candidate/river-compact.onnx --mode base --hand AhKd --seed 111
```

恢复目标必须不存在。内部 ZIP 去除了相同文件的重复副本，解压后需要恢复工具补全。单独携带时可使用带恢复脚本的 portable.zip，按包内 RESTORE.md 操作。验证代码和二进制属于特定平台，其他平台需另行构建、评测并记录产物摘要。

在仓库根目录用 `python3 -B tools/portable_release.py 版本ID` 创建便携包，已存在时拒绝覆盖。用 `--report 报告文件名` 可附带 reports 目录下的指定 Markdown 或 JSON 文件，可重复指定。该工具不会收集本地牌谱、令牌或虚拟环境。先自行检查拟分发的版本说明与报告，再发布。外层 ZIP 的校验值写入同目录的 .sha256 文件。
