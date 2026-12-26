# hu100-defense-prototype-01 · 河牌全下防守初试

开发实验，未通过逐局面回归。源自 [hu100-v1](../hu100-v1/README.md)，保留原 ONNX 权重，父节点求解后只改变河牌面对全下时的跟弃。初版仅约束局部攻击收益，无条件全下收益不能上升，简化树里的攻击者最佳响应收益要下降。

[六个冻结局面的受限树复算](../../reports/hu100-defense-prototype-01-river.json)表明，平均可利用度从根底池的 25.27% 降至 15.62%，但 limped_paired 从 16.71797% 升至 16.72420%，face_bet 从 19.80361% 升至 19.98956%。两处都涉及对手在河牌先过牌、后全下，局部攻击者的范围与上游最佳响应可选择的范围不同。不作为默认策略，也不参与正式版本选择。

[本机归档清单](archive.json)固定本次失败实验。可执行程序、权重及代码保存在本地，恢复时运行 `python3 -B tools/version_archive.py restore hu100-defense-prototype-01 .local/prototype-01`。
