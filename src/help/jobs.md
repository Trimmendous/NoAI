# Jobs

A job is work you hand to an agent: **now**, **at a set time**, or **repeating** (every few hours, every day…). Jobs are run by Noai's background service, so they keep going when the window is closed.

## Creating a job

Open **Jobs → New job** and give it a title, what to do, an agent, and a folder.

- **Automatically resume** waits through a temporary usage limit or connection failure, then resumes the saved session when possible.
- **Job permissions** shows what the selected agent may do while unattended. Automatic review and Kimi print mode require explicit approval for each job. Review older jobs that use these modes before retrying them.

## The Jobs page

Across the top: anything that **needs you**, what's **running now**, and results you haven't read. Below is the coming week, one row per job:

- **Repeats** (round, violet) and **One time** (square, teal) are separate. A wide band means the same runs every day; a single pad is one run at that time. **Later** shows the date of anything past this week.
- **Finished** is its own tab: jobs that are over, newest first.
- **Used so far** is what a job has cost, with its tokens underneath. A repeating job adds up every run. **≈** means the cost is estimated from its tokens at API list prices; on a subscription you don't pay it. Point at it for details.
- Every section shows 20 jobs at a time, with page arrows underneath when there are more.
- The tabs under the title show one kind of job; **Current** is everything that hasn't ended. Point at a row for quick actions like Pause, Stop run and Cancel job.
- **Try again** on a failed job runs it once more in about a minute. A repeating job keeps its usual times.

## While it runs and after

Open a job to see every run, numbered, newest first. Click a run to read its conversation.

- **Pause / Resume**: a paused job shows a grey band across its week, with **Resume** on the end. The **Paused** tab lists only those. Resuming skips any missed runs.
- **Stop run**: asks the agent to stop, like Ctrl+C in a terminal, so it can wrap up. It may take a moment, and some agents may carry on.
- **Force stop**: ends the agent and its commands right away. Use it when Stop run doesn't work; a file it was writing may be left half finished. On Windows this is the only way to stop a run.
- **Cancel job**: ends the whole job, including later runs. Stopping a run doesn't: a repeating job runs again at its next time.
- **Edit**: change the prompt, agent, model, schedule or permissions. A run in progress finishes with the old settings.
- **Retry** a failed run, or **Run again** a finished one-off job.

## Off hours

A job marked **Only run in off hours** waits for your off hours (Settings → Automation → Off hours), and a run still going when they end stops and picks up again, in the same session, the next time they start. Off hours are one window every day, like 22:00 to 07:00, unless you turn on **Different hours per day**: then choose the days and give each its own times, or make it all day. Hours past midnight carry into the next morning, so Friday 22:00 to 07:00 includes early Saturday. **US federal holidays** makes each federal holiday off hours all day, along with the weekday it's observed on when it falls on a weekend.

## Instructions for every job

**Settings → Job instructions** adds text to the start of every run, for example "Never push to main". There's one box for repeating jobs and one for one-time jobs.

## SUMMARY.md log

Repeating jobs keep a log in **SUMMARY.md** in the folder they work in. Each run adds a row to a table (run number, date, and what was done in plain words), then a short section with a few more details. Open any run to read it at the top. Turn it off in **Settings → Job instructions**.
