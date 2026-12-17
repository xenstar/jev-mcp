---
description: Run Second Judge verification or gate before giving a final answer
argument-hint: "[TASK-ID or scope]"
---

Run the Second Judge completion check for the current work. Do not answer with claims, test results, or "done" until this finishes.

1. Collect the final change: `git status --short`, `git diff` (and the full content of new files). Use the scope in `$ARGUMENTS` if given.
2. Collect the real test/check output you ran. Do not invent or paraphrase results; include the actual command output.
3. Write the completion claims as a short list, each with the evidence it relies on.
4. Call `secondjudge_gate` when a patch/change exists (request, diff/files, claims, tests, evidence). Call `secondjudge_verify` when there are only claims and no patch.
5. If the result is not auto-accept/accepted: list every unresolved item, fix what you can and re-run once, otherwise stop and report what remains unresolved. Never silently convert review/escalate/unsupported/low confidence into success.
6. If a Backlog task ID is in scope and the gate is accepted: append the receipt to the task notes, check only proven AC/DoD items, add `--final-summary`, then mark it Done. Otherwise leave the task In Progress.
   `backlog task edit <ID> --append-notes "🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)"`
7. End your answer with the receipt line:
   `🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)`
