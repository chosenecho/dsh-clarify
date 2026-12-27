<p align="center"><img src="icon.svg" width="88" alt="一起说清图标"></p>

# 一起说清 · Clarify Together

在 DeepSeek Harness 里回答几个问题，让 AI 把你确认的细节写回草稿，检查后由你发送。

[一起试试](https://github.com/ChosenEcho/try-together) · [安装指南](https://github.com/ChosenEcho/try-together/blob/main/document/install.md) · [数据与隐私](https://github.com/ChosenEcho/try-together/blob/main/document/privacy.md) · [常见问题](#常见问题) · [反馈问题](https://github.com/ChosenEcho/try-together/issues/new/choose) · [English](README.en.md)

<a id="试一次"></a>

## 先试一次

1. 在输入框写下「帮我设计一个记账应用的首页」，先别发送，点旁边的 **澄清**。
2. 如果被问到首页功能，勾选「快速记一笔」和「搜索账单」，在 **补充说明** 里写「数据只保存在本地」。问到交付形式时，选「可交互的网页原型」。
3. 到最后一题点 **更新草稿**。检查输入框里的新文字，满意后再发送。

> 请为记账应用设计一个可交互的首页网页原型，支持快速记账和搜索账单，数据只保存在本地。

题目和结果会随草稿、近期对话和模型变化。

[周末读书会实机示例](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起说清) · [下载 21 秒演示](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/clarify.mp4)　示例使用脚本模型。

[![一起说清 · 勾选活动并补充语气](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/clarify-note.png)](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起说清)

## 安装与升级

正式版参考 · [复制安装源地址](https://chosenecho.github.io/try-together-index/) · [让 AI 用命令行安装](https://github.com/ChosenEcho/try-together/blob/main/document/install-ai.md)

适用于 DeepSeek Harness Web 对话界面。本分支支持 `0.4.0-alpha.2` 和 `0.4.0-rc.1`。从源码安装时，在本仓根目录依次运行 `npm ci`、`npm run build` 和 `npm pack`，再通过宿主安装生成的 `.tgz`。使用以下索引或发行包前，请核对包内 `engines.dsh` 与宿主版本是否一致。

**从「澄清需求」迁移**时，请先停用并卸载旧包 `dsh-clarify` 和本地副本（如 `@local/dsh-clarify`）。从 2.0.0 起包名改为 `dsh-clarify-together`，旧包不会自动升级。请勿并装，以免出现重复按钮。

1. 在「插件 → 实验性插件」中打开「自定义插件索引」。
2. 打开 **插件 → 发现 → 添加索引源**，粘贴下方系列索引地址。已有该索引可直接搜索。
3. 搜索 **一起说清**，核对包名 `dsh-clarify-together` 后安装。已装同名包时，在「发现」里刷新，若显示「更新」即可升级。安装或升级后重启 Harness。

```text
https://chosenecho.github.io/try-together-index/index.json
```

手动安装可从 [GitHub Releases](https://github.com/ChosenEcho/dsh-clarify/releases/latest) 下载对应版本的 `.tgz`，用同版 `SHA256SUMS.txt` 校验。

<a id="如何回答"></a>

## 使用方法

- **开始前**先结束听写。可编辑的请求文字限 8,000 个字符，以 `/` 开头的命令不参与澄清。
- **作答时**每轮最多 4 题，每题有 2 到 4 个选项，默认不选。单选题填写「其他」会替代原选项。「可多选」题可同时勾选多项并补充文字。每题自填限 500 个字符。
- **跳过或修改**时，直接点「下一题」或「上一题」。至少回答一题才能更新草稿。生成失败时可保留答案重试。
- **取消**可点 × 或按 `Esc`。中途编辑草稿会停止本轮，旧结果不会覆盖新输入。

<a id="引用附件与听写"></a>

更新和恢复只替换请求文字，保留原生引用、来源和附件顺序。要撤销本次改写，请在继续编辑前点 **恢复原稿**。每次成功改写只能恢复一次。手动编辑、发送、切换会话、刷新、开始听写或再次澄清都会使恢复失效。

界面跟随 **设置 → 常规 → 语言**，支持中文、英语、日语、西班牙语、法语、德语、俄语和巴西葡萄牙语。切换界面语言会保留进度和原有题目、答案。插件会请模型按草稿语言提问。

<a id="语言与数据"></a>

## 数据与隐私

| 何时调用模型 | 发给 Harness 所选模型的内容 |
| --- | --- |
| 点「澄清」 | 草稿中的可编辑请求文字，另加当前会话最近最多 6 条可见消息的文本摘录（用户和助手合计，草稿另算）。若题目格式无法解析，会带上原输出和错误信息再请求一次。 |
| 点「更新草稿」或重试生成 | 原请求文字、重新提取的近期对话，以及已答题目的题干、所选答案和自填内容。跳过的题目不提交。 |

草稿中的原生引用和附件内容不随请求发送。手动粘贴或已出现在近期对话正文里的文字仍可能发给模型。插件不读取工作区文件，不搜索，也不调用工具。

作答进度和用于恢复的原稿仅保存在当前会话的客户端内存中，切换会话或刷新即清除。写回后的草稿由 Harness 管理。使用远程模型前，请确认草稿和近期对话适合交给服务商。取消操作无法撤回已发出的请求，也不能保证服务商立即停止处理。

## 卸载与回退

如需恢复原稿，先点「恢复原稿」，再保存要保留的文字。在插件管理中停用并卸载 `dsh-clarify-together`，重启 Harness。卸载不会撤销已写回的改动或删除模型服务商收到的数据。

要回退版本，先卸载当前包，再从 [历史版本](https://github.com/ChosenEcho/dsh-clarify/releases) 选取兼容当前 Harness 的安装包，校验、安装并重启。回到 1.x 时，包名为 `dsh-clarify`。

## 常见问题

**为什么没有出题？** 如果提示「已经说清楚了」，说明模型认为现有信息足够，原文保持不变。若按钮不可用，请确认输入框里有可编辑的请求文字，且听写已结束。

**为什么只显示「复制建议」？** 引用把请求分成多段，或 Harness 拒绝写入时，插件会保留原稿。复制建议后自行粘贴到合适的位置。剪贴板不可用时可手动复制。

**为什么看不到「恢复原稿」？** 只有实际改写并通过草稿版本核对后才可恢复。结果与原文相同、只复制了建议或附件顺序已变化时，都无法用这个按钮回退。

[反馈问题](https://github.com/ChosenEcho/try-together/issues/new/choose)时请注明「一起说清」、Harness 和插件版本、操作步骤及实际提示。请用脱敏示例代替私人对话。

<a id="开发"></a>

## 开发与维护

[开发文档](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/README.md) · [国际化维护指南](docs/I18N.md) · [更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE)

服务端入口为 `index.js`。修改 `src/client.js` 和 `src/i18n/` 后构建生成根目录的 `client.js`。插件名称和描述位于 `locale/`。安装包已包含构建产物，无需另装运行时依赖。

```sh
npm run build
npm run check:i18n
npm test
```

在 Git 工作树根目录用 `npm run regression` 运行 L0–L2 回归，需要 Python 3.12 和 PyYAML。详见[测试说明](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/testing.md)。
