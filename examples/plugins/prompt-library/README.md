# Prompt Library

Save a title and template, then search by title or template text. Choose a prompt and fill its fields. Use **Copy text** to take the result to any chat. If clipboard access is blocked, the plugin selects the result for manual copying.

Field names are case-sensitive, start with a letter or underscore, and can also contain digits and hyphens. For example, `Explain {{topic}} to {{audience}}.` has two fields. Blank fields keep their markers. Only the saved templates persist, in Noai’s per-plugin storage.

## Manual installation

From this directory, copy the runtime files to a new plugin folder:

```sh
mkdir -p ~/.noai/plugins
mkdir ~/.noai/plugins/prompt-library && cp plugin.json page.html library.js library.css ~/.noai/plugins/prompt-library/
```

In Noai, open **Settings › Plugins**, enable **Prompt Library**, then open its sidebar page. The plugin requests no permissions.

## Local check

Run `node fixture.cjs` from this directory. The fixture exercises the page handlers with an in-memory SDK storage substitute and checks both clipboard copying and manual selection. It requires only Node.js and leaves the live app untouched.
