# Implement Noai model throttling

This job adds shared launch limits so chats and background jobs can take turns and explain why they are waiting.

## Runs at a glance

| Run | Date | What was done |
| --- | --- | --- |
| #1 | 2026-12-09 22:14 | Chats and jobs now share a line when a model or account is busy. A test with a fake agent confirmed that cancelling a waiting chat skips it and frees the next turn when the busy chat stops. |
| #2 | 2026-12-10 03:14 | Restarting Noai now preserves the wait between launches for the same model or account. A test restarted a separate copy of Noai and confirmed the next chat waited. |
| #3 | 2026-12-10 08:14 | Removed the practice limits for Ollama and verified that old settings stay intact. The queue now gives a more accurate wait when several limits apply. |
| #4 | 2026-12-10 13:14 | Automatic retries for the same agent account now get separate start times. A lost connection now uses its own retry delay without an extra minute of waiting. |
| #5 | 2026-12-10 18:14 | Noai now checks that a previously verified account still matches before starting a run that waited in line. Jobs held by a usage reserve also say when Noai will check again if the provider gives no reset time. |
| #6 | 2026-12-10 23:14 | A retry now remembers its conversation when a job must wait again. An isolated test also showed that a waiting job gets a turn during a burst of chats. |
| #7 | 2026-12-11 04:14 | A scheduled job now checks how much usage you want to keep before it retries. A test confirmed it can wait without losing a try, then continue its original work. |
| #8 | 2026-12-11 09:14 | Changing the usage reserve now reaches jobs already waiting in line. A test held a waiting job and let it rejoin when the reserve was lifted. |
| #9 | 2026-12-11 14:14 | A chat or job waiting between launches now shows the date and time it becomes eligible. An isolated test checked that the queue and chat history agree after a restart. |
| #10 | 2026-12-11 19:14 | The queue now shows which agent and model each run requested. Chat history also shows when Noai requests a retry, even if the agent still has to wait. |
| #11 | 2026-12-12 00:14 | An automatic retry waiting in line can now survive a Noai restart. A test confirmed it continued the same conversation and work folder exactly once. |
| #12 | 2026-12-12 05:14 | After sleep or downtime, overdue retries for one account now take turns. A separate account can retry immediately. |
| #15 | 2026-12-12 20:14 | A retry keeps its provider reset time. When a usage reserve delays recovery from a lost connection, Noai remembers why the job stopped and shows when it will check again. |
| #16 | 2026-12-13 01:14 | A job waiting for a busy model now notices when its provider reports that usage is exhausted. An isolated test confirmed the job keeps waiting when capacity opens and the reserve changes. |
| #17 | 2026-12-13 06:14 | A scheduled job now waits for a newly reported provider reset even when an earlier reading says there is room to run. A test confirmed the agent stayed idle and the job saved the correct retry time. |
| #20 | 2026-12-13 21:14 | Noai now explains when the Ollama server’s queue is full. When several runs report limits at once, Noai keeps the latest reset time. |
| #21 | 2026-12-14 02:14 | When Noai cannot save a launch time, other work can still start. A test confirmed the waiting run started once after saving worked again. |
| #22 | 2026-12-14 07:14 | Scheduled jobs waiting to start can now survive a Noai restart. A test restarted Noai twice and confirmed the same job waited for its limit to clear and ran once. |
| #23 | 2026-12-14 12:14 | When a chat summary gets cut short or is too long to carry forward, Noai now keeps the original session. A Qwen test confirmed that hitting the reply length limit leaves the chat free to continue. |
| #24 | 2026-12-14 17:17 | After a forced restart, Noai waited for a surviving test agent to finish before starting the next run on the same model. |
| #26 | 2026-12-15 03:14 | A chat waiting for a busy model now keeps its place in the system after Noai restarts. It waits for the model to become available and continues with its saved request. |
| #27 | 2026-12-15 08:14 | A successful chat now leaves a provider’s reset time in place, so background jobs wait until the promised time. |
| #28 | 2026-12-15 13:14 | When a provider reports a timed quota for the chosen model, jobs using another model can keep running. An isolated test checked both jobs. |
| #29 | 2026-12-15 18:14 | When Antigravity names the selected model in a timed quota error, other models can keep running. Tests also checked that Qwen keeps its server settings. |

