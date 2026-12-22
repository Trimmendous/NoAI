# Jobs

A job is work you hand to an agent: **now**, **at a set time**, or **repeating** (every few hours, every day…). Jobs are run by Noai's background service, so they keep going when the window is closed.

## Creating a job

Open **Jobs → New job** and give it a title, what to do, an agent, and a folder.

- **Automatically resume** waits through a temporary usage limit or connection failure, then resumes the saved session when possible.
- **Job permissions** shows what the selected agent may do while unattended. Automatic review and Kimi print mode require explicit approval for each job. Review older jobs that use these modes before retrying them.

## While it runs and after

Open a job to see every run, numbered, newest first. Click a run to read its conversation.

- **Pause / Resume**: find paused jobs under **Paused**. Resuming skips any missed runs.
- **Edit**: change the prompt, agent, model, schedule or permissions. A run in progress finishes with the old settings.
- **Retry** a failed run, or **Run again** a finished one-off job.

## Off hours

A job marked **Only run in off hours** waits for your off hours (Settings → Automation → Off hours), and a run still going when they end stops and picks up again, in the same session, the next time they start. Off hours are one window every day, like 22:00 to 07:00, unless you turn on **Different hours per day**: then choose the days and give each its own times, or make it all day. Hours past midnight carry into the next morning, so Friday 22:00 to 07:00 includes early Saturday. **US federal holidays** makes each federal holiday off hours all day, along with the weekday it's observed on when it falls on a weekend.

## Instructions for every job

**Settings → Job instructions** adds text to the start of every run, for example "Never push to main". There's one box for repeating jobs and one for one-time jobs.

## SUMMARY.md log

Repeating jobs keep a log in **SUMMARY.md** in the folder they work in. Each run adds a row to a table (run number, date, and what was done in plain words), then a short section with a few more details. Open any run to read it at the top. Turn it off in **Settings → Job instructions**.
