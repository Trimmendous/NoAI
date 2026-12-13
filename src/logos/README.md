# Agent logos

Drop a small logo here and Noai uses it instead of the coloured letter tile for
that agent, everywhere: sidebar lists, Sessions, Accounts, Models and Activity.

- Name the file after the agent's ID: `claude.svg`, `codex.svg`, `gemini.svg`,
  `copilot.svg`, `cursor.svg`, `openrouter.svg`, `antigravity.svg`, `ollama.svg`,
  `qwen.svg`, `kimi.svg`, `bedrock.svg`, `grok.svg`, `pi.svg`, `omp.svg`, `codebuddy.svg`, `vibe.svg`.
  Any new agent works the same way.
- SVG is best. PNG works too (`claude.png`); make it square, at least 64×64.
- Logos sit on a tile tinted with the agent's colour that follows your theme, so use a
  transparent background (no white box baked in).
- A one-colour black SVG is detected automatically and shown in white on dark themes.
  Coloured logos are shown as drawn.
- No logo file? The agent keeps its coloured letter tile.

These are other companies' trademarks, so use the official assets from each
company's brand or press page and follow their guidelines.

## Where these came from

- `claude`, `gemini`, `copilot`, `cursor`, `openrouter`, `ollama`: [Simple Icons](https://simpleicons.org) 16.38.0,
  filled with each brand's listed colour (OpenRouter uses its dark mark for contrast).
- `antigravity`: [LobeHub Icons](https://github.com/lobehub/lobe-icons) 1.106.0 (`antigravity-color`), with
  its inline size and style removed so it loads under Noai's CSP like the others.
- `codex`: [LobeHub Icons](https://github.com/lobehub/lobe-icons) 1.104.0 (`codex-color`), with its
  white backing square removed so it sits on the themed tile like the others.

- `qwen` (`qwen-color`), `kimi` (`kimi`, the one-colour mark, so it turns white on dark themes) and `bedrock`
  (`bedrock-color`): [LobeHub Icons](https://github.com/lobehub/lobe-icons) 1.107.0 (`@lobehub/icons-static-svg`),
  with the inline size and style removed, like `antigravity`.

- `grok` (`grok`, the one-colour mark), `vibe` (`mistral-color`) and `codebuddy` (`codebuddy-color`):
  [LobeHub Icons](https://github.com/lobehub/lobe-icons) 1.107.0, with the inline size and style removed.
- `pi`: the official Pi logo from [pi.dev](https://pi.dev/logo-auto.svg), as published (XML prolog removed).
- `omp`: Oh My Pi's own icon ([can1357/oh-my-pi](https://github.com/can1357/oh-my-pi/blob/main/assets/icon.svg)),
  on a square canvas, with its near-white bars drawn mid grey so they show on light and dark tiles.

The marks themselves belong to Anthropic, Google, GitHub, Anysphere, OpenRouter, OpenAI, Ollama,
Alibaba Cloud (Qwen), Moonshot AI (Kimi), Amazon Web Services (Bedrock), xAI (Grok), Earendil (Pi),
Can Bölük (Oh My Pi), Tencent (CodeBuddy) and Mistral AI (Mistral Vibe).
They're used only to identify each tool; Noai isn't affiliated with or endorsed by them.
