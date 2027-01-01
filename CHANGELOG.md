# Changelog

## [2.2.3](https://github.com/ChosenEcho/dsh-clarify/compare/v2.2.2...v2.2.3) - 2027-01-01

- 主模型按需决定是否提问及题数。主动澄清也会将以 `/` 开头的可编辑文字交给模型，不执行命令或自动发送消息。
- The main model decides whether and how many questions to ask. Clarify now includes editable text beginning with `/` without running commands or sending messages automatically.

## [2.2.2](https://github.com/ChosenEcho/dsh-clarify/compare/v2.2.1...v2.2.2) - 2027-01-01 · 一起说清 / Clarify Together

- 本版仅支持 DSH `0.4.0-rc.2`。开发期间曾针对 `0.4.1-alpha.1` 核对会话模式，保留模式隔离测试。
- This release supports only DSH `0.4.0-rc.2`. A brief takeover of the composer now cancels pending clarifications and invalidates earlier draft updates and restores.

- 修复输入框的活动区短暂接管后，旧问答、整理或恢复仍可能改写草稿的问题。活动结束后可以重新发起澄清。

## [2.2.1](https://github.com/ChosenEcho/dsh-clarify/compare/v2.2.0...v2.2.1) - 2026-12-29 · 一起说清 / Clarify Together

- 新增对 DSH `0.4.0-rc.2` 的支持，继续支持 `0.4.0-rc.1`。
- Added support for DSH `0.4.0-rc.2` while retaining support for `0.4.0-rc.1`.

## [2.2.0] - 2026-12-29 · 一起说清 / Clarify Together

### Added

- Choose the shared auxiliary model or a specific model for **Update draft** in the plugin settings. New installations and upgrades default to the conversation model. Questions and format repair still use the conversation model.
- If the plugin cannot verify which model should receive the rewrite request, it stops before sending the text and keeps your draft and answers for a manual retry.

### Changed

- The license for this release is [MITNC-1.1 (No Capture)](LICENSE).

## [2.1.1] - 2026-12-28 · 一起说清 / Clarify Together

- Holding Esc now closes only the topmost layer. Release and press Esc again to close the next layer.

## [2.1.0] - 2026-12-27 · 一起说清 / Clarify Together

- Requires DSH `0.4.0-rc.1` exactly. DSH 0.3 is no longer supported.

## [2.0.1] - 2026-12-27 · 一起说清 / Clarify Together

- The new icon shows two speech bubbles and a green check mark. It stays the same in light and dark themes.
- Updated the visual guidelines and the installation links in the README.

## [2.0.0] - 2026-12-26 · 一起说清 / Clarify Together

- Source package, bundle, API and locale namespace now use `dsh-clarify-together`. Disable and uninstall the previous `dsh-clarify` package before installing this release.
- Added revision-checked updates and one-time restore, protected native quotes and attachments, and a copy fallback. Expanded composer activities cancel clarification.
- Updated the compact question list, keyboard handling, focus and eight locales. Kept the existing DSH compatibility range.

## [1.2.2] - 2026-12-26

### Changed

- Supports DeepSeek Harness `0.3.0-rc.1` through `0.3.0-rc.5`, inclusive.

## [1.2.1] - 2026-12-26

### Changed

- Find Clarify by its new question-and-check icon in the Harness catalog.
- The eight localized descriptions and both guides now explain how to review the revised draft. The guides include an example, installation steps and details about what goes to your model.

## [1.2.0] - 2026-12-26

### Added

- The interface follows Harness in Chinese, English, Japanese, Spanish, French, German, Russian and Brazilian Portuguese.
- Switch languages during clarification while keeping your answers, progress and draft.

### Changed

- The compact 280 px popover grows with the question and your written answer. Longer content scrolls above the action buttons.
- The public package is named `dsh-clarify`. Disable any local copy before enabling it.

### Fixed

- The clarification popover no longer blocks the language menu in Harness settings.

[2.2.0]: https://github.com/chosenecho/dsh-clarify/compare/v2.1.1...v2.2.0
[1.2.1]: https://github.com/chosenecho/dsh-clarify/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/ChosenEcho/dsh-clarify/releases/tag/v1.2.0
