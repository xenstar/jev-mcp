---
description: Gate and finish a Backlog.md task through Second Judge
argument-hint: "<TASK-ID>"
---

Finish Backlog task `$ARGUMENTS` only through the Second Judge completion gate.

1. `backlog task view $ARGUMENTS --plain`; identify evidence for every acceptance criterion and Definition of Done item.
2. Run the real tests/checks for the change. Collect `git diff` (or the relevant change) and the actual test output.
3. List completion claims (one per AC/DoD item) and the evidence for each.
4. Call `secondjudge_gate` with request, diff/files, claims, tests, evidence and the task's DoD wording. Include the DoD item: "secondjudge_gate returned auto accept on the final diff, test output, and claims; receipt recorded in notes."
5. If the gate is NOT auto-accept/accepted: do not mark Done. Leave the task In Progress and report every unresolved item and what would resolve it.
6. If accepted:
   - `backlog task edit $ARGUMENTS --append-notes "🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)"`
   - check only proven items with `--check-ac N` / `--check-dod N`
   - add `--final-summary "..."` and the changed file list
   - With Enhanced Verification enabled, run `evidence run` from the reviewed Git root using the configured private task directory and uppercase task ID after recording notes. Require exit 0. Leave the task open on checks-only, review, or errors.
   - `backlog task edit $ARGUMENTS -s Done` (standalone command from the board root; the hook verifies the signed approval in enhanced mode)
7. End your answer with `🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)`.
