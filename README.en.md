<p align="center"><img src="icon.svg" alt="Two speech bubbles with text lines and a check mark" width="88"></p>

<a id="clarify-together"></a>

# 一起说清 · Clarify Together

Answer a few questions in DeepSeek Harness and let AI add the details you confirm to your draft for you to review and send.

[Try Together](https://github.com/ChosenEcho/try-together) · [Data and privacy (中文)](https://github.com/ChosenEcho/try-together/blob/main/document/privacy.md) · [FAQ](#faq) · [Report an issue](https://github.com/ChosenEcho/try-together/issues/new/choose) · [简体中文](README.md)

<a id="try-it"></a>

## Try it once

1. Type “Design the home screen for an expense tracker.” Before sending, select **Clarify** beside the composer.
2. If asked about features, choose quick entry and transaction search. Under **Additional details**, enter “Store data locally only.” If asked what to deliver, choose an interactive web prototype.
3. Select **Update draft** on the last question. Review the new text in the composer before sending it.

> Design an interactive web prototype for an expense tracker’s home screen. Let me quickly record an expense and search transactions. Store data locally only.

Questions and wording vary with your draft, recent conversation and model.

[Book club demo in Chinese](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起说清) · [Download the 21-second demo](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/clarify.mp4)　Sample content with scripted replies.

[![Choosing activities and adding instructions](https://raw.githubusercontent.com/ChosenEcho/try-together/main/document/showcase/clarify-note.png)](https://github.com/ChosenEcho/try-together/blob/main/document/showcase/README.md#一起说清)

<a id="installation-and-upgrades"></a>

## Install and upgrade

[Ask AI to install this plugin (中文)](https://github.com/ChosenEcho/try-together/blob/main/document/install-ai.md)

Clarify Together `2.2.3` supports only the DSH `0.4.0-rc.2` web conversation interface.

Use Clarify on the right side of the composer in Agent Mode (`ptc`) or in traditional mode (`standard`). Review the revised draft and send it when you are ready.

After upgrading, draft rewrites default to the conversation model. To use the shared auxiliary model or a specific model, go to **Plugins → Clarify Together → Settings**. Questions still use the conversation model.

**Migrating from Clarify request?** Disable and uninstall `dsh-clarify` and any local copies such as `@local/dsh-clarify` first. The package name changed to `dsh-clarify-together` in 2.0.0. The old package will not upgrade automatically. Running both can cause duplicate buttons.

<a id="answer-at-your-own-pace"></a>

## How to use it

- **Before you start**, finish dictating. Editable request text is limited to 8,000 characters. Clicking Clarify also shares editable text starting with `/`, including paths and commands, with the model. The plugin never runs commands or sends messages automatically.
- **Answer up to four questions** with two to four options each. Nothing is preselected. On single-choice questions, typing in **Other** replaces your selection. On **Select all that apply** questions, combine several options with your own text. Custom text is limited to 500 characters per question.
- **Skip or revise** with **Next** or **Previous**. Answer at least one question to update the draft. If generation fails, retry with your answers intact.
- **Cancel** with × or `Esc`. Editing the draft stops the round so a pending result cannot overwrite your changes.

<a id="references-attachments-and-dictation"></a>

Updates and restores replace only the request text, preserving native quotes, references and attachment order. Select **Restore draft** before editing to undo a rewrite once. Editing, sending, switching conversations, reloading, starting dictation or starting another round clears that option.

The interface follows **Settings → General → Language** and supports Chinese, English, Japanese, Spanish, French, German, Russian and Brazilian Portuguese. Switching languages preserves progress and leaves existing questions and answers in their original language. The plugin asks the model to use the language of your draft.

<a id="languages-and-data"></a>

## Data and privacy

Clarify and question format repair use the conversation model. Draft rewrite defaults to that model on both new installs and upgrades and respects existing overrides. Under **Plugins → Clarify Together → Settings**, choose a specific model or use the shared model from **Settings → Models → Auxiliary model**. Check the data below before switching. Providers and charges may differ. If the plugin cannot verify your settings, it keeps the draft and answers so you can check the settings and retry.

| When the model runs | What the model selected in Harness receives |
| --- | --- |
| Select **Clarify** | Editable request text from the draft, plus excerpts from up to six recent visible messages in this conversation. User and assistant messages count together. The draft is separate. If the question format cannot be parsed, one more request includes the previous output and parsing errors. |
| Select **Update draft** or retry generation | The original request, freshly retrieved conversation excerpts and the questions you answered, including your selections and custom text. Skipped questions are omitted. |

Native quotes, reference chips and attachment contents in the draft are excluded. Text you paste or that appears in recent messages may still reach the model. The plugin does not read workspace files, search the web or invoke tools.

The client keeps answers and the original text for restoration in memory per conversation. Switching conversations or reloading clears them. Harness manages the updated draft. Before using a remote model, check that you can share both the draft and recent conversation with the provider. Canceling cannot retract a request already sent or guarantee that the provider stops processing it immediately.

<a id="uninstalling-and-rolling-back"></a>

## Uninstall and roll back

If you need the original text, select **Restore draft** first. Save any text you want to keep. Disable and uninstall `dsh-clarify-together` in the plugin manager, then restart Harness. Uninstalling does not undo draft changes or erase data already received by a model provider.

To roll back, uninstall the current package first. Choose a [previous release](https://github.com/ChosenEcho/dsh-clarify/releases) compatible with your Harness version, verify the package, install it and restart Harness. Versions 1.x use `dsh-clarify`.

## FAQ

**Why didn’t I get any questions?** **Already clear** means the model found enough information and left your draft untouched. If the button is unavailable, make sure the composer contains editable request text and dictation has finished.

**Why do I only see Copy suggestion?** If references split your request into multiple ranges or Harness rejects the write, the plugin leaves the draft intact. Copy the suggestion and paste it where you want it. If clipboard access fails, you can copy the text manually.

**Why is Restore draft missing?** A rewrite must change the text and pass a draft revision check. There is nothing to restore if the text stayed the same or you only copied a suggestion. Reordering attachments also invalidates the restore option.

When you [report an issue](https://github.com/ChosenEcho/try-together/issues/new/choose), include Clarify Together, the Harness and plugin versions, steps to reproduce and the message you saw. Use a sanitized example in place of private conversations.

<a id="development"></a>

## Development and maintenance

[Developer docs (Chinese)](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/README.md) · [Localization guide](docs/I18N.md) · [Changelog](CHANGELOG.md) · [MITNC-1.1 (No Capture)](LICENSE)

The server entry point is `index.js`. Edit `src/client.js` and `src/i18n/`, then build to generate the root `client.js`. Plugin titles and descriptions live in `locale/`. The release package includes the built client and needs no additional runtime dependencies.

```sh
npm run build
npm run check:i18n
npm test
```

Run `npm run regression` at the root of a Git checkout for the L0–L2 suite. It requires Python 3.12 and PyYAML. See the [testing guide](https://github.com/ChosenEcho/dsh-clarify/blob/main/docs/testing.md).