## Run details

### Run #1 · 2026-12-09 22:14

- Added the daemon queue in `admission.rs` and `engine.rs`. After three chat admissions, an eligible waiting job gets the next turn. Local-server runs default to one at a time.
- Documented explicit account and model pools in `docs/admission.md`. The chat indicator and `noai queue` show wait reasons. Added context headroom guidance and a notice for Claude output truncation.
- The Rust suite passed 173 tests and JavaScript passed 110. Clippy, frontend checks, the desktop debug build, and isolated admission, native and digest smoke checks passed. No paid calls were used.
- Added a browser fixture for the queue indicator. Chromium could not start because the sandbox denied macOS Mach port registration. This fixture still needs a browser-capable run.
- **First incomplete milestone:** recover queued work and launch spacing safely across daemon restart, including reconciliation with any surviving child process. Existing restart tests cover the resume journal, not admission leases.
- Remaining work includes provider-scoped cooldowns, retry staggering, reserve and account revalidation at delayed launch, opt-in fallback handoffs, and end-to-end timing and failure coverage. The recurrence stays scheduled.

### Run #2 · 2026-12-10 03:14

- Updated `admission.rs` to save launch times before granting a spaced launch. Pool names identify the saved times and must be unique, as documented in `docs/admission.md`.
- Added a cross-agent shared-account restart test and extended `test/admission-smoke.mjs` to restart an isolated daemon and cancel a chat still waiting for spacing.
- Passed 174 Rust tests, 110 JavaScript tests, Clippy, frontend checks and builds, and the admission, native and digest smoke tests. The native regression suite needed a writable temporary home with a canonical path.
- Chromium again failed to register its macOS Mach port in the sandbox. Browser assertions remain unverified.
- **First incomplete milestone:** recover waiting tickets and reconcile active concurrency leases with surviving child processes after restart. The remaining cooldown, retry, reserve and fallback work from run #1 is still open. The recurrence remains scheduled.

### Run #3 · 2026-12-10 08:14

- Removed the Ollama practice controls, counters and launch checks. The isolated Qwen fixture in `test/admission-smoke.mjs` verified that an exhausted saved quota allowed a chat, kept the chosen model and left the settings file intact.
- Documented Ollama’s generation, context and server settings in `docs/admission.md`, including the separate gateway option for rolling quotas. No live service was changed.
- Updated `admission.rs` to report unknown timing while capacity is full and the longest applicable wait when only launch spacing remains.
- Passed 176 Rust tests, 111 JavaScript tests, Clippy, frontend checks and builds, and the admission, native and digest smoke tests. Seven Rust tests were ignored and one JavaScript test was skipped.
- Browser checks remain unverified. Playwright’s bundled browser was unavailable, and installed Chrome aborted before opening a page.
- **First incomplete milestone:** recover waiting tickets and reconcile active leases with surviving processes after restart. Provider-scoped cooldowns, staggered retries, delayed-launch reserve checks and opt-in fallbacks remain open. The recurrence stays scheduled.

### Run #4 · 2026-12-10 13:14

- Updated `scheduler.rs` to space automatic retry times ten seconds apart for the same agent and verified account. Tested new retries, later resets, independent accounts and saved times across restart.
- Fixed connection backoff in `engine.rs`. The native fixture verified the two-minute first delay and safe continuation after restart. Overdue retries after sleep can still become eligible together.
- Passed 177 Rust tests and 111 JavaScript tests, Clippy, frontend checks, both builds and the native, admission and digest fixtures. The isolated Ollama fixture verified that legacy settings stayed intact. Seven Rust tests were ignored and one JavaScript test was skipped.
- Browser checks remain unverified. The bundled browser was missing and installed Chrome aborted before opening a page.
- **First incomplete milestone:** recover queued tickets and reconcile active leases with surviving processes after restart. Provider-scoped cooldowns, reserve and identity checks after queue delays, and opt-in fallback handoffs remain open. The recurrence stays scheduled.

### Run #5 · 2026-12-10 18:14

