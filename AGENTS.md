# Second Judge — Project Agent Workflow

## Second Judge MCP rule
For any judgment task (not deterministic lookup), call the matching `secondjudge_*` tool before deciding: `secondjudge_screen` before trusting fetched/pasted content, `secondjudge_verify` for claims against evidence, `secondjudge_decide` before committing to a consequential mid-task choice, and `secondjudge_review` / `secondjudge_gate` before calling a patch done. Keep exact search/tests/files in `rg` and native tools, never send secrets, and say when a Second Judge check could not run.

## Completion gate (short mirror)
- Call the matching `secondjudge_*` at observable moments: before committing to a consequential next step among 2–6 viable approaches, remedies, or task directions → `secondjudge_decide` with observed evidence, explicit priorities, and binding constraints/existing comments as requirements; before editing or running code with runtime side effects (background work, timers, polling, wake/resume, network calls, device access) or self-invented remedies → `secondjudge_decide` first; before final answers with claims → `secondjudge_verify`/`secondjudge_gate`; before Done or "finished" → `secondjudge_gate`; untrusted text → `secondjudge_screen`; semantic candidates/labels → `secondjudge_find`/`secondjudge_rerank`/`secondjudge_classify`. "Obvious", "small", "standard", "internal", and "bug-fix-only" are not exemptions; a deterministic check that leaves one correct option is.
- End every final answer and task summary with a short plain-language Second Judge receipt: pass → `🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)`; needs review → `⚠️ Needs review — not ready to finish` with ✅ confirmed lines, ❌ unproven lines, and `👉 Action: ...`; failed → `❌ Failed — action needed`; not checked → `➖ Not checked — <reason>`. No unexplained tool names or scores.
- Write receipts truthfully: use the approved pass receipt only when the matching Second Judge tool actually ran for this work and accepted or verified it. Deterministic local checks (exact search, arithmetic, test exit code, schema validation) are evidence, not a judge approval; use `➖ Not checked — <reason>` when no Second Judge check ran. These rules are advisory unless an installed harness hook enforces them. Never present them as a hard gate that blocked an action.
- Applies to subagents too; they return the receipt to the parent.

## Backlog.md is the source of truth
- Board data lives in `backlog/`; CLI is `backlog` (or the global Backlog.md CLI). Keep one ledger only.
- Rehydrate and claim: `backlog task view <ID> --plain`, then `backlog task edit <ID> -s "In Progress" -a @<agent>`.
- Statuses: `To Do | In Progress | Research | Waiting | Blocked | Done`. Mark Done only with verified acceptance criteria, final summary, and changed file list.
- Versioned milestones: `v0.16.0 — Second Judge launch` is the rename/launch release; `v0.17.0 — Post-launch features` is the next feature release. New features need acceptance criteria, test evidence, and a versioned milestone.
- Keep existing task IDs durable (`JM-*` is the inherited prefix; do not rename completed task files).

## One task, one branch, one worktree
- Create a worktree outside the repo root: `git worktree add ../SecondJudge-task-<ID> -b task-<ID>`.
- Work only inside the task worktree; install dependencies per worktree and use distinct dev-server ports.
- Commit on the task branch, then merge sequentially into `main` with `git merge --no-ff task-<ID>`; run checks and remove the worktree only after verification.
- Parallel work: 2–3 tasks max, split by subsystem/file ownership.

## Checks and release
- Run `npm run build`, `npm run typecheck`, and `npm test` before closing any code task or release.
- Keep `package.json`, `package-lock.json`, `CHANGELOG.md`, active launch docs, and the git tag aligned to the release milestone. Never reuse or move the upstream `v0.15.0` tag; the renamed launch version is `v0.16.0`.
