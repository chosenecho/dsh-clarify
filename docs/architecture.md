# 架构与请求生命周期

## DSH 接入

- `package.json` 的 `engines.dsh` 精确指定 `0.4.0-alpha.2`，通过 `cordis.patch.yml` 加载 `dsh-clarify-together`。`index.js` 注入 `webServer` 和 `llm`，按需读取会话。
- Web 客户端在 `conversation.input.right` 注册 `dsh-clarify-together-button`，从宿主取得会话、草稿和操作接口。源码为 `src/client.js`，构建将 `src/i18n/` 内联到根目录 `client.js`。`locale/` 单独提供插件名称和描述。

## 两次操作共用一个接口

`POST /dsh-clarify-together/api/clarify` 由宿主负责鉴权。请求体为 JSON 对象，上限 128 KiB。路径、方法和请求体错误返回 HTTP 4xx。业务失败通常返回 HTTP 200 和 `ok: false`，应检查错误码。

| 请求字段 | 处理与响应 |
| --- | --- |
| `sessionId, draft` | 解析模型的 `ENOUGH` 或 `Q:`、`QM:` 题组，返回 `enough` 或 `questions`。解析失败只追加一次修复调用，再失败返回错误。 |
| `sessionId, draft, answers` | 数组各项包含题干、是否多选、选中文字和补充。客户端只提交已答题目，服务端也从模型输入中省略空答案。整理调用一次，拒绝空结果或增长超限的结果，成功返回 `clear`、`text` 和 `changed`。 |

每次请求重新选择模型并取上下文。通过 `sessionProjections.getProjections(session, ['modelSelection'])` 读取公开视图，依次取 `next`、`lastUsed`。投影出错时忽略可能过期的值。没有有效选择时依次取会话头、默认配置。可见对话按最近优先截取，最多 6 条，每条按 600 字符截取，累计行长预算 3200，按时间顺序拼接。每次模型流调用设 60 秒超时，分析修复另计。

## 取消和回填

客户端以 `sessionId` 区分内存状态、视图、请求序号和 AbortController。分析或生成中禁止重复启动。取消、草稿变化或会话组件卸载时，中止进行中的请求并使旧序号失效。服务端在响应提前关闭时向模型流传递中止信号，无法保证服务商立即停止计算。

## 编辑范围与写回

以 DSH 0.4.0-alpha.2 为核对基准。右侧槽位提供 `useInput` 与 `inputActions`。草稿投影 `draft` 展开原生引用，`occurrences` 不含引文。浏览器只读同一 `[data-composer-card]` 内的 `[data-composer-input]`。按编辑器探测坐标把文件芯片和引文各计为一个 UTF-16 单元，忽略预览子树。纯文本按段落与换行还原。无法识别编辑器或不匹配时停止。活动区展开时普通控件祖先带有 `hidden`。宽窗下活动区可保持收起，因此同时检查同卡 `[data-slot="conversation.input.activity"] [aria-busy="true"]`。MutationObserver 监视属性和活动节点挂载，在接管时立即取消，结束后只恢复可用性。每次操作同步复核，避免观察器尚未执行时误写。

- 仅发送可编辑文字。引用前后只有一处非空请求时，保留分隔空白，使用 `insertText(text, { start, end, draftRev })` 原位替换。引用分隔多段请求时只提供复制，避免非原子多次写入。`setDraft` 会移除原生结构，禁止用来兜底。
- 开始、提交、应用和恢复时检查会话动作、可编辑阶段、范围、附件顺序、引用身份和版本。用 `captureInsertion()` 复核实时版本，无法确认时停止操作。宿主拒写或抛错时保留原稿，仍有效的建议可复制。剪贴板不可用时显示可手动复制的文本。
- 仅在写入返回 true 且下一版内容与预期匹配时显示恢复入口。恢复只替换本轮写入范围。修改、发送、重新开始、活动区接管或卸载均清除旧授权，切回和刷新不会恢复。

## DSH 0.4 架构草案

> 以 DSH 0.4.0-alpha.2 为评估基线。以下内容不改变一期范围和现行验收条件。[需求与待办](PRD.md#dsh-04-需求草案)

**状态来源。** 问题生成和草稿改写走现有澄清请求。由请求结果、当前题组和草稿写回结果决定显示内容。主对话的 `agent/paused`、`agent/resumed` 和 `agent/request-finish` 不能证明一次澄清已完成。避免把其他任务的等待显示到本次浮窗。

**任务收尾待办。** 先核对前端取消、Host 请求中止和迟到回复处理。若插件卸载仍有模型调用滞留，评估把 Host 任务纳入 Fiber。保留会话、请求身份、草稿修订号、编辑范围和附件核验。验证连续发起两次澄清并倒序返回，只有仍有效的一次可供写回。

**界面验证。** 用含文件引用和附件的草稿走一轮更新与恢复。核对用户看见的来源、顺序和可操作性。图标不能作为引用身份或写回依据。沿用现有模型选择和数据范围，不注册辅助任务、历史检索或 PTC 执行入口。
