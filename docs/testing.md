# 一起说清测试与验收

## 默认回归

在 Git 工作树根目录使用 Node.js 24、npm、Python 3.12 和 PyYAML。首次配置和日常复验分别运行以下命令。

```sh
python -m pip install PyYAML==6.0.2
npm run regression
```

[独立执行器](../tests/regression/run.py)复制 Git 已跟踪及未忽略的新文件到临时目录。构建和单测只依赖 Node 内置模块。不读取个人 DSH 配置，不要求模型、麦克风或其他插件仓。按[覆盖表](coverage.md)核对 L0–L2。合并请求与 main、alpha 分支推送通过[本仓 CI](../.github/workflows/test.yml)执行相同命令。

- 平时用 `npm test` 快速定位失败。主动修改源码后运行 `npm run build` 更新产物，复查差异再执行完整回归。
- 命令退出 0 且 `.regression/report.json` 显示 PASS 才通过。检查每步退出码、构建差异、用例状态、基线差异及包摘要。执行器另跑 8 项基线自检，不计入产品用例。
- [基线](../tests/regression/baseline.json)按文件路径与用例名称比对，记录测试源码的 SHA-256，统一换行后计算。失败、重复、跳过、TODO、增删改名及断言文件改动都会阻断普通回归。摘要无法判断断言是否变弱，仍须审阅差异。
- 有意新增或修改测试时先确认行为符合需求，再运行 `npm run baseline:update`。删除或改名须同时审查旧场景去向，再用 `npm run baseline:update -- --allow-removal`。检查基线差异后重跑普通回归。CI 禁止更新基线。

## 自选验收

L3 可按[国际化场景](I18N.md)用隔离的 DSH 验证宽窄窗口、焦点、输入法、真实引用与附件、切会话和听写联用。检查取消后不排队，恢复原稿仅回到澄清前的定稿。L4 可另用真实模型复验提问是否必要、是否只加入用户确认的信息。报告记录版本、环境、预期、实际和未执行范围，不附用户草稿或凭据。
