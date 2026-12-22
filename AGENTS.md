# Noai: notes for coding agents

The README is written for people. This file holds the details you need to work on the code, or to drive Noai for a user.

## Ground rules for the codebase

- Stack: Tauri 2, Rust and Tokio on the backend, and plain HTML/CSS/JavaScript on the frontend. There is no framework, no bundler, no remote fonts and no production JS dependencies. Keep it that way.
- The CSP is `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:`. That rules out inline `<script>`, inline `style=""` attributes and `<style>` blocks. Setting styles through the CSSOM (`el.style.width = …`) is allowed. `npm run check` enforces the HTML/JS separation.
- Colours, radii, shadows and fonts live only in `src/styles/tokens.css`. Components use tokens and never hard-code colours. The exceptions are the fixed status colours for chart errors and the welcome tile, which matches the app icon. Status meaning (success, error, waiting, running, usage fills) uses `--success`/`--error`/`--warning`/`--info`, never `--accent`: palettes and plugin themes (209 of the 239 World flags) have red, amber or green accents. For plugin themes `theme.js` `readableStatus` lifts each status colour to 4.5:1 on the theme's composited panels (`guardStatus`, re-run when the theme or colour-vision mode changes).
  - Accent presets are blue (the default), purple, sage, amber and graphite. Sidebar icon tiles use the fixed `--tile-*` colours, whatever the accent.
  - A new preset must also be registered in `core/theme.js`, `core/state.js`, `theme-init.js` and the settings radios in `index.html`.
- The UI is Apple-inspired. Build pages from `components/ui.js` (styled in `ui.css`): icon tiles, grouped lists of compact rows, Reminders-style filter tiles and ring gauges. The sidebar is grouped into Overview, Work and Setup. Use: system font, grouped lists of compact rows (Jobs uses Reminders-style filter tiles, search and a "Show more" row so it scales), sheets for forms, a grey backdrop with white rounded cards (`--card-shadow` hairline), pill buttons, iOS-style switches for on/off settings, sentence-case labels and no uppercase eyebrows.
- Agent-written text (chat replies, transcripts, job output, the digest) goes through `components/markdown.js`, styled in `markdown.css`. It builds DOM nodes only, wraps long lines instead of scrolling, and only links `https://` URLs (opened in the system browser via `open_web_link`) and in-app `#session=` routes. Code blocks and tool inputs are coloured by `core/highlight.js` (a small scanner, no library; colours are the `--syntax-*` tokens), and each top-level block of a chat reply has its own hover Copy (`blockSource` in `markdown.js` keeps each block's Markdown).
- A global CSS rule gives every `svg` `stroke: currentColor`. Filled shapes in charts or logos need `stroke: none`.
- Agent-specific code belongs only in `src-tauri/src/harness/`. OS-specific code belongs only in `src-tauri/src/platform/`. Other modules never `cfg` on the OS or name an agent.
- Never fabricate agent output or usage. Missing data shows as "Not reported" or "Unavailable".

## Verify before you finish

```sh
npm run check
npm test
npm run build
npm run rust:test
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo tauri build --debug --no-bundle      # → src-tauri/target/debug/noai
node test/daemon-smoke.mjs                # all three platforms
node test/native-smoke.mjs                 # needs the debug build; fake CLIs, no tokens spent
node test/digest-smoke.mjs
```

- **Offline:** `sh scripts/offline-check.sh` (macOS) runs agent detection, every agent's usage and models, and the update checks in a sandbox with only localhost, and fails if anything hangs. Offline chats with agents that need a service get a notice up front (`platform::has_network`, a default-route check that sends nothing; skipped for `uses_local_server` agents like Ollama). Job retries after a connection failure need the agent's account: when it can't be read offline, the last one seen stands in (`<data dir>/known-accounts.json`, see `providers::refresh_account_fingerprint`). Agents that only save a session after their first reply (`Harness::saves_session_before_reply`, false for Gemini) retry a run that couldn't connect from the session it started from, not the unsaved new one.
- **CLI updates:** a newer GitHub release is only offered once the CLI's installer has it: Homebrew (formulae.brew.sh) and npm (registry.npmjs.org) are asked which version they'd install, and an update that leaves the version unchanged says the package manager has nothing newer yet.
- **Browser tests:** `npm ci`, `npx playwright install chromium`, then `npm run test:browser`. The runner starts a preview server. Set `NOAI_CHROMIUM` to use an already installed Chromium executable.
- **Paid inference:** never use it in automated checks.
- **Restarting the daemon:** if the daemon runs as a macOS LaunchAgent, restart it after a rebuild with `launchctl kickstart -k gui/$(id -u)/dev.noai.daemon`.

## Source layout

```text
src/
  index.html              App shell and dialogs (no inline scripts or styles)
  styles/                 tokens, base, layout, components, surfaces (shared cards), page CSS; main.css imports them all
  js/theme-init.js        Early theme loader (prevents a flash)
  js/main.js              App orchestration and event bindings
  js/core/                State, harness catalog, theme, metrics maths
  js/services/            Native bridge, persistence, provider capabilities
  js/components/          DOM rendering (messages, sessions, charts, jobs, digest, models…); ui.js holds the shared tiles, rows, filter tiles and rings
src-tauri/src/
  harness/                Every agent CLI behind one `Harness` trait; registry `ALL` in mod.rs
  platform/               OS code: mod.rs shared API; unix.rs, macos.rs, linux.rs, windows.rs
  engine.rs               Run lifecycle, cancellation, scheduling
  daemon.rs               Headless scheduler entry point (`noai --daemon`)
  control.rs              Local daemon requests and durable event replay
  ipc.rs / runtime.rs     Desktop client, event relay, IPC forwarding
  providers.rs            Account identity, model discovery, usage adapters
  rate_gate.rs            Go / Wait / Stop light per agent (holds jobs after a limit)
  custom_limits.rs        Limits you set per agent on Accounts (tokens/requests, your resets)
  scheduler.rs            Durable resume journal and event history
  scheduled_tasks.rs      User jobs and run history
  local_metrics.rs        Background importer of local agent history
  local_sessions.rs       Sessions tab: lists and summarises transcripts
  digest.rs               Daily digest prompt
  projects.rs, storage.rs UUID workspaces, atomic writes
  unattended-job.md       Instructions prepended to every scheduled run
bin/noai                  Node CLI that talks to the daemon
scripts/service/          `noai service`: systemd (Linux) or launchd (macOS)
test/                     Unit tests, smoke tests, optional browser test
docs/                     Architecture and roadmap
```

## Adding an agent

Write one file in `src-tauri/src/harness/` that implements `Harness`:

- **Identity:** id, label, executable.
- **Running:** headless argv and JSON output parsing.
- **Settings:** permission modes (default first), the read-only mode used by the digest, and the bypass text.
- **Account:** model discovery, usage and sign-in identity.
- **History (optional):** transcript locations, metrics lines, `session_usage` and `subagent_parent`.

Add it to `ALL` in `harness/mod.rs`. Optionally drop a logo at `src/logos/<id>.svg` (or `.png`); without one the agent gets a coloured letter tile. The frontend reads everything through `runtime_status`, so no UI change is needed. The registry test checks that every agent is complete.

## Runtime facts

- **Data directory:**
  - macOS: `~/Library/Application Support/dev.noai.desktop`.
  - Linux: `$XDG_DATA_HOME/dev.noai.desktop`, or `~/.local/share/dev.noai.desktop`.
  - Windows uses `%APPDATA%\dev.noai.desktop`.
  - Override it with `NOAI_DATA_DIR` to run an isolated daemon, GUI and CLI.
  - It holds `control.sock`, `daemon-events.jsonl` (seven days of full events, older metrics retained in reduced form), `local-metrics-v4.json` and `claude-limits.json`. Back up both `scheduled-tasks.json` and `scheduled-task-events.jsonl` to preserve job definitions and output.
- **Control socket:** send one JSON line, e.g. `{"command":"metrics"}`. On Unix shut down the write side, then read until EOF. On Windows `control.sock` holds the UUID of a local named pipe. Read one newline-terminated reply before closing the pipe. The CLI accepts `--socket PATH`.
- **Finding agent CLIs:** Noai checks PATH first, then the user's login shell, then common install folders (npm, bun, volta, pnpm, nvm, fnm, Homebrew, `~/.local/bin`, `~/.claude/local`, per-OS locations). Children get those folders on PATH so npm CLIs can find `node`.
- **Codex:**
  - Runs as `codex exec --json` / `exec resume`.
  - Account and models come from its app-server, plus `model` keys in `config.toml` (top level and profiles).
  - `token_count` events carry running totals; input includes cached tokens.
- **Claude Code:**
  - Runs as `claude --print --output-format stream-json`.
  - Models: aliases documented in `claude --help`, plus `model`, `availableModels` and the model env vars in its settings and environment. There is no hardcoded list; the Models tab also adds models seen in local history.
  - Quota comes from its `rate_limit_event` (5-hour and weekly windows). Noai caches it in `claude-limits.json`. When the cache is older than 10 minutes, it refreshes with a tiny Haiku call using no tools and `--no-session-persistence`.
  - Transcripts live in `~/.claude/projects`. Subagents are in `<session>/subagents/agent-*.jsonl` and are folded into their parent session.
- **Gemini CLI:**
  - Runs as `gemini -p "" --output-format stream-json --skip-trust --approval-mode …`, with the prompt on stdin. `--skip-trust` is needed because headless runs refuse folders the user hasn't trusted in Gemini, so the project's own `.gemini` settings apply.
  - Replies stream as `delta` chunks; the harness buffers them per run and emits whole paragraphs at each tool call and at the result.
  - Models come from `gemini models --output-format json`, plus `model.name` in `~/.gemini/settings.json` and `GEMINI_MODEL`.
  - `result.stats.models` gives per-run tokens per model; `input_tokens` includes `cached`. No account usage or limits are reported.
  - Usage comes from Google Cloud Monitoring (`harness/gemini_usage.rs`), because an API key can't read its own quota. It uses the Google Cloud CLI's sign-in: `gcloud config get-value account|project`, then `gcloud auth print-access-token` for each check. The token stays in memory for that request only and is never logged or saved. Gemini writes each quota as its own metric pair, `generativelanguage.googleapis.com/quota/<name>/limit` and `/usage` (resource `generativelanguage.googleapis.com/Location`, labels `model` and `limit_name`, e.g. `GenerateRequestsPerDayPerProjectPerModel-FreeTier`); the generic `serviceruntime` consumer-quota metrics never carry the per-model daily limits. Monitoring reads one metric per request, so it lists the `generate_content_*_requests` descriptors, reads their limits over 28 days (Google only records a model's limit while it's in use), then sums today's usage since midnight Pacific for the quotas that have a `PerDay` limit. The plan label ("Free tier", "Paid tier 2") comes from the limit name's suffix. When gcloud is missing, signed out, has no project, or Monitoring is off, the snapshot carries a `setup` guide (`providers::SetupGuide`: title, summary, steps with optional commands). The card then shows a "Needs attention" button that opens a setup window with copy buttons and Check again. Any agent's usage adapter can return a guide the same way.
  - `limit_reset` reads Gemini's own limit messages: "Please retry in 41.2s" (its 429s mention billing as boilerplate) and daily quotas, which reset at midnight Pacific.
  - Transcripts live in `~/.gemini/tmp/<project>/chats/session-*.jsonl`. A reply line is rewritten as its tool calls finish, so it's keyed by its `id`; thinking tokens count as output.
  - Context fill: the latest reply's `tokens.input + output`, out of that model's `contextLimits.inputTokens` from `gemini models`. `Harness::prepare_history` fetches the list once before the Sessions tab first reads transcripts; a model it doesn't list gets no gauge.
- **GitHub Copilot CLI:**
  - Runs as `copilot --output-format json --no-ask-user`, with the prompt on stdin and no `-p` (`-p` makes it ignore stdin). Resume and model use `--resume=ID` and `--model=ID` (`--resume` takes an optional value, so it needs the `=`).
  - JSONL lines are the Copilot SDK's session events `{type, data}`: `session.start`, `assistant.message`, `tool.execution_start`, `assistant.usage` (`inputTokens` includes cache), `session.error`. The run ends with `{type:"result", sessionId, exitCode}`. Lines with `data.parentToolCallId` come from subagents; their text and tools aren't shown.
  - Account, quota and models come from the CLI's headless JSON-RPC server (`harness/copilot_usage.rs`): `copilot --headless --no-auto-update --stdio`, `Content-Length`-framed like LSP, the protocol of GitHub's Copilot SDK. Nothing there runs a model. `auth.getStatus` gives the login and `models.list` the models. Quota is what `/usage` shows, `session.quota.get`, which only answers for a session: Noai opens an empty one (`session.create`, no prompt), reads it and deletes it (`session.delete`), so nothing is left in the user's Copilot history. It gives `planTier` (shown as GitHub's plan name; unknown tiers get none) and one bar per quota, named by `providerQuotas[].unit` (Copilot Free: 200 `ai_credits`). A reset shows only when Copilot sends `resetDateEpochMs`. Never use `account.getCurrentAuth`: for token sign-ins it returns the token. Signed out, the card gets a setup guide (`copilot login`).
  - Configured models: `model` in `~/.copilot/settings.json` (or `$COPILOT_HOME`) and `COPILOT_MODEL`. No history import.
