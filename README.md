<p align="center"><img src="icon.svg" alt="两个对话气泡，分别带有问号和对勾" width="88"></p>

# 一起说清 · Clarify Together

[English](README.en.md) · [最新版下载](https://github.com/chosenecho/dsh-clarify/releases/latest) · [更新记录](CHANGELOG.md)

在 DeepSeek Harness 里写下初步想法，点输入框旁的 **澄清**。AI 会用几道选择题问清可能影响结果的细节，再把你确认的内容写回草稿。**你可以检查、修改或撤回，最后由你发送。**

## 试一次

假设你写下「帮我设计一个记账应用的首页」。你可以选出首页需要的操作，在「补充说明」里补充存储要求，再指定想要的交付形式。

以下截图来自旧版，末题按钮现称「更新草稿」。

<p>
  <img src="docs/images/choices.png" alt="多选题中勾选快速记一笔和搜索账单，并补充本地存储" width="300">
  <img src="docs/images/finish.png" alt="最后一题选择可交互的网页原型，点击完成" width="300">
</p>

点 **更新草稿** 后，你可能会看到这样的草稿。

> 请为记账应用设计一个可交互的首页网页原型，支持快速记账和搜索账单，数据保存在本地。

问题和措辞会随草稿、近期对话和模型而变化。如果模型判断信息已经足够，插件只显示「已经说清楚了」，原文保持不变。

## 安装与升级

从 2.0.0 起，安装包更名为 `dsh-clarify-together`。旧版「澄清需求」(`dsh-clarify`) 不会自动升级。请先停用并卸载旧包和本地副本，再安装一起说清。请勿并装。

当前源码支持 DeepSeek Harness `0.3.0-rc.1` 至 `0.3.0-rc.5`。

1. 在 DeepSeek Harness 的实验性插件设置中启用自定义插件索引。
2. 打开 **插件 → 发现 → 添加索引源**，粘贴下面的地址。
3. 搜索 **一起说清**，确认包名为 `dsh-clarify-together` 后安装。已添加「一起试试」索引的用户可以直接搜索。

```text
https://chosenecho.github.io/dsh-plugin-index/index.json
```

也可以从 [GitHub Releases](https://github.com/chosenecho/dsh-clarify/releases/latest) 下载 `.tgz` 安装包和 `SHA256SUMS.txt` 校验文件。若已启用本地版 `@local/dsh-clarify`，请先停用它，避免按钮和服务路径重复。

## 如何回答

- **只回答你想确认的部分。** 每轮最多 4 题，每题 2 到 4 个选项，不预选。可以跳过问题，至少回答一题后即可完成。
- **随时补充自己的说法。** 单选题中，填写「其他」会替代原选项。标有「可多选」的题目支持同时勾选多项并补充文字。
- **回看或取消。** 点「上一题」修改答案。点 × 或按 `Esc` 取消。中途编辑草稿会停止本轮澄清，旧结果不会覆盖新输入。
- **提交前再检查。** 生成失败可保留答案重试。成功后，继续编辑前可点「恢复原稿」。切换会话或刷新页面会清除未提交的回答。

## 引用、附件与听写

只整理已定稿的请求文字。听写结束后再主动点「澄清」。更新和恢复保留原生引用、来源和附件顺序。引用隔开多段请求时，点「复制建议」自行取用，原稿不变。宿主拒绝写入时会明确提示。恢复限一次，手改、发送、切会话、开始听写或新一轮澄清后失效。

## 语言与数据

界面跟随 **设置 → 常规 → 语言**，支持中文、英语、日语、西班牙语、法语、德语、俄语和巴西葡萄牙语。切换语言会保留作答进度。模型按草稿语言提问，原始选项和你输入的答案不会随界面语言翻译。

点击「澄清」时，插件会将请求文字（不含原生引用和附件）和最近最多 6 条用户及助手消息的文本摘录交给 Harness 选择的模型。点击「更新草稿」时，模型还会收到你回答的问题和答案。插件不读取工作区文件，不搜索，也不调用工具。使用远程模型时，请先确认这些内容适合发给模型服务商。

草稿限 8000 个字符，每题自填限 500 个字符。以 `/` 开头的命令不参与澄清。

## 开发

修改 `src/client.js` 和 `src/i18n/`，通过构建生成根目录的 `client.js`。插件名称和描述位于 `locale/`。已发布的安装包包含构建产物，无需另装运行时依赖。

```sh
npm run build
npm run check:i18n
npm test
```

默认回归在 Git 工作树根目录运行 `npm run regression`。需要 Python 3.12 和 PyYAML，详见[测试说明](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/testing.md)。

[开发文档](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/README.md) · [国际化维护指南](docs/I18N.md) · [反馈问题](https://github.com/chosenecho/dsh-clarify/issues) · [MIT 许可证](LICENSE)
