# 一起说清 · Clarify Together 协作约定

先读 [文档导航](docs/README.md) 和相关现行文档。旧计划仅供追溯。源码包名为 `dsh-clarify-together`，历史发行包为 `dsh-clarify`。保留独立构建与测试，不依赖其他插件或相邻仓库。

- 服务端改 `index.js`，前端改 `src/client.js`。遵循 [国际化维护](docs/I18N.md) 同步八语言资源，使用 `npm run build` 生成根目录 `client.js`，勿手改产物。
- 保留用户主动触发、可取消、按会话隔离和写回与恢复前核对版本、范围、附件和可编辑状态的约束。整理只改草稿，发送由用户决定。
- 行为变更同步维护需求、相关设计、测试预期和变更说明。修复缺陷保留能复现旧错的最小用例。
- 按 [测试说明](docs/testing.md) 运行 `npm run regression`，区分已覆盖、待补和未执行项。真实 DSH 与模型按需自选。
