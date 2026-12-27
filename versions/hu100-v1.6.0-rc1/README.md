# hu100-v1.6.0-rc1 · 多范围河牌防守候选

| 项目 | 记录 |
|---|---|
| 父版本 | [hu100-v1.5.0](../hu100-v1.5.0/README.md) |
| 牌局 | HU100-50-100-0-0-v1，双人单挑，100 BB，无前注及抽水 |
| 模式 | `multi`，手动选择，默认模式保持不变 |
| 引擎 SHA-256 | `fc97cee2e4342ef9a1d1ebadea41d1dd36b810c883960836059f9e0a97738d73` |
| 权重 SHA-256 | `a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf` |
| 本地归档 SHA-256 | `f90d0b762cf4e8843253fb3d3142f72d1a7ea6e948bf16488e22f985c04d5582` |

沿用 River v3 compact 权重。三种对手范围共用一次公共历史推理。每手独立计算，比较两种防守方案在三组范围下的最佳响应代价。Slumbot 的 200 BB 使用单独的测试程序，成绩独立报告。

[评测结果](../../reports/hu100-v1.6.0.md) · [数学与使用方法](../../docs/multi-range.md) · [离线包清单](archive.json)

候选版尚未晋升，不加入正式场景版本选择。离线包仅在本地生成，含引擎、模型以及主要评测工具。补充复盘脚本 multi_recheck.py 随仓库保存。归档恢复需保留本版本清单。

```bash
python3 -B tools/version_archive.py verify hu100-v1.6.0-rc1
python3 -B tools/version_archive.py restore hu100-v1.6.0-rc1 .local/restore-multi
cd .local/restore-multi
build/hu analyze --mode multi --model candidate/river-compact.onnx --threads 2 --limit-ms 2550 \
  --seed 3 --hand AhKd --board Ts4d9d8c2s --actions r400,c,x,x,x,x
```
