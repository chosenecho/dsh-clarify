<p align="center"><img src="icon.svg" width="88" alt="Two speech bubbles with a question mark and a check mark"></p>

# Clarify request

[中文](README.md) · [Download](https://github.com/chosenecho/dsh-clarify/releases/latest) · [Changelog](CHANGELOG.md)

Write a rough draft in DeepSeek Harness and select **Clarify** beside the composer. Your model asks a few questions about details that could change the outcome. Review the updated draft, edit it or revert it. **You decide when to send it.**

## Try it

Start with “Design the home screen for an expense tracker.” Choose quick entry and transaction search, add a note about local storage, then ask for an interactive prototype. Select **Finish**. Your draft might read like this.

> Design an interactive web prototype for an expense tracker’s home screen. Let me quickly record an expense and search transactions. Store the data locally.

If the model already has enough information, the plugin shows **No changes needed** and leaves the draft untouched.

## Install

1. Enable **Custom plugin indexes** under **Experimental plugins** in Harness.
2. Open **Plugins → Discover → Add index source** and paste the URL below.
3. Search for **Clarify request** and install `dsh-clarify`. If you already use the Try Together index, go straight to search.

```text
https://chosenecho.github.io/dsh-plugin-index/index.json
```

[GitHub Releases](https://github.com/chosenecho/dsh-clarify/releases/latest) also provides a `.tgz` package and `SHA256SUMS.txt`. Supports DeepSeek Harness `0.3.0-rc.1` through `0.3.0-rc.5`. Disable any local `@local/dsh-clarify` copy first to avoid duplicate buttons and routes.

## Answer at your own pace

- Each round has up to four questions with two to four options each. Nothing is preselected. Skip any question and answer at least one to finish.
- A custom answer replaces a single choice. For **Select any** questions, combine multiple options with your own text.
- Use **Back** to revise an answer. Close the popover or press `Esc` to cancel. Editing your draft also stops clarification. Switching conversations or reloading clears pending answers.
- If generation fails, retry with your answers intact. After a successful rewrite, use **Revert** before editing to restore the original draft.

## Languages and data

Choose a language in **Settings → General → Language**. The plugin follows Harness in Chinese, English, Japanese, Spanish, French, German, Russian and Brazilian Portuguese. Changing the interface language preserves your progress. The model is asked to follow the language of your draft.

**Clarify** sends the draft and excerpts from up to six recent user and assistant messages to the model selected in Harness. **Finish** also sends the questions you answered and your answers. The plugin does not read workspace files, search the web or invoke tools. If you use a remote model, check what you share with its provider.

Drafts can contain up to 8,000 characters, with 500 characters per custom answer. Slash commands are excluded.

## Development

Edit `src/client.js` and `src/i18n/`. The build generates `client.js`. Plugin titles and descriptions live in `locale/`. The release package includes the built client and needs no additional runtime dependencies.

```sh
npm run build
npm run check:i18n
npm test
```

[Report an issue](https://github.com/chosenecho/dsh-clarify/issues) · [MIT License](LICENSE)
