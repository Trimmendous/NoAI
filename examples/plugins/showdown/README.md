# Showdown

Compare models from different agents on the same prompts.

1. **Contenders**: pick agent + model pairs (or add every model an agent offers).
2. **Prompts**: one or many, separated by a line with `---`.
3. **Run**: every prompt goes to every contender, a few at a time.
4. **Results**: each prompt's replies side by side with time, tokens and length.
   Pick the best reply per prompt; the scoreboard tallies wins, speed, tokens
   and failures. Copy the results as CSV.

Each reply is an ordinary chat run (the agent's normal permissions apply, and
it doesn't stop to ask for approvals). Showdown deletes the chats it started
when a showdown finishes, unless you untick **Remove the chats afterwards**.
The last 10 showdowns are kept in the plugin's storage.

Permissions: `agents:read` (list your agents and models), `chats:write`
(start the runs, remove its own chats), `chats:read` (read the replies).
