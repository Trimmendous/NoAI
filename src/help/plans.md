# Plans, limits and notifications

## Your plans

The **Dashboard** shows each subscription Noai can read (Claude Code, Codex…) with its usage limits:

- **The bar** is how much of the limit is used; it turns orange, then red, as it fills.
- **The dark marker** is how far through the window you are. A bar past the marker means you're using it faster than time is passing.
- **Resets in…** counts down live. Once a window resets it shows **0%** until you use the agent again.

**Accounts** has the full detail.

## Your own limits

On **Accounts**, right-click an agent's card (or use its **⋯** menu) and choose **Set limits…** to cap how much it uses. This works for any agent, including local ones like Ollama that have no plan of their own.

- **Tokens, requests, or both.** A request is one model reply.
- **All models or one.** Type part of a name: "llama" covers `llama3:8b`.
- **When it resets.** Every 5 hours, day, week, 30 days, or a number of hours you choose, starting from the next reset you pick. Add several limits to have, say, a 5-hour limit and a weekly one.
- **Reset now** starts a fresh window straight away.
- **Count token types differently.** Each token is multiplied by its weight: set cached input to 0.1 or output to 4 to match how your provider bills them.

Usage is counted from the agent's history on this computer, so chats, jobs and the agent's own app all count. Your limits show as bars on the card. When one is used up, scheduled jobs wait for it to reset; chats still run but tell you. Jobs with no model chosen aren't held by a limit set for one model.

## What your use costs

The Dashboard's **Cost** shows what your agents' use would cost at API list prices, next to the tokens. Where an agent reports what a request cost, that amount is used; otherwise it's estimated from the tokens it reported: fresh input, cached input, input written to the cache and output, each at its own price, with long-context rates for very large requests. Models on this computer (Ollama and the like) are free. Estimates are marked ≈.

**Where the money goes** on the Dashboard splits that cost into fresh input, cache reads, cache writes and output, with its own harness and model choice (costs an agent reported itself can't be split, so they show as one part). Hover a slice or a row for its amount.

Insights shows the same estimate: a Cost tile, its own *Where the money goes* chart, cost by agent and by model, and a Cost column for each session and job. The Sessions list has a Cost column after Tokens (sortable, or choose *Highest cost*), and a session or job page shows its cost too.

On a subscription (Claude Pro or Max, ChatGPT, a Gemini sign-in) you don't pay these amounts: they show what the same use would cost on the API, which is a good way to see how much a plan is worth to you.

Prices come from [LiteLLM's public price list](https://github.com/BerriAI/litellm), the same one ccusage uses. A copy comes with Noai, so estimates work offline, and Noai downloads a fresh one once a day when it's online. Nothing about you or your use is sent. A model that isn't on the list shows *No price*.

## Usage budget

**Settings → Automation → Usage budget** keeps part of each limit for you. With "keep 30%", scheduled jobs only start while every limit of their agent is under 70% used; otherwise they wait for the reset. Running jobs are never stopped.

## Notifications

Noai tells you, through your system's notifications, when a job finishes, needs you, waits for a reset, or is held by your budget. Each can be turned off in **Settings → Notifications**, and clicking one opens the chat or job it's about.

**Send test** there checks they reach you. On macOS it also tells you if notifications are turned off for Noai, or set to collect in Notification Center without a banner, and **Open system settings** takes you straight to Noai's notification settings.

## Sleep

Your computer stays awake while a job runs. **Wake the computer for scheduled jobs** (Settings → Automation) also wakes it a minute before the next job; on macOS and Linux this asks for your password once.
