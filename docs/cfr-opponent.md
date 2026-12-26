# T2 对手 · CFR-NLHE-6max v0.5.3

适配对象是[官方 v0.5.3](https://github.com/dberweger2017/CFR-NLHE-6max/releases/tag/v0.5.3) 的双人 100BB 策略。固定[源码提交 74f1be71](https://github.com/dberweger2017/CFR-NLHE-6max/tree/74f1be71c1b0f4851dac5e701862e22a1290da23)，两人每手重置 10,000 筹码，盲注 50/100，无前注、无抽水。保留官方 K50 牌表、v2 下注菜单、历史动作映射和未命中时的处理。适配器不做搜索。

## 无权重自测

先在仓库根目录运行下列命令。自测依赖上游公开状态和菜单代码、Python 3.11 以上及 NumPy。若已通过 `bash tools/compact.sh` 生成优化版 River，可直接使用 `.local/graph/bin/python`。否则单独创建测试环境即可。

```bash
make setup
make -j2 build/hu
python3.12 -m venv .local/menu-test
.local/menu-test/bin/python -m pip install numpy==1.26.4
.local/menu-test/bin/python tools/cfr_download.py --source-only
.local/menu-test/bin/python tools/cfr_bridge.py --self-test
build/hu arena --opponent cfr-fixture --cfr-python .local/menu-test/bin/python --deals 8 --seed 20261226
```

`--source-only` 下载并校验 25 个文件，放在 `.local/cfr-src`。自测用真实的公开状态回放和合法动作菜单，覆盖两个按钮位、平跟后大盲选项、83% 底池下注、短码全下、拒绝重复牌和提前发牌。对战测试对菜单均匀赋权，响应固定标记 `fixture_only=true`、`mode=synthetic_menu` 和 `fallback=true`。此模式只能验证接口和动作合法性，所得收益不可作为外部对手成绩。

## 安装和验证发布包

正式运行按[官方安装说明](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/docs/releases/v0.5.3/INSTALL.md)使用独立 Python 3.11 环境。上游依赖清单固定了 NumPy 和 Git 版本的 pokers。后者从源码构建，需要 Git、Rust 和 Cargo。12 项下载合计 4,580,356,419 字节，首次加载还会在 `.local/cfr-model` 组装 3,196,291,551 字节的完整模型。建议预留至少 8 GB 可用空间，另留 Python 环境和临时下载空间。

```bash
python3.11 -m venv .local/cfr-env
.local/cfr-env/bin/python tools/cfr_download.py --source-only
.local/cfr-env/bin/python -m pip install -r .local/cfr-src/requirements-play.txt
.local/cfr-env/bin/python tools/cfr_download.py
.local/cfr-env/bin/python tools/cfr_download.py --verify
```

- 完整下载写入 `.local/cfr`。重新运行同一命令可续传。加 `--asset flop-k50.bin` 可只处理指定文件。下载器发送 HTTP Range，服务端返回完整文件时从头写入临时文件。只有长度、SHA-256 均匹配才能替换目标。
- `--verify` 离线核对源文件、12 项发布文件及[上游验证器](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/policies/hu100_bundle.py)固定的整体模型摘要、发布审批与源码身份。发布目录只允许包含官方 12 个文件，不能往里面写日志。
- 首次启动需要等待校验、组装和载入 97,290,578 条记录。竞技场复用同一子进程，将预热请求排除在正式计数之外。发布包、完整模型与只读缓存共约 12.8 GiB，其中缓存约 5.5 GiB。首次并行构建还需要临时空间，建议预留 30 GiB。

## 真实对战

```bash
build/hu arena --opponent cfr --cfr-python .local/cfr-env/bin/python \
    --deals 100 --seed 20261226 --output .local/cfr-arena-100.jsonl
```

`--deals` 给出独立牌序组数。竞技场每组交换座位。输出日志需使用新文件名。缺失文件、校验失败、非法菜单或加载异常均报错并中止，不能用测试菜单补局。

## 复现默认基础策略的 10 万手评测

在仓库根目录按 [README](../README.md) 准备好本方的 compact 模型、可执行文件和上面的完整发布包。第一次运行需要构建一次缓存。有 `.local/cfr-cache/prepared.json` 时直接运行比赛命令，使用全新输出目录。

```bash
make -j4 build/hu build/mine
.local/cfr-env/bin/python tests/cfr_cache_test.py
.local/cfr-env/bin/python tools/cfr_cache.py --workers 10
.local/cfr-env/bin/python tools/cfr_match.py .local/cfr-repeat --jobs 8 --seed 202612261617
```

准备工具先验证所有资产和组装后的完整模型。按整行切分原始记录，各段使用发布版 `AveragePolicy` 解析。合并表时检查键全局严格有序，逐项核对菜单、偏移、概率位模式、访问次数和零权重标志，再用上游的 `policy_cache` 写入。比赛启动时给上游构造器指定已校验的只读缓存，仍由发布版加载器核验模型身份和映射设置。

比赛开始前将策略、二进制、脚本、缓存摘要和牌序范围写入 `plan.json`。每副牌的两手由同一个进程完成。两个座位、两个策略各用独立的动作随机流。分片校验后按牌序拼接，`build/mine` 重放完整牌谱，`tools/evaluate.py` 以每副牌的双座平均收益计算区间。中断后可加 `--resume`，只允许恢复配置和摘要完全相同的实验。相同种子重放不能算新增样本。批量并发的耗时不代表 Mac 单桌响应时间。

要独立复核规则，可将原始种子生成的牌序交给上游 `Hand` 和 Rust `pokers`。下列命令逐手核对动作、CFR 菜单、公共牌、筹码和结算，并在每个决策处比对桥接器重建的视图与原生视图。回放读取已记录的动作，不重抽动作或重新计算策略概率。

```bash
clang++ -O2 -std=c++20 -Iinclude -isystem .local/include tests/cfr_deals.cpp build/game.o build/common.o -o build/cfr_deals
.local/cfr-env/bin/python -B tests/verify_cfr_match.py .local/cfr-repeat --workers 8 --sample-every 1 > .local/cfr-repeat/rust-replay.json
.local/cfr-env/bin/python tools/cfr_breakdown.py .local/cfr-repeat
```

## 接口与报告口径

C++ 通过标准输入向常驻 `tools/cfr_bridge.py` 发送每行一个 JSON 对象。请求只携带当前行动者的两张底牌、可见公共牌、按钮座位和真实下注历史。下面示例中翻前按钮加到 250，大盲跟注，翻牌大盲下注 415。

```json
{"button":0,"hand":"AcJd","board":"As7d3c","actions":["r250","c","r415"]}
```

`rN` 表示本街累计加到 N 筹码，`c` 跟注，`x` 过牌，返回的 `f` 表示弃牌。桥接器按[上游 Betting](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/blueprint/action_translation.py) 重建公开事件，再交给 [replay](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/game/observation.py) 生成行动者视图。它不构造对手底牌或未来牌。真实模式直接调用[发布包加载器](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/policies/hu100_release.py)和[带查询记录的策略分布](https://github.com/dberweger2017/CFR-NLHE-6max/blob/74f1be71c1b0f4851dac5e701862e22a1290da23/src/blueprint/average.py)，在原始筹码上检查菜单，抽样由 C++ 统一执行。

每行响应给出 `policy` 中的动作与概率对，以及 `mode`、`fallback`、`reason`、`translation_states` 和 `bound_reached`。失败只返回 `error`。竞技场汇总的 `external_actions` 按下表解读。

| mode | 含义 | fallback |
| --- | --- | --- |
| exact | 查询键有正权重 | false |
| translated | 上游在有限搜索内找到可替代的历史标签，当前筹码和动作不变 | false |
| uniform | 查表缺失且未找到替代，或记录权重为零。按发布版使用均匀概率 | true |
| synthetic_menu | 仅限接口自测 | true |

真实查询总数取前三类计数之和。回退率用 `fallback` 次数除以该总数，避免把同一回退重复计数。另按整手是否出现过均匀回退列出净收益。该分组取决于实际走到的牌局分支与底池大小，不能用来推断取消回退后的表现，也不能据此推断与均衡策略的距离。