- **OpenCode:**
  - Runs as `opencode run --format json`, with the prompt on stdin. Resume `--session ID`, model `--model provider/model`.
  - Lines are `{type, sessionID, part}`: `step_start`, `text`, `tool_use`, `step_finish` (`part.tokens`: `input` excludes cache, plus `reasoning` and `cache.read/write`), `error`.
  - Headless runs reject anything OpenCode would ask about; `--auto` (bypass) approves it. Models come from `opencode models`, plus `model`/`small_model` in `~/.config/opencode/opencode.json(c)`. Sessions live in SQLite, so there's no history import. Its curl installer's `~/.opencode/bin` is on the install-folder list.
- **Antigravity CLI (`agy`):**
  - Runs as `agy --input-format stream-json --output-format stream-json --disable-slash-commands`. `agy` never reads a plain prompt from stdin (`-p` only takes it as an argument), so `Harness::stdin` sends it as one input message, `{"event":"user","message":{"content":…}}`. Resume `--conversation ID`, model `--model ID` (IDs carry the effort, e.g. `gemini-3.8-flash-low`).
  - Lines are `{event, …}`: `init` (`conversation_id`), `step_update` (`agent_response` with `text_delta` chunks, buffered per run and emitted when the step finishes; `tool` with `tool_info` name, Go-cased `parameters` and `output`) and `result` (`status`, `error`, `finished_reason`, `usage`). `input_tokens` excludes `cache_read_tokens`; `thinking_tokens` count as output. Usage comes from `result` only, so steps aren't counted twice. A tool's `error` is text or `{type, message}`. `result.denied_actions` (what headless mode couldn't ask approval for) becomes a `notice`.
  - Thinking: the stream reports only `thinking_tokens` (a `thinking_delta` field is handled if it ever appears). When a run thought but streamed none, the parser reads that turn's thoughts back through `agy acp` (`antigravity_history::latest_thoughts`, at most 15 s) and emits one `reasoning` event after the reply.
  - Refusals: a `finished_reason` or error naming `PROHIBITED_CONTENT`, `SAFETY` or `RECITATION` becomes a `safeguard` event, like Claude's `stop_reason: refusal`.
  - Quota: `agy --output-format json --print=/usage` answers locally (`num_turns: 0`, no model call) with groups of buckets (`remaining_fraction`, `window` `weekly`/`5h`, `reset_time`; an untouched window reports the Unix epoch, meaning no reset). Noai never sends it when `disableSlashCommands` is on, since the text would then reach the model. `limit_reset` reads "out of quota until <time>", and for "You have exhausted your quota on this model." uses the exhausted bucket's reset from a fresh `/usage`. The plan name ("Antigravity Starter Quota") comes from `session/load`'s `_meta.antigravity.tier`.
  - Models come from `agy models` (`id<TAB>label`), plus `model` in `~/.gemini/antigravity-cli/settings.json`. No account identity is reported.
  - History: conversations live in SQLite of protobuf steps, so `antigravity_history.rs` copies them through the ACP server (`agy acp`: `session/list`, then `session/load` + `session/close` for each new or changed one) into `<data dir>/agent-history/antigravity/<id>.jsonl`. `Harness::sync_history` runs before the Sessions tab and each metrics scan, and does nothing while `conversation_summaries.db` and `conversations/` are unchanged. `index.json` carries a `version` (`MIRROR_VERSION`); bump it when mirror lines gain something, so older copies are made again. Loading doesn't change the conversation. Replays carry text, thoughts, tool calls and the context fill (`usage_update`: `used` of `size`), but no per-step times or tokens: sessions show "Not reported" for tokens, and tool rows are dated at the conversation's last update.
- **Ollama:**
  - Detected by the `ollama` CLI, but runs go to the local server's chat API (`POST /api/chat`, one JSON object per line) through `curl` (`Harness::runner`), because `ollama run` prints only plain text and keeps no conversations. The server is `OLLAMA_HOST` (`host`, `host:port`, `:port` or a URL; `0.0.0.0` means this computer), else `127.0.0.1:11434`.
  - The API is stateless, so Noai keeps each conversation in `<data dir>/agent-history/ollama/<session>.jsonl` (`session_meta`, then `user` and `assistant` lines). `Harness::stdin` reads the earlier turns from there and sends them with the prompt; the final chunk (`done: true`) appends both turns. New sessions are `ollama-<run id>`; resume IDs that aren't safe file names start a fresh conversation. These files feed Sessions, metrics and resumed chats.
  - Tokens: `prompt_eval_count` includes `prompt_eval_cached_count`; `eval_count` is output (thinking included). `message.thinking` becomes a `reasoning` event. Context window: `context_length` of loaded models from `/api/ps`.
  - Models come from `/api/tags`, or the manifests under `OLLAMA_MODELS` / `~/.ollama/models` when the server is down. With no model chosen, a run uses the most recently pulled one. The Accounts card reads `/api/version`, `/api/tags` and `/api/ps`; a server that doesn't answer gets a "Start Ollama" setup guide.
  - No tools: one permission mode (`provider-default`, chat only), nothing to bypass.
- **Agent logos:** `ui.agentLogo` only accepts a file that is really an SVG, because the packaged app serves `index.html` (200 OK) for missing files.
- **Chat history:** `components/chat-list.js`. The sidebar shows Recents under Chat (pinned first, six at most, folds away with its chevron, remembered in `localStorage` `noai.sidebarRecents`) and a View all row that opens the Chats page (`view-chats`): search, Pinned and Recent groups. Chats with no messages that aren't pinned are left out.
- **Chat scrolling:** Top and Bottom are small round buttons centred above the composer (`.chat-jump`), each shown only when there's somewhere to go.
- **What's new and builds:** the version tag always opens What's new. Its Builds section lists the repo's published GitHub releases (`updater::list_releases`, drafts left out), with Update to … for newer ones and Install for older ones (download and open the installer, as Update now does). The GitHub button beside the tag opens the repo.
- **Claude context windows:** `harness/claude.rs` `context_window` reads the model: Claude 5 models and Opus/Sonnet 4.6+ are 1M; Haiku 4.5 and older are 200K unless `[1m]` or a call past 200K says otherwise.
- **Startup screen:** `#app-splash` (styles/splash.css, components/splash.js) covers the window from the first paint and keeps `#app` `inert` until main.js calls `splash.done()` after agents and jobs load. The wordmark's last letter sweeps between I and H; the bar steps through workspace → agents → jobs and creeps while each runs. A Skip button appears after 1.5 s and opens the app while detection finishes in the background.
- **First-run tour:** `components/tour.js` (styles/tour.css) opens after the splash when `~/.noai/tour.json` (`tour.rs`: `get_tour`/`set_tour`/`reset_tour`; `localStorage` `noai.tour.v1` in the browser preview) isn't `seen`. It walks the real pages with sample data from `core/tour-demo.js`, swapped in through `bridge.setDemoBridge`: reads come from it, changes are refused, everything else passes through, and job "seen" state is never touched. Skip, Escape or Finish saves `skipped`/`finished`; Help › Take the tour (`#tour-replay` in the Help page header) or ⌘K › Take the tour starts it again. Steps live in `TOUR_STEPS` (view, target selector, optional `fallback`, `scroll` for the Scroll hint). Browser fixtures answer `get_tour` with `{seen:true}`; `test/browser/tour.mjs` covers the tour.
- **Notifications:** `platform::notify_to(title, body, target)`. On macOS they go through Notification Center as `dev.noai.desktop` (`mac-notification-sys`; AppleScript only when the app bundle isn't installed), so they carry Noai's name and clicks no longer open Script Editor. `target` is `chat:<id>`, `job:<id>`, `digest`, `accounts` or `settings:<section>`. Only the desktop app gets clicks (`platform::on_notification_click`, which emits `noai:notification-click` to the main window; each notification waits on its own thread, 16 at most): macOS reports clicks only to a process running an AppKit event loop, so the daemon's job notifications are shown without waiting for one. Linux and Windows don't report clicks.
- **Settings › Privacy:** `privacy.rs`. `privacy_footprint` lists what Noai keeps (data dir, ~/.noai split into chat workspaces (UUID folders) and the rest, plus `platform::footprint()` per OS: LaunchAgent, logs, WebKit storage, caches, prefs). `erase_noai_data` refuses while the daemon has runs, then: daemon `shutdown`, `platform::remove_user_service`, `disable_wake` (password prompt), deletes only paths `safe_to_erase` accepts (named for Noai or directly in ~/.noai), sweeps them again 3 s after exit (`remove_after_exit`), and quits. Workspaces are kept unless ticked. Agents' history, logins and project folders are never touched.
- **Accounts page:** every installed agent gets a card at the top, with one bar per usage window that fills up from empty like the Dashboard's plans (% used, the reset, a marker for how much of the window has passed and, when the window length is reported, "runs out in about …" from `plans.windowPace`), or the snapshot's `detail` when it reports none. Only services that aren't installed agents (Cursor, OpenRouter without usage) sit in the list below. A dot stands for connection plus Go / Wait / Stop, and a ⋯ menu (also on right-click) holds Account, Stop jobs / Go now, Set limits… and Change name (a label the user types, e.g. their plan). Windows sharing a reset and a trailing ` · kind` are grouped under one heading. Where the numbers come from is in the Account window.
- **Account window:** clicking an account's name or its Account button opens how to check, change, configure or sign out. Agents describe this in `Harness::account_guide` (sent in `runtime_status` as `account`); Cursor and OpenRouter keep theirs in `services/providers.js`. Noai only shows the steps; it never runs them.
- **Other providers:** OpenRouter reads `OPENROUTER_API_KEY`. Cursor has no usage adapter; the user can type a name for it with Change name.
- **Metrics importer:**
  - Scans `~/.codex/sessions`, `~/.codex/archived_sessions`, `~/.claude/projects` and `~/.gemini/tmp`, honouring `CODEX_HOME` and `CLAUDE_CONFIG_DIR`.
  - Reads everything once, then reads only appended bytes every 30 seconds.
  - Repeated Claude message snapshots and Codex running totals are counted once.
  - It never modifies agent logs.
- **Messages:** they arrive as whole assistant blocks, not token deltas. A chat reply also keeps its steps in `message.parts` (`text`, `tool`, `output`, `thinking`, in order; tool output and thinking clipped to 8,000 characters), built from `activity`, `tool_output`/`tool_error` and `reasoning` events, and `components/messages.js` shows tools and thinking as collapsed rows between the paragraphs.
- **Credentials:** never read or copied. Noai reuses each CLI's own login.

## Permissions

In chats, `#chat-bypass-permissions` can be switched while a reply runs. A run's own flags can't change, so an interactive run (one that asks) has its pending and later `approval` questions answered with its `allow_once` option (never `allow_always`, which some agents save); any other run picks it up from the next message. **Continue** (`continueChat`) sends `Continue where you left off.` in the same session. Covered by `test/browser/dangerous.mjs`.

| Agent | Mode | Behaviour |
| --- | --- | --- |
| Codex | `workspace-network` (new-job default) | Sandboxed project writes and commands, network on, no approvals |
| Codex | `workspace-write` | Same, network off |
| Codex | `read-only` | Read-only sandbox |
| Codex | `provider-default` | Existing CLI settings |
| Claude | `auto-review` (explicit opt-in) | Provider's automatic permission review |
| Claude | `provider-default` (new-job default) | Configured rules with `dontAsk` |
| Gemini | `workspace-write` (new-job default) | `auto_edit`: file edits, no shell (tools needing approval are unavailable headless) |
| Gemini | `read-only` | `plan` mode |
| Gemini | `provider-default` | `default`: the CLI's own settings and policies |
| Copilot | `auto-review` (explicit opt-in) | `--assisted-approval`: Copilot's model-based judge reviews each tool request |
| Copilot | `workspace-write` (new-job default) | `--allow-tool=write`: file edits and read-only commands, other commands refused |
| Copilot | `read-only` | `--deny-tool=write`, `shell` and `memory` |
| Copilot | `provider-default` | Saved approvals only |
| OpenCode | `provider-default` (new-job default) | The default agent and the user's rules (OpenCode's built-ins allow edits and shell) |
| OpenCode | `read-only` | `--agent plan`: no file edits, but shell commands still run unless rules deny them |
| Antigravity | `workspace-write` (new-job default) | `--mode accept-edits`: file edits without asking; commands needing approval are refused |
| Antigravity | `auto-review` | `--mode auto`; accounts without it fall back to the default mode (shown as a notice) |
| Antigravity | `read-only` | `--settings {"toolPermission":"strict"}`: every edit and command needs approval, so it's refused. Not `--mode plan`, which hands its plan to an execution model |
| Antigravity | `provider-default` | The user's mode and permission rules |
| Pi | `provider-default` (new-job default) | Pi has no approvals: its tools run as the model asks |
| Pi | `read-only` | `--tools read,grep,find,ls` |
| Oh My Pi | `workspace-write` (new-job default) | `--approval-mode write`: edits allowed, anything else that would ask is refused |
| Oh My Pi | `provider-default` | The user's approval mode; asks are refused headless |
| Oh My Pi | `read-only` | `--approval-mode always-ask`: edits and commands are refused headless, reads work |

- **Where modes apply:**
  - Chats and older jobs keep their existing behaviour: Codex uses the CLI config, Claude uses `dontAsk`, Gemini uses `default`.
  - Each job and run saves its mode, including timed resumes. Existing jobs are never migrated.
- **Bypass** (`--dangerously-bypass-permissions true`, or the checkbox):
  - It is a separate opt-in that is off by default.
  - It sends `--dangerously-bypass-approvals-and-sandbox` to Codex, `--dangerously-skip-permissions` to Claude, `--approval-mode yolo` to Gemini, `--allow-all` to Copilot, `--auto` to OpenCode or `--dangerously-skip-permissions` to Antigravity.
  - Use it only when the user has explicitly authorised it for that task.
  - Noai never falls back to bypass.

## Scheduling work for a user

Use `./bin/noai` (run `./bin/noai help` for syntax). It prints JSON, so confirm the task ID and schedule from the output.

```sh
./bin/noai jobs create --title "Review tests" --prompt "Review failing tests" --project /path/to/project --at now
./bin/noai jobs create --title "Morning review" --prompt-file /path/to/prompt.txt --at 2026-10-09T09:00:00-04:00
./bin/noai jobs create --title "Daily review" --prompt "Review open work" --every 1d --auto-resume true
./bin/noai jobs list
./bin/noai jobs runs TASK_ID
./bin/noai jobs update-auto-resume TASK_ID true
./bin/noai limits                  # Go / Wait / Stop light of each agent
./bin/noai limits stop gemini      # hold an agent's jobs; `limits go gemini` releases them
./bin/noai jobs retry TASK_ID [--at ISO-8601]
./bin/noai jobs pause TASK_ID      # only a job waiting for its next run
./bin/noai jobs resume TASK_ID     # recurring jobs skip runs missed while paused
./bin/noai jobs cancel TASK_ID
```

- **Options:**
  - `--harness codex|claude|gemini|copilot|opencode|antigravity|ollama` (Codex is the default) and `--model ID`.
  - `--project` names an existing folder. Leave it out and Noai creates a UUID workspace in `~/.noai`.
  - `--at` takes `now` or a future ISO-8601 time with a timezone.
  - `--every` takes values like `90s`, `30m`, `2h` or `1d`, with a 60-second minimum.
- **Auto-resume (default true):**
  - It continues only after a timed provider limit, 60 seconds after the stated reset. That covers relative delays, reset timestamps and Codex's "try again at 3:23 PM" messages in the host timezone.
  - Connection failures retry too (`adapters::connection_failure`: no internet, DNS, refused or dropped connections, timeouts, a service that's down or overloaded), after 2 minutes, doubling with each attempt up to 30 minutes, within the same 8-attempt cap. The waiting reason starts with `Connection problem`, and the retry tells the agent it was interrupted by a lost connection. Messages about sign-in, credits or limits never count as connection failures.
  - A run still marked running when Noai starts says why: the computer restarted or lost power after it began (`platform::boot_time`, not read on Windows), or Noai itself stopped. It still stops for review.
  - Billing, authentication and untimed failures need the user's attention.
  - Changing the setting affects only future occurrences.
  - Retries are capped at 8 attempts and a 7-day lifetime.
  - Never promise to get around a provider's limits.
- **How runs behave:**
  - Runs never overlap within one job.
  - Missed occurrences collapse into one run.
  - A failed recurring occurrence stays in history and the job continues at its next interval. An uncertain run interrupted by a daemon restart stops for review unless it was already waiting for a timed resume.
  - Any job that hasn't ended (not Cancelled or Completed) can be edited: prompt, model, agent, folder, frequency, permissions. Status, history and the pending resume ID are kept. Only Scheduled and Paused jobs take a new start time; a running run finishes with its old settings and the edit applies from the next run. Ended jobs use Run again instead.
- **Standing job instructions:** Settings › Job instructions holds one text for recurring jobs and one for one-time jobs (`JobInstructions` in the scheduled-tasks journal, owned by the daemon). `claim_due` puts it before the job's prompt; the digest is skipped. Each run's saved `prompt` is the full text sent.
- **Themes:** System, Light, Dark and Matrix. Matrix sets `data-theme='dark'` plus `data-skin='matrix'` (styles/matrix.css), so every dark rule still applies; `components/matrix-rain.js` draws the rain on `#matrix-rain` only while that skin is on, and draws one still frame under reduced motion.
- **Sleep and wake:** `platform::keep_awake(pid)` is held for every agent run (caffeinate / systemd-inhibit / SetThreadExecutionState) and ends with the process. The scheduler loop (`WakePlan` in engine.rs) points one OS wake-up at a minute before the next due job or rate-limit retry, rechecking each minute whether wake-ups are allowed. While waking is on, it also holds the computer awake for the last 3 minutes before anything is due (`hold_until_due`), so a woken machine can't doze off before the run starts. macOS (`pmset schedule wake`) and Linux (`rtcwake`) need a one-time admin approval. It installs a root-owned helper (macOS `/Library/PrivilegedHelperTools/dev.noai.wake`, Linux `/usr/local/libexec/noai-wake`) that accepts only `set|cancel <unix time>` (Linux: `set <time>` or `clear`), and `/etc/sudoers.d/noai-wake`, which allows only that helper. The rule is checked with `visudo -c` first, and nothing is installed if the helper's folder is writable by anyone but root. Never put a wildcard over pmset or rtcwake in the rule: extra flags would run as root. Windows uses a waitable timer and a flag file, with no admin rights needed. Settings › Automation › Sleep turns it on and off (`set_wake_for_jobs`, GUI-side, since it shows the OS prompt).
- **Chat workspace:** `components/workspace.js` keeps open chats as tabs and a tree of split panes (saved in `localStorage` `noai.chatWorkspace`). The focused pane is the active conversation; the single composer, welcome screen and `#messages` are moved into it, so the send, stream and stop code is unchanged. Other panes render their own message log. Drag targets: pane edges split, the centre swaps.
- **Chats in their own windows:** `chat_windows.rs` opens `chat-window.html?id=…` (label `chat-<id>`). The main window stays the owner: it pushes the chat with `noai:chat-window-sync`, and the window sends `noai:chat-window-action` (ready, send, stop, dock). Dropping a tab outside the window tears it off; dragging the window's Dock handle onto a pane docks it.
- **Accessibility:** `core/accessibility.js` (text size via webview zoom, `data-vision` red-green / blue-yellow palettes in `styles/accessibility.css`, `data-contrast`, `data-motion`). New meaningful colours must be tokens that these modes override, never hard-coded.
- **Item analytics:** `components/item-analytics.js` draws the Dashboard's tiles and charts for one job or session's metric rows.
- **Plugins:** see PLUGINS.md. The API runs over a MessageChannel port that `plugins/host.js` hands each frame once, on the SDK's hello. Plugin frames all have the origin `"null"`, so never authorise by `event.origin` or `event.source` alone. Any later load in a frame closes its port and replaces the frame. Rust side: `plugins.rs` (manifests, enabled list in `~/.noai/plugins/enabled.json`, the `noaiplugin://` file server with per-plugin CSP) and `harness/plugin_agent.rs` (agents, registered via `harness::reload_plugins`, also in the daemon via the `reload_plugins` control command). JS side: `plugins/host.js` (sandboxed iframes, permission-checked postMessage API, commands, events, themes) and the SDK in `src/plugin-sdk/`. End-to-end test: `HOME=$(mktemp -d) cargo test plugins_e2e -- --ignored`.
- **Your plans (Dashboard):** `components/plans.js` shows each provider's usage windows with a live countdown. Window lengths come from the provider (`ProviderUsageWindow.window_seconds`: Claude's window keys like `five_hour`, Codex's `windowDurationMins`, OpenRouter's `limit_reset`), never assumed; without one, only the countdown shows. With one, a marker shows how much of the window has passed, and `core/pace.js` projects when the limit runs out: from your recent pace (usage readings kept per limit in `localStorage` `noai.paceSamples`, last ~3 hours of the current cycle; else the window's average), capped by shorter limits (their cost in points of the longer one is learned from paired readings; the projection pauses while a shorter limit is full and resumes at its reset). Each card names the limit you'll hit first (`firstLimit`). Without enough data there is no projection, never a guess.
- **Legacy job worktrees:** a job with `worktree: true` runs each occurrence in its own git worktree (`worktrees.rs`, under the app data folder's `worktrees/<task>/<run>`) on a branch `noai/<job>-<date>-<id>`; a resumed run continues in the same one. When the run ends, `worktrees::finish` commits whatever is uncommitted and counts the diff; no changes means it's cleaned up at once. The desktop no longer offers this setting for new jobs or a Changes page. The daemon retains existing worktrees, metadata, and review commands for compatibility. Not a git repo: the run works in the folder and says so. Noai's own git calls run outside the agent sandbox, so `worktrees::git` turns off repo hooks and `core.fsmonitor`. Only Publish's push keeps hooks, because Git LFS uploads from pre-push.
- **Go / Wait / Stop (`rate_gate.rs`):** one light per agent, owned by the daemon and saved in `rate-gates.json`.
  - `finish_run` calls `observe_limits`. A limit error with a reset time (`adapters::limit_signal`, which includes the harness's `limit_reset` hook and structured resets) turns the light to Wait until then. A limit with no reset time, or a credits/spend problem, turns it to Stop. Any successful run turns it back to Go. Authentication errors don't change it.
  - `run_scheduled_due` checks the light before the budget. Wait defers the claimed run to the reset; Stop defers it by 15 minutes at a time. The held job's `lastResult` starts with `Waiting:` or `Stopped:`.
  - Without a budget, a usage window the agent reports as used up (`exhausted_reset`, which never makes a paid call) also holds jobs until its reset.
  - You can press Stop (after a confirmation window; a manual Stop that only you can clear) or Go (which also releases the held jobs at once via `ScheduledTasks::release_held`) on the Accounts page, or run `noai limits [go|stop AGENT]`. Control commands: `get_rate_gates`, `set_rate_gate`.
  - Chats are never held. They get a `notice` warning instead. Timed resumes keep their own retry time.
- **Your own limits (`custom_limits.rs`):** Accounts › ⋯ (or right-click a card) › Set limits. Saved by the daemon in `custom-limits.json` as `{ harness: [Limit] }`; a `Limit` has `id`, optional `model` (case-insensitive substring of the run's model), `tokens` and/or `requests`, `everySeconds`, `anchor` (windows repeat every period from it, before and after; the dialog's "next reset" is the anchor and "Reset now" sets it to now) and `weights` {`input` = uncached input, `cached`, `output`}.
  - Commands `get_custom_limits` (limits plus a `ProviderUsageWindow` per cap, with `limitId`), `set_custom_limits {harness, limits}` (replaces the list), `reset_custom_limit {harness, id}`.
  - Usage comes from `local_metrics` records, session totals differenced as in `normalizeMetrics`; a request is one usage record. Nothing is estimated beyond those records.
  - `launch_usage_hold` checks them first: a used-up cap holds the job until its window ends. A model-scoped cap doesn't hold jobs on other models or with no model chosen. Chats get a `notice`.
  - The windows show on the card under "Your limits" (`components/custom-limits.js`), separate from the provider's own, so pace and limit history ignore them.
- **Notifications and usage budget:** `AutomationSettings` in the scheduled-tasks journal (`get_automation`/`set_automation`). The daemon sends OS notifications through `platform::notify` (osascript, notify-send, a PowerShell toast) when a job finishes or needs attention (`notify_finished`, `notify_problems`), and when limits pause or hold a job or change an agent's light (`notify_limits`, Settings › "When usage limits pause or hold a job"). The budget (`reserve_percent`) is checked in `run_scheduled_due` before a claimed run starts: if any usage window of the job's agent is at or above 100 − reserve, the claim is undone (`ScheduledTasks::defer`) and the job is rescheduled for that window's reset. Running jobs are never stopped.
- **CLI warnings:** `Harness::stderr_notice` turns a stderr line into a `notice` run event, shown even when the run succeeds (e.g. Claude Code ignoring an untrusted project's `.claude/settings.json` permissions).
- **Conversation look** (`styles/conversation.css`): your turns are compact accent bubbles on the right; the agent's replies are full-width cards (`--surface` with a hairline border), so they stand out in dark mode; tool calls and thinking are grey rows with a chevron; every message box has a Copy pill in its top-right corner; Top and Bottom are small round floating buttons.
- **Chat look:** chat messages (`components/messages.js`, `.message` in components.css) follow the conversation look: reply cards, grey step rows with a chevron, and a Copy pill that shows on hover.
- **Context and compactions:** `find_local_session(harness, sessionId)` returns one session's summary from the local history index (re-reading the file only if it changed). After each chat reply, `refreshContext` in main.js stores `conversation.context` (`sessionId`, `used`, `window`, `compactions`) and `components/context-meter.js` shows it beside Send, in the main composer and in chat windows. `Harness::counts_compactions` marks agents whose `session_usage` counts compactions (Claude: `system`/`compact_boundary` lines off the sidechain; Codex: `compacted` rollout items); the summary's `compactions` feeds the Compactions stat on session and job pages. Other agents show "Not reported".
- **Spellcheck:** the chat boxes set `spellcheck="true"`. `platform::enable_spellcheck` turns on WebKit's check-spelling-while-typing on macOS (the `WebContinuousSpellCheckingEnabled` default, set before any webview starts). WebView2 on Windows checks by default; WebKitGTK on Linux isn't turned on yet.
- **Queued messages:** sending while a chat's agent works adds the message to `conversation.queue` (saved; shown above the composer with × to remove). `finishRun` sends the next one when a run succeeds; after an error or Stop the queue pauses (`queuePaused`) until Send next. Chat windows queue through the main window the same way.
- **Selecting several chats (`components/chat-tree.js`):** ⌘/Ctrl-click toggles a chat (the open chat joins the first pick, as in Finder), Shift-click takes the shown range, ⋯ › Select starts one. The `.chat-tree-selection` bar has Move ▾ (pin, groups, new group, remove from group), Delete (main's `onDeleteChats`: one `confirmAction`, running chats skipped) and Clear (also Esc or a plain click). Right-clicking a picked chat opens the same menu; dragging one drags them all (`placeChats` keeps them together). Test: `test/browser/chat-select.mjs`.
- **Pinned and renamed chats:** right-click a tab (Rename, Pin/Unpin, Open in new window, Close) or double-click it to rename. Pinned chats (`conversation.pinned`) sort first, always keep a tab and show a pin instead of ×; the palette lists them first.
- **Chat notifications:** `notifyChatFinished` calls `notify_user` (→ `platform::notify`) when a chat finishes while you're in another app, view, tab or window. Settings › Notifications › When a chat finishes (`preferences.chatNotifications`).
- **Updates (`updater.rs`):** `check_for_update` reads `releases/latest` of `updater::REPOSITORY` and compares it with the Cargo version (`level`: major/minor/patch). `platform::installer_rank` picks this OS's installer (macOS .dmg; Windows .msi, then -setup.exe; Linux .AppImage, then .deb/.rpm when dpkg/rpm exist), preferring the matching processor. `install_update` only downloads that repository's `releases/download/` URLs, saves to ~/Downloads and opens it with `platform::open_installer`; the person finishes the install. The frontend checks 4 s after start and every 6 hours: the version tag flashes (major every 4 s, minor every 30 s, patch every 5 minutes; reduced motion keeps only the dot) and a popup offers Dismiss (`preferences.updates.dismissedVersion`), Remind me later (`remindAt`, 24 hours) or Update now. Releases need the Tauri bundles attached as assets; a private repository or no release reads as up to date.
- **Insights (`components/insights.js`):** a metrics report computed in the app from recorded history, with no agent involved: Dashboard › Insights (everything), or the Insights button on a session or job page (narrowed to it). A filter row sets the time frame (24 hours, 7/30/90 days, All time, or custom dates via `summarizeMetrics(..., {from}, to)`, compared with the equally long span before) and an agent. It shows headline tiles (tokens with change, cache hits, sessions, job runs, tool calls, success rate, cost when recorded, active days), the Dashboard's usage and calls-and-errors charts, ranked bars (tokens by agent, model and project; tools), a weekday × hour heatmap, failures by kind, the heaviest sessions (tokens, tools, errors, context, compactions), jobs or a job's runs, and subagents. Copy as Markdown copies the numbers. Job runs come from `loadJobRuns` in main.js (shared with the Dashboard).
- **Job sessions' titles:** a session that starts with Noai's unattended-job preamble is named after the text after `--- Job instructions ---`.
- **Approvals in chats:** with Settings › "Ask before agents act in chats" on (`preferences.askApprovals`, default on) and permissions not bypassed, chats with an agent whose `Harness::approvals()` is true start with `RunRequest::interactive`. The engine then keeps stdin open behind a writer task (`StdinMessage`): after each stdout line it sends `Harness::respond` lines (protocol handshakes, refusals) and closes stdin when `Harness::turn_finished`. An `approval` run event (`harness::approval_event`: `{requestId, title, detail, options:[{id,label,kind}]}`) shows as a card in the reply with the agent's own options; the answer goes `respond_approval` → control socket → `engine::respond_approval` → `Harness::approval_reply` → stdin. You get a notification when you aren't watching. Jobs never set `interactive`.
  - Claude Code: `--input-format stream-json --permission-prompt-tool stdio --permission-mode default`; `control_request` `can_use_tool` → Allow (sends `updatedInput` back) / Deny; other control requests are refused; `result` ends the turn.
  - Gemini CLI (`--acp`) and Antigravity (`agy acp`): `harness/acp.rs` (ACP JSON-RPC: initialize → session/new or session/load, which replays history that is skipped, falling back to a new session → session/set_model → session/prompt). Message and thought chunks are gathered into paragraphs; `session/request_permission` options are shown as given. Gemini's input tokens include the cache, Antigravity's don't.
  - Codex: `harness/codex_app.rs` (`codex app-server`: initialize/initialized → thread/start or thread/resume → turn/start; ends on `turn/completed`; approvals answer `{decision}`). Written from the protocol docs and **not yet verified** (Codex isn't installed here).
  - Oh My Pi: `omp --mode acp` through `harness/acp.rs`, started with `acp::start_with_config_model`, because omp has no `session/set_model` ("Unknown ACP ext method"): the model is set with `session/set_config_option` (`configId: "model"`). Its `inputTokens` exclude `cachedReadTokens`, and a finished tool's real output is in `rawOutput.content` (its `content` only repeats the command). A chat without a mode keeps the user's omp approval settings; Edits allowed adds `--approval-mode write`; Read only adds `always-ask` and Noai answers any question with Reject itself (shown as a notice). Pi has no approval system, so its chats never ask.
  - Live check (spends a few tokens, never automatic): `cargo test --manifest-path src-tauri/Cargo.toml live_approvals -- --ignored --nocapture`, with `NOAI_LIVE_AGENTS=claude,gemini,antigravity,codex,omp` to choose (omp runs the free local `NOAI_LOCAL_MODEL`, default `ollama/qwen3:0.6b-32k`). Claude Code 2.1.333, Gemini CLI 0.70 and Antigravity 1.5.21 passed on 2026-12-01; Oh My Pi 19.4.11 on 2026-12-19.
- **Compact and clear context:** the context meter beside Send is a button (shown once a chat has an agent session, as "Context" when the agent reports no fill). Its menu works the same for every agent. **Compact** sends `COMPACT_PROMPT` in the current session (the run is marked `compact`); when it succeeds, `freshSession` drops `resumeId` and keeps the reply as `conversation.pendingSummary`, which `runPrompt` sends ahead of the next message under `COMPACTED_PREFIX`. **Clear** asks first (an inline second press in chat windows), then starts a fresh session. Messages stay in Noai either way; both are disabled while the agent works.
- **Composer size:** chat boxes start one line tall and grow with the text up to `max-height` (about ten lines), then scroll (`components/autogrow.js`; `updateComposer` refits after programmatic changes).
- **Working directory:** session pages, job run pages and a recurring job's overview show the full path (`components/workdir.js`) with Copy and Open folder (`open_working_directory`, existing absolute folders only). A worktree run shows its worktree and names the project it came from. A recurring job's overview also shows the newest run's SUMMARY.md / README.md card.
- **Sidebar Recents:** folded by default; opening it is remembered (`noai.sidebarRecents` = `1`).
- **Waits in chats (`core/waits.js`):** a `waiting` event whose reason starts with `Connection problem` (adapters::CONNECTION_REASON) is a lost connection; any other timed wait is a usage limit. Never label a connection wait as quota. The reply gets a `notice` part (`tone` connection/limit, the reason, `retryAt`, `at`), shown as a red or amber block with a live "Retrying at 3:50 PM · in 1:32" countdown; `resumed` adds a green "Resumed at …" block. The composer and chat windows use the same wording.
- **Insights export:** Export as PDF opens the system print dialog (`print_page` → `WebviewWindow::print`; WKWebView ignores `window.print()`), with `body.is-printing-insights` and the `@media print` rules in dashboard.css laying out only the report. Save as PDF is in that dialog.
- **Who wrote the messages:** session summaries count `humanMessages` (user text that isn't injected context such as `<system-reminder>` or AGENTS.md), `agentMessages` and `automatedMessages` (a job's prompt, recognised by `--- Job instructions ---`). Insights shows them for sessions active in the frame (whole sessions) plus job runs without a transcript; session and job pages show Messages / Your messages / Agent messages / Automated prompts.
- **Off hours (`OffHours` in scheduled_tasks.rs):** Settings › Automation › Off hours (off by default; a local window, may cross midnight) and a per-job "Only run in off hours" (`offHoursOnly`). `run_scheduled_due` defers such jobs to `next_start`; each scheduler tick `enforce_off_hours` cancels their runs once the window closes (recorded in `Engine::off_hours_stops`), and the finish path calls `continue_in_off_hours`, which re-queues the job for the next window with the run's session as `pending_resume_id`. Its notification follows the limits switch.
- **Showdown (bundled plugin, `examples/plugins/showdown/`):** added from Settings › Plugins (`install_bundled_plugin`, files embedded with `include_str!`). It runs every prompt × contender as plugin chats (`chats.send` with a title, unattended), waits for `chat.finished`, reads replies, tokens and timing, keeps a scoreboard and your best picks, removes its chats afterwards (`chats.remove`, only a plugin's own chats: `conversation.createdBy`), and keeps the last 10 showdowns in plugin storage. Uses `agents:read`, `chats:read`, `chats:write`.
- **Models solar view (`components/model-solar.js`):** Models › Solar systems: each installed agent is a sun (its logo on a corona in its colour) in its own starry panel, with its models as planets on tilted orbits. Planets are sized by 30-day tokens; the busiest orbit closest and fastest and the top one gets a ring; unused models are dim; rings of only settings/history models are dashed. Each name is part of its planet's group, centred below it, so it moves with it (systems with more than 8 models name used ones and show the rest on hover/focus). Selecting a planet highlights its orbit, dims the others, and opens a strip under the sky (name, usage, ID with Copy, Chat, close) that never covers the planets. Past 7 orbits, planets share rings. Each sky (nebula, haze, stars, planet colours) is seeded by the agent ID. Colours are the `--space-*`/`--solar-*` tokens (decoration only). Hovering slows a system; selecting a planet pauses and shows Copy and Chat; reduced motion keeps it still.
- **Models flock view (`components/model-flocks.js`):** the sky is a fixed 760×260 and never grows. Up to `AIRBORNE` (3) agents' flocks fly at once, each at a height kept apart from the others; one that leaves on the right waits at the back of the line, and the next enters once the previous newcomer is `ENTRY_GAP` in. Flocks too tall for the sky are scaled to fit.
- **Qwen Code (`harness/qwen.rs`) and Kimi CLI (`harness/kimi.rs`):** written from the CLIs' documented headless modes and not yet checked against installed CLIs; verify argv and output with a real install before relying on them.
  - Qwen Code: `qwen -p "" --output-format stream-json --approval-mode plan|default|auto-edit|yolo`, prompt on stdin (a Gemini CLI fork). Its stream-json copies Claude Code's, so it uses `claude::parse_claude`. Models come only from `~/.qwen/settings.json` (`model.name`) and `OPENAI_MODEL`. No history import.
  - Kimi CLI: `kimi --print --output-format stream-json`, prompt on stdin. Print mode approves its own actions, so there is one permission mode and `read_only_is_enforced()` is false: `set_digest` refuses it. Lines are chat messages (`role` assistant/tool, `content` string or parts, `tool_calls`); non-JSON lines become text. No token usage; a session ID is only taken from a line that carries one, so chats may not continue across turns. No history import.
- **Amazon Bedrock (`harness/bedrock.rs`):** chat-only, like Ollama. Detected by the `aws` CLI and run as `aws bedrock-runtime converse --cli-input-json file:///dev/stdin --output json` with the CLI's own credentials and region (so macOS/Linux only). The CLI pretty-prints the reply over many lines, so `parse_text` gathers lines per run and reads the document once it parses. Noai keeps each conversation in `<data dir>/agent-history/bedrock/<session>.jsonl` and sends only complete user/assistant exchanges (Converse needs alternating roles). Models: active inference profiles, then on-demand TEXT foundation models (`aws bedrock list-…`). Identity: `aws sts get-caller-identity` ARN. No usage windows (pay per token). Bedrock has no default model, so a model must be chosen. Claude Code on Bedrock is a setup step in the Claude agent's account guide (`CLAUDE_CODE_USE_BEDROCK`).
  - `Harness::read_only_is_enforced` (default true) marks agents that can't run restricted.
- **Pi (`pi`) and Oh My Pi (`omp`) (`harness/pi.rs`):**
  - Run as `pi --mode json -- <prompt>` and `omp --mode json -p -- <prompt>` (the prompt is an argument; piped stdin is only prepended). Resume: `pi --session ID`, `omp --resume ID`. Models are `provider/model` from `pi --list-models` (a table) and `omp models --json`, which also give each model's context window. Configured models: Pi's `settings.json` (`defaultProvider` + `defaultModel`, exact `provider/model` entries of `enabledModels`) and Oh My Pi's `config.yml` (`modelRoles` values, `enabledModels`) plus `PI_SMOL_MODEL`/`PI_SLOW_MODEL`/`PI_PLAN_MODEL`; both agent dirs honour `PI_CODING_AGENT_DIR`. Globs and bare fuzzy names are skipped and a `:<thinking level>` suffix is dropped.
  - Lines: a `session` header (`id`, `cwd`), then `message_end` with whole messages (`text`, `thinking`, `toolCall` blocks; `usage` `input` excludes `cacheRead`/`cacheWrite`; `stopReason: error` with `errorMessage`) and `tool_execution_end`. An unknown model exits 1 with the reason on stderr.
  - History: sessions are JSONL trees in `~/.pi/agent/sessions` (`PI_CODING_AGENT_SESSION_DIR`, `PI_CODING_AGENT_DIR`) and `~/.omp/agent/sessions` (`omp_dirs`, as omp 19.4.11 resolves it: `PI_CODING_AGENT_SESSION_DIR` holds the files flat; else `OMP_PROFILE`/`PI_PROFILE` → `~/.omp/profiles/<name>/agent`, which beats `PI_CODING_AGENT_DIR`; `PI_CONFIG_DIR` renames `~/.omp`; an unmoved agent dir keeps sessions in `$XDG_DATA_HOME/omp` when that exists; `config.yml` follows the same agent dir), read for Sessions and metrics: `message` entries (`user`, `assistant`, `toolResult`, `bashExecution`), `session_info`/`title` names, `compaction`, and side calls (`usage`, Oh My Pi's `model_usage`). A cost is kept only when the CLI recorded one above zero. Oh My Pi's `task` subagents write `<session>/<agent>.jsonl` (header `parentSession`, `session_init.agent` gives the type); `subagent_parent` folds them, nested ones too, into the session the user started, and the parent's `task` result (finished by its `async-result` message) is the launch row.
  - Approvals: Pi has none. Oh My Pi refuses anything that would ask in a headless run ("requires approval but no interactive UI available"); chats that ask you run it over ACP instead (see Approvals in chats).
  - Errors: Pi exits 0 after a provider error; `errorMessage` like `404: {"message":…}` is shown as the provider's sentence with a hint for a missing model, and a refused connection as "Couldn't connect to …" (plus `ollama serve` on port 11434), so rate limits (`try again in 41s`) and connection waits are classified as usual. Both CLIs retry failed calls themselves (Pi 3 times; Oh My Pi up to 10, longer for 429s; its `retry.*` settings): each attempt ends in a `message_end` with `stopReason: error`, so the error is reported only from the final `agent_end` (Pi `willRetry` not true, Oh My Pi `isTerminal` not false), and the first `auto_retry_start` becomes one notice. Pi's stderr `Warning: …` lines and Oh My Pi's `notice` events (warning/error) become notices. Oh My Pi exits 1 with the reason on stderr. Oh My Pi retries a 429 inside the request (honouring `Retry-After`, minutes in all, with no `auto_retry_start`), then reports `429 <message> (type=… param=…) retry-after-ms=N`, tidied to `<Message>. (error 429).` (`readable_status_line`).
  - Stop: both leave a resumable session, except that Oh My Pi writes its session file only once the first message is saved; a chat stopped before that would get "Session not found", so `OhMyPi::args` starts a fresh session when no `*_<id>.jsonl` is in its sessions folder (or one level down). Live check: `live_local_pi` `a_stopped_chat_carries_on`.
  - Usage: Pi reports none (`pi auth check` only says ready/not ready). Oh My Pi's card reads `omp usage --json` (no model call): `reports[]` per signed-in account (`provider`, `fetchedAt` ms, `limits[]` with `label`, `scope.accountId`, `window.durationMs`/`resetsAt` ms, `amount.usedFraction`/`used`/`limit`/`remaining`/`unit`), shown as "Provider · limit" (plus the account when a provider has several), and `accountsWithoutUsage`. Its windows span providers, so `Harness::job_usage` gives the usage budget only the job's own limits: those whose `scope.provider` is the job model's `provider/…` prefix, minus limits scoped to another model (`scope.modelId`, unless `scope.shared`), as omp itself matches them. A full Anthropic window never holds a job on Ollama, and a job with no model chosen is never held by usage; real limit errors still go through Go / Wait / Stop. Live check (free): `cargo test --manifest-path src-tauri/Cargo.toml live_omp_usage -- --ignored --nocapture`.
  - Local live check (free, opt-in): `cargo test --manifest-path src-tauri/Cargo.toml live_local_pi -- --ignored --nocapture` chats and resumes with Pi, Oh My Pi and Oh My Pi over ACP on `NOAI_LOCAL_MODEL`, stops chats part-way, and hands a chat Ollama → Pi → Oh My Pi → Ollama with the app's own `handoffPrompt` (run through `node`).
- **Sessions table:** a header row (Session, Errors, Context, Tokens; click to sort) over fixed columns divided by hairlines; a missing value shows a dash.
- **Sessions error column:** `metrics.sessionOutcomes` counts each session's calls (answered responses, tool calls that worked) and failures (tool errors, refusals, connection and API errors) from the metrics importer; the list shows the failed share and sorts by Most errors. Sessions with no recorded calls show nothing.
- **Conversation pages:** Open conversation (a session's or a job run's) goes to its own page (`view-session-conversation`, `view-job-conversation`) with a Back button, and opens scrolled to the newest message. Top and Bottom float at the lower right (`.conversation-jump`, sticky). Sessions open on the last page of messages (`get_local_session` returns `total`); Load earlier messages adds the page before it above, keeping the view in place. A running job's conversation stays at the bottom while new output arrives, if the reader is already there.
- **SUMMARY.md / README.md cards:** `components/summary.js` shows the beginning of the file on a run or session (clipped with a fade, no scroll box). Read more opens the whole file in its own window (`chat_windows::open_summary_window`, label `doc-<hash>`, `summary-window.html`), which reads it again with `read_summary` from the same folders, so the window can't be pointed at another file. In a plain browser, Read more expands the card instead.
- **Pausing:** A user-paused job appears under the Paused filter tile (not Needs you) with a Resume action. It keeps its settings and history.
- **Retrying:**
  - `jobs retry` queues a failed, needs-attention or cancelled job at least a minute from now, and never before a known reset.
  - It continues the saved provider session when one exists.
- **Unattended instructions:** every scheduled run gets `unattended-job.md` prepended. Restart an idle daemon after changing that file.
- **Daily digest:**
  - The user can type their own instructions in the Digest tab. Left blank, the default groups the day's jobs and sessions into categories with a plain-English explanation each, `#session=` links, usage and suggestions (`digest.rs`). Its fixed rules (no invented data or links, no tools) always apply.
  - Runs read-only (Codex `read-only`, Claude `dontAsk`, Gemini `plan`) in `~/.noai/digest` at a daily time, optionally on chosen weekdays only. `Task::digest_days` holds the days as 7 bits counted from the day of `anchor_at` (bit 0 = that day), so Rust never needs a time zone; the client converts to and from local weekdays (`components/digest.js`). `None` means every day.
  - Each digest covers everything since the previous finished digest: at least 24 hours, at most 8 days (`digest::window_start`, mirrored in `core/digest-stats.js`), so a Monday digest includes the weekend.
  - The Digest tab's facts (sessions, tokens, job runs, calls that worked) are counted in `core/digest-stats.js` from local metrics and job runs, never by a model, so they show even when the digest agent failed or is unreachable. "Now" shows them live since the last digest.
  - It is hidden from the Jobs list.

## Background service

`./bin/noai service install|start|stop|status|uninstall`.

- **macOS:** writes a LaunchAgent at `~/Library/LaunchAgents/dev.noai.daemon.plist`. It runs at login and restarts after a crash. Logs go to `~/Library/Logs/noai/daemon.log`.
- **Linux:** writes a systemd user service. Read its logs with `journalctl --user -u noai.service`. Don't enable lingering unless the user asks.
- **Install details:**
  - Installing captures the current PATH; reinstall if agent paths change.
  - Use `--binary /abs/path/noai` to point at another build.
- **Behaviour:**
  - `service start` takes over an idle standalone daemon. It refuses if runs are active.
  - Closing the GUI leaves work running.
  - A sleeping computer postpones work; Noai never wakes it.
