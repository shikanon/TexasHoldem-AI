# WPK9 历史引擎与回归

[历史工具](../tools/wepoker9_history.py)在本地按固定提交重建引擎。比较对象为 v0.2.0 的 `rollout`、v0.3.0 的 `multiway` 和本地候选的 `research`。仅执行合成牌例，不与 HU100 共用权重、比赛或指标。

## 首次构建与复查

从本仓库根目录运行。需要包含这两个提交的 Git 历史、Python 3、Clang C++20 和仓库指定的 nlohmann/json 头文件。缺少头文件时使用 `bash tools/setup_json.sh`。若历史目录已经存在，跳过第一条命令，直接核验。

```bash
nice -n 15 python3 -B tools/wepoker9_history.py freeze build/wpk9-history
python3 -B tools/wepoker9_history.py verify build/wpk9-history/manifest.json
nice -n 15 make -j1 build/wepoker9
out="$(mktemp -d)"
nice -n 15 python3 -B tools/wepoker9_history.py compare build/wpk9-history/manifest.json "$out/history.json" --candidate build/wepoker9 --continuation research
nice -n 15 python3 -B tests/wepoker9_history_test.py
```

- v0.2.0 固定 `025bef00d16dece31a941e1ba094c90148e7f6a5`，v0.3.0 固定 `5e0e32c5eed9668bbb88f3669c51c57611ff661c`。每次构建只在新目录写入，依次编译，两个版本完成后才写 `manifest.json`。工具不切换分支，也不读取工作区的引擎源码或修改现有二进制文件。
- 清单含提交、策略、源文件与可执行文件摘要、编译器和构建参数。每个 `binary` 相对清单目录定位。复查会从指定提交读取相应 Git 对象重算源码摘要，验证实际文件、路径和可执行文件。换机器或编译器后，重新在新目录构建。摘要用于发现意外变更，清单与可执行文件需来自可信的本地构建，不应用于验证第三方提供的程序。
- 对照测试使用与原构建相同的可见输入。当前机器独立重建的二进制与缓存的历史二进制摘要不同，两个版本各自的 108 例记录字段经核对一致。比较采用版本自己的历史策略，不能用现行同名参数替代历史可执行程序。

## 六组规则，逐个版本 108 例

每组使用 3/6、满九人、各席前注为 3 或 6、按整手向下取整。收费为见翻牌 3%、每手 3%（均封顶 18）或退未跟注后满 100 固定收 100。测试不计保险。

| 每组数量 | 局面 | 独立验算 |
|---:|---|---|
| 6 | 从 v0.3.0 提交内的[原始样例](../reports/wepoker9-v0.3.0-probe.json)提取 UTG 首动、按钮挤压、三人转牌、四人面对下注、九人翻牌、三人河牌 | 改变前注保持盲注和行动不变，底池相差 27，最大加到额相差 3，跟注价格和最小加注额不变。核对当前行动席和候选菜单，若有执行分布则检查归一化与落子支持 |
| 4 | 持必胜四条面对河牌最后一次全下，跟齐毛池为 99、100、101、661 | 以跟齐毛额减费用再减本次补齐数，判断实际跟弃和 `call_minus_fold` |
| 8 | 翻前全弃与退款、上述四个底池实结、平分零头、比例分摊和主池优先两种主边池 | 逐席验算投入、退款、资格、费用分层、赢家、派彩、净额、下手余额和公开动作顺序 |

默认统一为 24 次迭代，强调检查公共状态、计费和动作合法性，可能频繁触发低样本回退。增加 `--iterations` 可比较更充分的搜索。增加 `--recorded` 会对 v0.3 既有六例的原规则恢复原预算和种子，并额外检查 v0.3 的历史动作。时限截断、平台差异可能导致历史动作无法复现，需单独排查。

`contracts_passed` 只说明固定牌例是否通过。每次请求独立启动并使用 3 秒进程监护，异常、非法动作、确定性结算或跟弃偏差和预算不足都会留下失败记录并使命令返回非零。新限时截断标为 `new_limit`，新增回退标为 `new_fallback`。两版都输出概率时，在动作并集上计算总变差距离，超过 0.20 标为 `policy_shift`。合法动作变化单列 `action_change`。这些漂移只提示复查，长期收益按[配对天梯](wepoker9-rating.md)另行评估。