- Updated `engine.rs` and `docs/admission.md` with the delayed account check and clearer timing for usage reserves.
- The admission fixture changed the signed-in account while a chat waited. The chat stopped before launch and the next chat ran. The Qwen fixture preserved its selected model and old settings.
- Passed 177 Rust tests, 111 JavaScript tests, Clippy, frontend checks, both builds and all three native smoke fixtures. Seven Rust tests were ignored and one JavaScript test was skipped.
- Browser assertions remain unverified. Installed Chrome aborted, and macOS denied the downloaded Playwright browser permission to register its Mach port.
- **First incomplete milestone:** recover queue tickets and reconcile leases with surviving processes after restart. Provider-scoped cooldowns, delayed reserve checks and opt-in fallback handoffs remain open. The recurrence stays scheduled.

### Run #6 · 2026-12-10 23:14

- Fixed pre-launch deferrals in `scheduled_tasks.rs` and `engine.rs`. A retry retains its session across a hold and restart, and a stale hold leaves earlier run history intact.
- Extended `test/admission-smoke.mjs`. A job got the fourth launch during a burst of chats. A fake Ollama found the Qwen manifest, honored the selected tag, and finished a length-limited reply with a notice. Saved practice settings stayed intact.
- Rust and JavaScript checks, Clippy, frontend and desktop builds, and the admission and digest fixtures passed. The native regression passed on a fresh run after a transient socket read error.
- Browser assertions remain unverified. The bundled browser was missing and installed Chrome aborted during startup.
- **First incomplete milestone:** recover queued tickets and reconcile active leases with surviving processes after restart. Provider-scoped cooldowns, delayed reserve checks and opt-in fallback handoffs remain open. The recurrence stays scheduled.

### Run #7 · 2026-12-11 04:14

- Updated `engine.rs` so scheduled retries check the current reserve before entering the queue. Reserve checks read only the selected agent’s usage. Documented the timing in `docs/admission.md`.
- The native fixture held a retry at 85% usage with a 20% reserve. Its attempt count stayed the same, and it finished in its existing worktree after the reserve was lifted.
- Passed 188 Rust and 118 JavaScript tests, Clippy, frontend checks, both builds and the digest fixture. Eight Rust tests were ignored and one JavaScript test was skipped.
- The admission fixture passed on retry after a transient socket read failure. It verified Qwen discovery, output truncation and preservation of legacy settings. Browser assertions remain unverified because installed Chrome aborted and macOS denied bundled Chromium’s Mach port.
- **First incomplete milestone:** recover queued tickets and reconcile active leases with surviving children after restart. Provider-scoped cooldowns, reserve revalidation after queue waits, opt-in fallbacks and context headroom guidance remain open. The recurrence stays scheduled.

### Run #8 · 2026-12-11 09:14

- Updated `engine.rs` and `docs/admission.md` so a waiting scheduled job or retry yields its place when the usage reserve applies.
- The admission fixture applied a 20% reserve at 85% reported usage while a job waited, removed the reserve and verified launch order. The same fixture verified Qwen discovery, length-limit reporting and preservation of saved practice settings.
- Passed 188 Rust and 118 JavaScript tests, Clippy, both builds and all three daemon fixtures. The admission fixture passed on retry after a socket read error. Eight Rust tests were ignored and one JavaScript test was skipped.
- Browser assertions remain unverified. macOS denied the cached Playwright Chromium permission to register its Mach port.
- **First incomplete milestone:** recover waiting tickets and reconcile active leases with surviving processes after restart. Provider-scoped cooldowns and opt-in fallback handoffs also remain open. The recurrence stays scheduled.

### Run #9 · 2026-12-11 14:14

- Updated `admission.rs`, `engine.rs` and `docs/admission.md` so saved spacing notices keep a meaningful time. Full pools still report an unknown start time.
- Extended `test/admission-smoke.mjs` to compare the active queue with the saved chat event after restart. It passed on retry after a socket read error and verified Qwen discovery, output truncation and preservation of saved practice settings.
- Passed 188 Rust and 118 JavaScript tests, Clippy, frontend checks, both builds and the native and digest fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. The native fixture needed a writable, canonical temporary home.
- Chrome and WebKit both aborted before opening a page. Browser assertions remain unverified.
- **First incomplete milestone:** recover waiting tickets and account for surviving agent processes after restart. Provider-scoped cooldowns and opt-in fallback handoffs also remain open. The recurrence stays scheduled.

