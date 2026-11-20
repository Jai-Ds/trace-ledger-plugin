---
description: Cost and step report for the current session, in USD and INR (Trace Ledger)
allowed-tools: Bash(node:*)
---
Run this command and read its output:

`node ~/.trace-ledger/app/summarize.mjs --latest --inr`

Then explain the result in plain words, in at most 10 short lines:

1. Total estimated cost in USD and INR (with the exchange rate and its date), and Claude Code's last recorded figure if shown (it can lag behind the latest calls).
2. The three biggest cost drivers (for example re-reading a long conversation, cache rebuilds after pauses, large tool results, helpers).
3. Which tools were used most and whether any failed.
4. One concrete thing that would make the next session cheaper.

End with: "Full step-by-step view: run /trace-ledger:open, or open http://localhost:4321".
