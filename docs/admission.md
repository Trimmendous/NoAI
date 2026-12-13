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

The daemon saves launch times for pools with spacing enabled in `admission-launches.json` before granting admission. Use a unique, stable name for each pool so its spacing survives a restart. The daemon calculates remaining spacing from elapsed wall time at startup and uses a monotonic clock while running. Queue tickets and active concurrency leases still belong to the running process.

## Ollama and Qwen

The shared queue controls launches from Noai. For settings shared by clients of an Ollama server, configure the server and the model it serves.

A Qwen Modelfile can use `FROM` with an installed model tag, `PARAMETER num_ctx 8192` for the context window and `PARAMETER num_predict 512` for the maximum generated tokens per response. These are example model defaults. Clients can override supported options per request. Noai discovers the resulting tag from Ollama and sends its selected model without overriding those defaults. [Ollama Modelfile reference](https://docs.ollama.com/modelfile)

The server uses `OLLAMA_NUM_PARALLEL` for concurrent requests per model, `OLLAMA_MAX_LOADED_MODELS` for resident models, and `OLLAMA_MAX_QUEUE` for pending requests before overload. None measures tokens consumed across a rolling time window. Enforcing that quota across clients would require a separately authorized gateway through which every relevant request passes. Earlier Noai practice settings are ignored and their file is preserved. [Ollama server FAQ](https://docs.ollama.com/faq)

## Account checks while waiting

If Noai verified an account for automatic resume before a run entered the queue, it checks the identity again after the wait and before starting the agent. An account change or failed verification ends the attempt with a review message. A budget hold shows the reset time when the provider supplies a future reset. Otherwise, the job shows when Noai will check usage again.

Automatic retries of scheduled jobs also check the current usage reserve before they re-enter the launch queue. A reserve hold preserves the retry attempt. Noai reads the selected agent’s usage and reuses that reading for up to two minutes.

Scheduled jobs and their retries recheck the configured reserve while waiting for admission. A held job yields its queue position and can rejoin when the hold expires or the reserve changes.

A job retried in an existing provider session keeps its session ID when off hours, a usage reserve or the agent’s Go/Wait/Stop setting delays the launch. The job journal preserves that ID across daemon restarts during the hold.

## Automatic retry timing

When several automatic retries for the same agent and verified account would become due together, Noai leaves ten seconds between their scheduled times. It applies this spacing after the reset grace period or connection backoff and saves the resulting time in the resume journal. If the daemon restarts while an automatic retry is waiting for admission, the retry re-enters the queue with its saved session and attempt count. The daemon records the launch decision before spawning the child. A restart after that decision requires review. The queue still checks capacity at launch. After sleep or downtime, the oldest due retry for each agent and verified account can rejoin the launch queue immediately. It saves revised times for the remaining retries, keeping them at least ten seconds apart.
