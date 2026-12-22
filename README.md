# Noai

Made by AI-maxxing

A calm little desktop app for working with coding agents like Codex, Claude Code and Gemini CLI. Chat with them, schedule jobs that run while you're away, and see what they've been up to. Noai stores its workspace and job history locally. The agent you choose may send prompts, context, and tool results to its provider. The daily digest sends selected job and session details to its configured agent.

It's built with Tauri, Rust and plain HTML/CSS/JS: no frameworks, no tracking.

![A quick tour of Noai: the Dashboard, models as solar systems, account limits, a chat at work and its session stats, and scheduled jobs](docs/images/tour.gif)

<table>
  <tr>
    <td><img src="docs/images/dashboard.png" alt="Dashboard: plan limits with pace projections, tokens, cache hits, sessions and streak"></td>
    <td><img src="docs/images/models-orbits.png" alt="Models drawn as solar systems: each agent is a sun, its models orbit it"></td>
  </tr>
  <tr>
    <td align="center"><b>Dashboard</b>: limits, pace and usage at a glance</td>
    <td align="center"><b>Models</b>: every agent's models, as orbits</td>
  </tr>
  <tr>
    <td><img src="docs/images/chat-working.png" alt="A chat while the agent works: each tool call, and a live strip saying what it's doing now"></td>
    <td><img src="docs/images/session-from-chat.png" alt="A chat's session page: tokens, timing and tools, with a Back to chat button"></td>
  </tr>
  <tr>
    <td align="center"><b>Chat</b>: see what the agent is doing, live</td>
    <td align="center"><b>Session stats</b>: one click from the chat, and back</td>
  </tr>
  <tr>
    <td><img src="docs/images/jobs.png" alt="Jobs: scheduled agent work with success rates and history"></td>
    <td><img src="docs/images/themes-world-flags.png" alt="World flag themes: the working indicator stays clear on every one"></td>
  </tr>
  <tr>
    <td align="center"><b>Jobs</b>: agent work on a schedule</td>
    <td align="center"><b>Themes</b>: including 239 world flags</td>
  </tr>
</table>

<sub>Screenshots use invented demo data. Regenerate them with `scripts/readme-demo/record.mjs`.</sub>

## What it does

- **Chat** with whichever agent you have installed. Noai finds them for you. Open several chats as tabs, split the window into as many panes as you like, or drag a chat out into its own window.
- **Jobs**: tell an agent to do something now, later, or every day. Closing the window doesn't stop them. Jobs start in the selected project folder. Noai notifies you when jobs finish or need you, and a usage budget keeps part of each limit for you.
- **Auto-resume**: if an agent hits its usage limit, Noai waits for the reset and picks up where it left off. If your connection drops, it retries on its own, and right away once you're back online.
- **Sessions**: every past conversation in one list, including ones you started outside Noai. Each one shows how full its context got and how many tokens it used.
- **Dashboard**: charts of your token use, tool calls and errors over time, with one period for every chart.
- **Models**: every agent on your computer and the models it can use, drawn as flocks, solar systems or a graph.
- **Accounts**: how much of your Claude or Codex quota you have left.
- **Daily digest**: a short morning report on what ran, what broke and what needs you.
- **Plugins**: add your own pages, ⌘K commands, themes and even new agents. See [PLUGINS.md](PLUGINS.md).
- **Accessibility**: a text size slider, colour-blind-friendly modes, more contrast and less motion, all in Settings › Appearance & accessibility.
- **Privacy**: no servers, accounts or analytics. Settings › Privacy explains what Noai may access and why, lists every file it keeps, and can erase all of it.

## Getting started

Use Node 22+, stable Rust, the [Tauri prerequisites for your operating system](https://v2.tauri.app/start/prerequisites/) and the Tauri CLI (`cargo install tauri-cli --version '^2'`). You'll also need at least one agent CLI (Codex, Claude Code or Gemini CLI) installed and signed in.

```sh
npm ci
npm run desktop
```

That's it. Want to poke at the UI in a browser instead? Run `npm run dev` and open http://127.0.0.1:1420. It can't talk to your agents from there, though.

## Keep it running in the background

To have jobs run even when the app is closed, install the background service:

```sh
node ./bin/noai service install
node ./bin/noai service start
```

The service uses launchd on macOS, systemd on Linux, and a per-user startup entry on Windows. Windows starts the daemon at sign-in. It does not restart a crashed daemon automatically. Use `node ./bin/noai service status` to check it and `node ./bin/noai service uninstall` to remove it. Your computer needs to be awake for jobs to run.

For a binary outside the build folder, pass `--binary` with its full path to `service install`. Use `noai.exe` on Windows. Run the examples from the repository root. The in-app job guide generates quoted commands for PowerShell 7.3+ on Windows and POSIX shells on macOS and Linux.

## Schedule from the terminal

```sh
node ./bin/noai jobs create --title "Review tests" --prompt "Look at the failing tests" --at now
node ./bin/noai jobs create --title "Daily check" --prompt "Review open work" --every 1d
node ./bin/noai jobs list
```

Run `node ./bin/noai help` for everything else.

## A note on permissions

The Jobs form describes what the selected agent and permission mode allow. Some modes use an operating-system sandbox and others rely on the agent’s own controls and settings. Automatic review and agents such as Kimi that approve their own actions require explicit consent. **Dangerously bypass permissions** is a separate per-job option.

## Cross-platform checks

GitHub Actions runs the Checks workflow on pushes, pull requests and manual dispatch. Each OS runs the JavaScript suite, Chromium checks, Rust tests, Clippy, a desktop build and a private daemon smoke test. The extra native and digest checks use Unix shell fixtures on Linux and macOS. The workflow does not publish releases.

## Hacking on it

`npm test` and `npm run check` cover the basics. To run the browser checks locally, run `npm ci`, `npx playwright install chromium`, then `npm run test:browser`. The release version lives in `package.json`. Use the same version for the GitHub release tag and publish installers as GitHub release assets with SHA-256 digests. The technical notes are in [AGENTS.md](AGENTS.md): code layout, how to add a new agent, permission modes and the full test list. They're written for coding agents, but humans are welcome too.
