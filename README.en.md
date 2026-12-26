# Clarify request for DeepSeek Harness

[中文](README.md)

Write a draft and select **Clarify** beside the composer. If the request already has enough detail, the draft stays as written. Otherwise the plugin shows one question at a time. Pick an option or write a custom answer. On questions marked **Select any**, you can combine several choices with your own text.

You can skip questions. Answer at least one to enable **Finish**. Review the result in the composer before sending it. Use **Revert** to restore the original draft. Closing the popover or editing the draft while clarification is in progress cancels that attempt.

## Languages

Choose a language in the Harness general settings. The plugin follows the host in Chinese, English, Japanese, Spanish, French, German, Russian and Brazilian Portuguese. The model is asked to follow the language of your draft. Changing the interface language leaves the questions, selected options and text you entered intact.

## Setup

Add the [plugin index](https://chosenecho.github.io/dsh-plugin-index/index.json) in Harness and install **Clarify request**, or download the package from [GitHub Releases](https://github.com/ChosenEcho/dsh-clarify/releases). Disable any existing local copy before enabling this package to avoid duplicate buttons and routes. The package includes a built client. No additional runtime dependencies or API key are needed. Clarification uses the model selected in Harness and may include recent conversation text in the request.

## Development

Edit `src/client.js` and `src/i18n/*.json`. Plugin names and descriptions live in `locale/*.json`. Run these commands in the source checkout.

```sh
npm run build
npm run check:i18n
npm test
```

The build embeds all dictionaries in `client.js`. The validation command checks the packaged client against its sources without rewriting it.