### Run #10 · 2026-12-11 19:14

- Added the requested agent and model to the daemon queue listing in `engine.rs`. A reconnected chat uses the agent recorded for its run.
- Updated live and replayed retry notices. A retry request can precede admission, so the notice no longer claims the provider has recovered.
- The isolated admission fixture verified the selected model, fair launches, Qwen discovery, output truncation and preservation of old practice settings.
- Passed 188 Rust and 118 JavaScript tests, Clippy, frontend checks, both builds and the native, admission and digest fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. macOS denied Chromium permission to start, so browser assertions remain unverified.
- **First incomplete milestone:** recover waiting tickets and account for surviving agent processes after restart. Provider-scoped cooldowns and opt-in fallback handoffs also remain open. The recurrence stays scheduled.

### Run #11 · 2026-12-12 00:14

- Updated `scheduler.rs` and `engine.rs` to save whether a retry is still waiting to launch. Restarting during that wait preserves its attempt count. A restart after the launch decision still requires review.
- Extended `test/native-smoke.mjs` to restart an isolated daemon while model spacing held a retry. It launched once in the saved session and finished in the original worktree.
- Passed 188 Rust and 118 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. The Ollama fixture verified Qwen discovery, output truncation and preservation of legacy settings.
- Installed Chrome aborted before opening a page. Browser assertions remain unverified.
- **First incomplete milestone:** recover queued first launches for chats and scheduled jobs and account for surviving agent processes. Provider-scoped cooldowns and opt-in fallback handoffs also remain open. The recurrence stays scheduled.

### Run #12 · 2026-12-12 05:14

- Updated `scheduler.rs` and `docs/admission.md` so overdue retries for the same agent and account rejoin the queue at least ten seconds apart.
- A restart test verified the oldest retry goes first, another account proceeds independently, and revised deadlines survive a restart.
- Passed 189 Rust and 118 JavaScript tests, Clippy, frontend checks, both builds and all three isolated daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. The Qwen fixture preserved the selected model and saved practice settings.
- Chrome aborted before opening a page, so browser assertions remain unverified.
- **First incomplete milestone:** recover queued first launches for chats and scheduled jobs and account for surviving agent processes. Provider-scoped cooldowns and opt-in fallback handoffs remain open. The recurrence stays scheduled.

### Run #15 · 2026-12-12 20:14

- Updated the scheduler so an early retry respects a provider reset. A reserve hold also preserves the original interruption reason across a restart.
- Chat and job notices identify the usage reserve and its next check. Chat history records when a retry was requested.
- The native fixture verified the reset deadline and a connection retry in its original session and worktree. It passed on rerun after a temporary socket read failure.
- The admission and digest fixtures passed. The Qwen fixture verified model discovery, output truncation and preservation of saved practice settings.
- Passed 192 Rust and 124 JavaScript tests, Clippy, frontend checks and both builds. Eight Rust tests were ignored and one JavaScript test was skipped. Browser assertions remain unverified because macOS denied Chromium permission to start.
- **First incomplete milestone:** recover queued first launches and account for surviving agent processes after restart. Provider-scoped cooldowns and opt-in job fallbacks remain open. The recurrence stays scheduled.

### Run #16 · 2026-12-13 01:14

- Updated `engine.rs` and `docs/admission.md` so scheduled runs waiting for capacity check for a provider reset even without a usage reserve.
- The admission fixture verified the reset hold, fair launches, Qwen discovery, output truncation and preservation of saved practice settings.
- Passed 192 Rust and 124 JavaScript tests, Clippy, frontend checks, both builds and all three isolated daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Chrome aborted before either browser fixture reached its assertions. The live services were left alone.
- **First incomplete milestone:** recover queued first launches and reconcile surviving agent processes after restart. Broader provider-scoped cooldowns and opt-in job fallbacks remain open. The recurrence stays scheduled.

