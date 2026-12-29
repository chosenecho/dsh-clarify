# 一起说清 · Clarify Together 开发文档

## 使用

[使用说明](../README.md)和[英文版](../README.en.md)介绍安装、澄清草稿和数据范围。从 2.0.0 起包名改为 `dsh-clarify-together`，旧包 `dsh-clarify` 的用户请先看[安装与升级](../README.md#安装与升级)。

## 实现

先读[协作约定](../AGENTS.md)。按[产品需求](PRD.md)判断何时提问、改稿或停止，按[架构](architecture.md)核对 DSH 接入、请求和草稿保护，浮窗操作与反馈见[界面设计](ui-design.md)。

服务端请求由根目录的 [index.js](../index.js) 处理。客户端从 [src/client.js](../src/client.js) 接入输入框。`src/i18n/` 存放界面文案，`locale/` 存放插件名称和描述。`scripts/` 负责语言校验和构建，按[国际化维护](I18N.md)生成根目录的 `client.js`。

## 验证

按[测试说明](testing.md)运行日常工程回归，对照[覆盖表](coverage.md)区分自动化检查与产品体验；产品体验不默认运行，用户要求或改动可能影响体验时必须验证受影响部分。`tests/` 存放用例，`tests/regression/` 提供独立执行器和基线。运行后查看 `.regression/report.json`。

## 发版

在 [package.json](../package.json) 核对包版本、`engines.dsh` 和打包范围，按[更新记录](../CHANGELOG.md)核对各版变化。

开发文档以源码仓为准。`docs/` 下仅国际化指南和 `images/` 中的 PNG 示例图片随包分发。
