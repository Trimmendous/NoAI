# Launch limits

The daemon checks chats, scheduled jobs and retries before starting their agent process. By default, one local-server run can execute at a time. To configure limits, place an array of pools in `admission-pools.json` in the Noai data directory. The daemon reads this file at startup. A custom file replaces the defaults, so include the local pool if you want to keep it.

```json
[
  {"name":"Local server","harnesses":["ollama"],"concurrency":1},
  {"name":"Shared subscription","harnesses":["codex","opencode"],"concurrency":2},
  {"name":"Selected model","harnesses":["codex"],"model":"example-model","spacingSeconds":10}
]
```

Use the shared subscription example only if those agents draw from the same account. Pool membership is configured explicitly. Omit the model to match every model, including the provider default. A named model matches the exact model selected for the run. Each matching pool must have capacity and satisfy its launch interval. Spacing is measured between admissions. It does not measure requests made inside a running agent.

Among eligible runs, chats go first. After three consecutive chat admissions, the oldest eligible job or retry gets the next turn. Use `noai queue` to inspect active runs, their selected agents and models, and their current wait reasons. A null model means the run requested the agent’s default. Spacing waits show the local date and time the launch interval ends. This time also appears in the chat or job event and stays meaningful when read later. A busy pool has no known completion time.

The daemon saves launch times for pools with spacing enabled in `admission-launches.json` before granting admission. Use a unique, stable name for each pool so its spacing survives a restart. The daemon calculates remaining spacing from elapsed wall time at startup and uses a monotonic clock while running. If saving fails, the affected run stays queued and retries the save after five seconds. Runs that do not need a spacing write can still launch. Once a scheduled first launch enters admission, the daemon saves its prepared request, including the selected model, session and worktree. On restart it requeues that run under its original ID and rechecks its holds and any previously verified identity. Immediately before spawning the child it removes the saved request. A restart after that decision, or during earlier job preparation, leaves the occurrence for review. For each concurrency pool, the daemon locks a numbered slot under its data directory. On Unix the launched agent inherits the slot descriptor. After a daemon restart, new launches wait for capacity while a surviving process holds that descriptor. The operating system releases the slot when its last holder closes it. This depends on the agent retaining inherited descriptors. Windows currently holds slots only in the daemon. Keep pool names stable across restarts. When an interactive chat first waits, the daemon saves its request and any verified account in the resume journal. On restart it restores the same chat ticket and checks admission again. It clears the saved request before spawning the agent or acknowledging cancellation.

## Ollama and Qwen

The shared queue controls launches from Noai. For settings shared by clients of an Ollama server, configure the server and the model it serves.

A Qwen Modelfile can use `FROM` with an installed model tag, `PARAMETER num_ctx 8192` for the context window and `PARAMETER num_predict 512` for the maximum generated tokens per response. These are example model defaults. Clients can override supported options per request. Noai discovers the resulting tag from Ollama and sends its selected model without overriding those defaults. [Ollama Modelfile reference](https://docs.ollama.com/modelfile)

The server uses `OLLAMA_NUM_PARALLEL` for concurrent requests per model, `OLLAMA_MAX_LOADED_MODELS` for resident models, and `OLLAMA_MAX_QUEUE` for pending requests before overload. None measures tokens consumed across a rolling time window. Enforcing that quota across clients would require a separately authorized gateway through which every relevant request passes. Earlier Noai practice settings are ignored and their file is preserved. [Ollama server FAQ](https://docs.ollama.com/faq)

When Ollama reports that its pending request queue is full, Noai shows a capacity error. The server supplies no reset time. An initial rejection leaves the account light and the chat’s existing session alone.

When a harness reports that generation reached its output limit, the chat keeps the warning beside the reply. During compaction, a provider-truncated summary or a summary longer than the 60,000-character handoff limit keeps the original session available for the next message.

## Account checks while waiting

If Noai verified an account for automatic resume before a run entered the queue, it checks the identity again after the wait and before starting the agent. An account change or failed verification ends the attempt with a review message. A budget hold shows the reset time when the provider supplies a future reset. Otherwise, the job shows when Noai will check usage again.

Automatic retries of scheduled jobs also check the current usage reserve before they re-enter the launch queue. A reserve hold preserves the retry attempt. Chat and job notices identify the reserve and show when Noai will check again. The continuation prompt keeps the original interruption reason even if a reserve delayed the retry and the daemon restarted. Noai reads the selected agent’s usage and reuses that reading for up to two minutes.

Before a scheduled first launch or automatic retry, Noai checks for a provider-reported exhausted window even when a cached reserve reading leaves room to run. A future reset takes precedence over that reading.

Scheduled jobs and their retries recheck the configured reserve while waiting for admission. During a capacity wait they also check for a newly reported exhausted window, including when no reserve is configured. After a clear reading, each waiting run checks again in two minutes. A reported reset holds the run through the reset grace period even if the reserve changes. A held job yields its queue position and can rejoin when the hold expires or the reserve changes.

A job retried in an existing provider session keeps its session ID when off hours, a usage reserve or the agent’s Go/Wait/Stop setting delays the launch. The job journal preserves that ID across daemon restarts during the hold.

A timed failure that explicitly reports “quota on this model” holds jobs using the selected model for that agent. Antigravity also scopes a timed wait when its error names the selected model as out of quota. Other named models remain eligible. When the run requested the provider default, Noai cannot identify a model from that message and retains the agent-wide wait. Manual Go clears both kinds of wait.

## Automatic retry timing

When several automatic retries for the same agent and verified account would become due together, Noai leaves ten seconds between their scheduled times. An early retry request can recheck connectivity or a changed reserve. A provider reset keeps its scheduled deadline. A successful overlapping run leaves a timed Wait in place until the reset. Pressing Go still releases the light manually. Noai applies retry spacing after the reset grace period or connection backoff and saves the resulting time in the resume journal. If the daemon restarts while an automatic retry is waiting for admission, the retry re-enters the queue with its saved session and attempt count. The daemon records the launch decision before spawning the child. A restart after that decision requires review. The queue still checks capacity at launch. After sleep or downtime, the oldest due retry for each agent and verified account can rejoin the launch queue immediately. It saves revised times for the remaining retries, keeping them at least ten seconds apart.