### Run #17 · 2026-12-13 06:14

- Updated `engine.rs` so scheduled first launches and retries check the provider reset before the usage reserve. Documented the order in `docs/admission.md`.
- The isolated admission fixture verified the saved deadline at reset plus 60 seconds. It also checked Qwen discovery, length-limit reporting and preservation of saved practice settings.
- Passed 192 Rust and 124 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Chrome aborted before the browser assertions ran. Both live services were left alone.
- **First incomplete milestone:** recover queued first launches and reconcile surviving agent processes after restart. Broader provider-scoped cooldowns and opt-in job fallbacks remain open. The recurrence stays scheduled.

### Run #20 · 2026-12-13 21:14

- Updated the Ollama harness and `docs/admission.md`. A server queue rejection explains when to try again and no longer announces a new chat session.
- The admission fixture verified the error, the Go light, model discovery, output truncation and preservation of saved practice settings. Both live services were left alone.
- Updated `rate_gate.rs` to apply concurrent updates under one lock. A regression test reopened the saved gate and verified the latest of eight simultaneous reset times.
- Passed 193 Rust and 124 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Browser assertions remain unverified. Installed Chrome aborted, and macOS denied Playwright Chromium permission to register its Mach port.
- **First incomplete milestone:** recover queued first launches and reconcile surviving processes after restart. Broader provider-scoped cooldowns and opt-in job fallbacks also remain open. The recurrence stays scheduled.

### Run #21 · 2026-12-14 02:14

- Updated `admission.rs` and `docs/admission.md`. A run that cannot save its launch spacing waits five seconds before trying again and yields its turn.
- Rust and isolated daemon fixtures verified recovery. The Qwen fixture also checked model discovery, length-limit reporting, server capacity and preservation of saved practice settings.
- Isolated the generated workspace in `test/native-smoke.mjs`. All three daemon fixtures passed. The admission fixture needed a rerun after a temporary socket read failure.
- Passed 194 Rust and 124 JavaScript tests, Clippy, frontend checks and both builds. Eight Rust tests were ignored and one JavaScript test was skipped. macOS denied Chromium permission to start, so browser assertions remain unverified.
- **First incomplete milestone:** recover queued first launches and reconcile surviving agent processes after restart. Broader provider cooldowns and opt-in job fallbacks also remain open. The recurrence stays scheduled.

### Run #22 · 2026-12-14 07:14

- Updated `scheduled_tasks.rs` and `engine.rs` to restore queued first launches with their prepared prompt, model, session, working folder and previously verified account. The daemon saves its launch decision before starting the child.
- The admission fixture restarted an isolated daemon twice. The same job stayed held while the provider reported exhaustion and ran exactly once after it cleared. Qwen discovery, server capacity, length reporting and preservation of saved practice settings also passed.
- Passed 194 Rust and 124 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. The admission fixture retried a socket read rejected before dispatch.
- Browser assertions remain unverified. Installed Chrome aborted and macOS denied Playwright Chromium permission to register its Mach port. No live service was changed.
- **First incomplete milestone:** account for agent processes that survive a daemon restart and restore interactive queue tickets safely. Provider-scoped cooldowns and opt-in cross-provider job fallbacks also remain open. The recurrence stays scheduled.

### Run #23 · 2026-12-14 12:14

- Added a provider truncation flag to output-limit notices. The chat keeps the warning, and compaction preserves the session when a summary is incomplete or too long to save.
- The isolated Qwen fixture verified normal discovery, server-owned model options, separate capacity errors and preservation of legacy settings. No live services were changed.
- Passed 194 Rust and 125 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Added browser coverage for continuing in the original session. macOS denied Chromium permission to register its Mach port before assertions ran.
- **First incomplete milestone:** account for agent processes that survive a restart and safely restore interactive queue tickets. Provider-scoped cooldowns and opt-in job fallbacks also remain open. The recurrence stays scheduled.

### Run #24 · 2026-12-14 17:17

