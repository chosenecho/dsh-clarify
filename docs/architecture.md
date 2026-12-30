# 架构与请求生命周期

## DSH 接入

- `package.json` 的 `engines.dsh` 精确声明 `0.4.1-alpha.1`，供本轮 Alpha 候选核对；正式版本另行确定。独立回归执行器从 `npm pack --json` 的单条数组或 npm 12 的包名映射取制品，核对压缩包 SHA-512、内部文件及已安装入口。通过 `cordis.patch.yml` 加载 `dsh-clarify-together` 及偏好行。`index.js` 要求 `llm` 和 `webServer`，在插件激活时调用 `AuxiliaryModel.bindSlot` 注册任务。缺少辅助服务或有效偏好行时仍可分析，停止整理并保留答案。
- Web 客户端在 `conversation.input.right` 注册 `dsh-clarify-together-button`，从宿主取得会话、草稿和操作接口。源码为 `src/client.js`，构建将 `src/i18n/` 内联到根目录 `client.js`。`locale/` 单独提供插件名称和描述。
- **会话模式独立。** 宿主负责选择会话模式。澄清沿用 `conversation.input.right` 输入框入口，通过辅助模型服务处理草稿。插件不读取或改写预设，也不依赖会话工具列表。默认 `ptc` 与显式 `standard` 使用同一流程。

## 两次操作共用一个接口

`POST /dsh-clarify-together/api/clarify` 由宿主负责鉴权。请求体为 JSON 对象，上限 128 KiB。路径、方法和请求体错误返回 HTTP 4xx。业务失败通常返回 HTTP 200 和 `ok: false`，应检查错误码。

| 请求字段 | 处理与响应 |
| --- | --- |
| `sessionId, draft` | 解析模型的 `ENOUGH` 或 `Q:`、`QM:` 题组，返回 `enough` 或 `questions`。解析失败只追加一次修复调用，再失败返回错误。 |
| `sessionId, draft, answers` | 数组各项包含题干、是否多选、选中文字和补充。客户端只提交已答题目，服务端也从模型输入中省略空答案。整理调用一次，拒绝空结果或增长超限的结果，成功返回 `clear`、`text` 和 `changed`。 |

两类请求都先重新读取当前会话主模型，依次取会话选择、会话头、默认配置。可见对话按最近优先截取，最多 6 条，每条按 600 字符截取，累计行长预算 3200，按时间顺序拼接。主模型每次调用设 60 秒超时，分析修复另计。整理从选模到准备、生成共用一次 60 秒期限。

### 草稿整理接入

在 DSH `0.4.1-alpha.1` 上核对 `@deepseek-ai/dsh-auxiliary-model` 的 `AuxiliaryModel.bindSlot`：默认 `bundle` 归属提供插件的 Loader 行。仅声明 `together-clarify-rewrite`（草稿整理），任务名用八语言对象（`en` 必有，`pt` 为巴西葡萄牙语）。在 `cordis.patch.yml` 配套注册 `@deepseek-ai/dsh-auxiliary-model/slot`，行 ID 为 `auxiliary-model-together-clarify-rewrite`。任务默认值写作 `primary`、`lowest`，限定的原生提示放在任务名与说明里；不使用专用于对话历史的宿主提示，因为它写有会发给其他提供方的文案，不等于本任务的范围。仅使用宿主设置，不写配置或保存选择，不为任务加第二输入框。任务随插件注册，不新建或切换 Agent 预设。

1. **先区分请求。** 分析与唯一一次格式修复沿用原主模型。只有 `answers` 通过校验的整理分支解析任务，不把主模型的推理等级直接复制给其他模型。
2. **发送前确认真实设置。** 在选模前后和派发前核对 `ctx.get('auxiliaryModel')` 与 `settings.describe({redactSecrets:true})` 返回的唯一活动任务行。有效行的 `value` 为空对象时沿用声明默认值。缺行、停用、服务不可读、设置无效或等待期间发生变化都停止。跟随共享模型时一并检查全局选择。由宿主判断自动候选是否全部未列出，只有此时才允许自动选择主模型。目录报错不改投。
3. **每次整理只选一次。** `slot.resolve(primary, signal)` 只接收主模型的提供方、模型标识与取消信号。按原样比对提供方和模型标识，核对推理等级。单项或共享设置明确指定模型时，还需通过 `llm.isModelInCatalog` 确认该组合仍在目录内。选模、查目录、准备和生成共用同一次超时。把返回的 `route` 与本次输出限制、温度合并，连同 `signal` 和 `configure` 传给 `ctx.llm.prepareCall`。配置失败或显式等级不受支持则提示失败。只通过返回的调用对象发起一次文本流，且仅在收到正常停止信号后接受正文。
4. **没有额外选模或静默重试。** 选模、准备或推理失败以及输出不合格保留原稿与已答内容，只有用户下一次主动重试才会重选。不能把调用路由重新交给会话主模型，不能轮换候选。取消无法保证服务商已经停止处理。

**升级约束：** 安装与升级都由同一 bundle 安装路径处理，没有旧安装或历史版本标记；任务默认值也不由插件改写。故把 `primary` 作为任务声明默认；保留已有值，不复用更早的升级或选模结果，不因为全局辅助模型已配置就视为用户已切换。见[产品要求](PRD.md#草稿整理的模型选择)。

## 取消和回填

客户端以 `sessionId` 区分内存状态、视图、请求序号和 AbortController。分析或生成中禁止重复启动。取消、草稿变化或会话组件卸载时，中止进行中的请求并使旧序号失效。服务端在响应提前关闭时向模型流传递中止信号，无法保证服务商立即停止计算。

## 编辑范围与写回

以 DSH `0.4.1-alpha.1` 为核对基准。右侧槽位提供 `useInput` 与 `inputActions`。草稿投影 `draft` 展开原生引用，`occurrences` 不含引文。浏览器只读同一 `[data-composer-card]` 内的 `[data-composer-input]`。按编辑器探测坐标把文件芯片和引文各计为一个 UTF-16 单元，忽略预览子树。纯文本按段落与换行还原。无法识别编辑器或不匹配时停止。活动区展开时普通控件祖先带有 `hidden`。宽窗下活动区可保持收起，因此同时检查同卡 `[data-slot="conversation.input.activity"] [aria-busy="true"]`。MutationObserver 监视属性和活动节点挂载，在接管时立即取消，结束后只恢复可用性。每次操作同步复核，避免观察器尚未执行时误写。

- 仅发送可编辑文字。引用前后只有一处非空请求时，保留分隔空白，使用 `insertText(text, { start, end, draftRev })` 原位替换。引用分隔多段请求时只提供复制，避免非原子多次写入。`setDraft` 会移除原生结构，禁止用来兜底。
- 开始、提交、应用和恢复时检查会话动作、可编辑阶段、范围、附件顺序、引用身份和版本。用 `captureInsertion()` 复核实时版本。宿主拒写或抛错时保留原稿，仍有效的建议可复制。剪贴板不可用时显示可手动复制的文本。
- 仅在写入返回 true 且下一版内容与预期匹配时显示恢复入口。恢复只替换本轮写入范围。修改、发送、重新开始、活动区接管或卸载均清除旧授权，切回和刷新不会恢复。