- Added per-pool file locks in `admission.rs`. Unix agents inherit them at launch. The restart guarantee depends on the process keeping the descriptor open. Windows holds it only in the daemon.
- The isolated admission fixture killed and restarted its daemon, verified the capacity wait, and observed the next launch after the agent exited. Qwen discovery, server-owned options and preservation of legacy settings also passed.
- Passed 194 Rust and 125 JavaScript tests, Clippy, frontend checks, both builds and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Browser assertions remain unverified. The Playwright executable was missing and installed Chrome aborted at launch. Both live services were left alone.
- **First incomplete milestone:** recover waiting interactive chats safely across restarts. Processes that close inherited descriptors, provider-scoped cooldowns and opt-in job fallbacks also remain open. The recurrence stays scheduled.

### Run #26 · 2026-12-15 03:14

- Updated `engine.rs` and `scheduler.rs` to save waiting chats, restore their selected model and session, and clear the saved request before launch or confirmed cancellation.
- The isolated admission fixture restored a chat through a normal shutdown and recovered another after a forced restart while its model was still busy. Qwen discovery, server-owned options and preservation of saved practice settings passed.
- Passed 194 Rust and 125 JavaScript tests, Clippy, both builds, frontend checks and all three daemon fixtures. Eight Rust tests were ignored and one JavaScript test was skipped.
- Browser assertions remain unverified. Installed Chrome aborted and macOS denied the cached Playwright browser permission to register its Mach port.
- **First incomplete milestone:** apply cooldowns at the scope reported by the provider. Opt-in cross-provider job handoffs and surviving agents that close inherited descriptors also need work. The recurrence stays scheduled.

### Run #27 · 2026-12-15 08:14

- Fixed early release of a timed Wait in `rate_gate.rs` and documented how a successful chat and manual Go affect the wait.
- The daemon fixture in `test/admission-smoke.mjs` checked the exact reset after a successful chat. It also verified Qwen discovery, server-owned options and preservation of legacy settings.
- Passed 194 Rust and 125 JavaScript tests, Clippy, frontend checks, both builds and all three native fixtures. Eight Rust tests were ignored and one JavaScript test was skipped. Rust documentation tests passed on a separate rerun.
- Browser assertions remain unverified. Installed Chrome aborted, and macOS denied the downloaded Playwright browser permission to register its Mach port.
- **First incomplete milestone:** limit cooldowns to the model or account identified by the provider. Opt-in cross-provider handoffs and restart handling for agents that close inherited descriptors also remain open. The recurrence stays scheduled.

### Run #28 · 2026-12-15 13:14

- Updated `engine.rs`, `rate_gate.rs` and `docs/admission.md` for timed failures that explicitly say “quota on this model.” Manual Go clears the model wait, and automatic chat retries now check the gate.
- The admission fixture held the affected job and launched the other model. A Rust test checked restart, expiry and manual controls.
- All three isolated daemon fixtures passed, including Qwen discovery, server-owned options and preservation of saved settings. Neither live service was changed.
- Passed 195 Rust and 125 JavaScript tests, Clippy, frontend checks and both builds. Eight Rust tests were ignored and one JavaScript test was skipped. Chrome aborted and macOS denied Playwright Chromium permission to register its Mach port before browser assertions ran.
- **First incomplete milestone:** apply verified account and structured provider scope to cooldowns. Opt-in cross-provider handoffs and lease recovery for agents that close inherited descriptors also remain open. The recurrence stays scheduled.

### Run #29 · 2026-12-15 18:14

- Updated the Antigravity harness, shared cooldown handling and `docs/admission.md`. A provider message naming the selected model can now hold that model until its reset. Tests covered mismatched model names and account wording.
- All three isolated daemon fixtures passed. The admission fixture checked Qwen discovery, server-owned options, local capacity errors and preservation of saved practice settings.
- Passed frontend checks, 125 JavaScript tests, 195 Rust tests, Clippy and both builds. One JavaScript test was skipped and eight Rust tests were ignored.
- Browser assertions remain unverified because macOS denied Chromium permission to register its Mach port.
- **First incomplete milestone:** carry verified account identity and structured provider scope into cooldown decisions. Opt-in cross-provider handoffs and restart handling for agents that close inherited lease descriptors remain open. The recurrence stays scheduled.
