# OpenCode Second Judge hooks: pre-edit reminder and completion gate

Optional OpenCode plugin + commands that surface Second Judge earlier at decision time and make its completion gate harder to skip. Works with **OpenCode 2.x** (via the `setup(ctx)` plugin API) and keeps the legacy 1.x `server` export.

## What it does

- `secondjudge-gate.js` (plugin, copy to `~/.config/opencode/plugins/`):
  - Injects one concise, **advisory pre-decision reminder** through the system/context hook before the first tool call of each user turn, even when nothing is dirty yet. It points consequential mid-task choices to `secondjudge_decide` (and notes the OpenCode Code Mode path `tools.secondjudge.secondjudge_decide`) and explicitly exempts routine or deterministic work. That prompt runs through `experimental.chat.system.transform` on 1.x and `ctx.session.hook("context")` on 2.x.
  - Suppresses the early reminder for the rest of the turn after OpenCode completes a tool whose name ends in `secondjudge_decide`. Other `secondjudge_*` calls do not satisfy the decision checkpoint. A `session.idle` event resets the turn state so the next user turn is prompted again; deleting the session discards it.
  - After `backlog init`, injects the default DoD gate item into the new project's `backlog/config.yml` (`definition_of_done`):
    `secondjudge_gate returned auto accept on the final diff, test output, and claims; receipt recorded in notes.`
  - Blocks `backlog task edit <ID> -s Done` unless the task file contains an accepted receipt line (e.g. `🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)`, the earlier `✅ Accepted` / `✅ Passed` forms, or the legacy `SecondJudge: secondjudge_gate ... | accepted` form).
  - Tracks edits vs `secondjudge_*` calls and injects a separate completion reminder into the system prompt when changes happened since the last judge call. Early decision and completion reminders are independent and can appear together when a new turn begins with unjudged edits.
  - Appends `pre_decision_reminder`, `decision_call`, `judge_call`, `blocked`, `dod_injected`, and `session.idle` records to `~/.config/opencode/secondjudge-audit.jsonl`. `session_idle` includes the decision call count and whether the turn was reminded and consulted.
- `verify.md` — `/verify`: collect the diff, real test output, and claims; call `secondjudge_gate` or `secondjudge_verify`; report unresolved items and print the receipt.
- `finish-task.md` — `/finish-task <ID>`: gate a Backlog task, and only on auto-accept append the receipt, check proven AC/DoD items, add `--final-summary`, then mark Done.
- `secondjudge-audit.ps1` — summarize `secondjudge-audit.jsonl`: session ends, judge calls, blocked transitions, unjudged rate.
- `task-guard-report.js` — offline aggregate outcome summary and manual false-positive review by warning ID. Reads the same local audit log; no per-project config, no model calls.

## Task Guard (on by default, prompt-driven)

Task Guard watches every OpenCode session once the plugin files are installed; no project file or environment variable is needed. The completion gate still works from the single plugin file if `task-guard.js` / `task-guard-decision.js` are absent.

- Copy `task-guard.js` and `task-guard-decision.js` beside the plugin with `secondjudge-gate.js`.
- The objective is taken directly from the latest user prompt in the OpenCode session context messages. A new substantive user prompt redirects the objective and resets loop history; a short follow-up such as "continue" keeps the current objective. No `.secondjudge/task.json` file is used.
- Local detection is on by default and itself makes no model calls. Model-backed drift checks are also on by default and capped; set `SECONDJUDGE_TASK_GUARD_DRIFT=0` for local-only mode, or `SECONDJUDGE_TASK_GUARD=0` to turn Task Guard off entirely.
- Drift checks run at the 5th, 12th, 24th and 40th observed tool step and whenever the local guard raises an anomaly; all triggers share one per-session budget and run only when an `OPENROUTER_API_KEY` or injected transport is available. Default model is pinned to `typesafe/jev-1.16-20261216` (override with `SECONDJUDGE_TASK_GUARD_MODEL` for an explicit experiment).
- Drift budgets: `SECONDJUDGE_TASK_GUARD_MAX_REQUESTS` (4), `SECONDJUDGE_TASK_GUARD_MAX_TOKENS` (4,000 cumulative including retries/failures), `SECONDJUDGE_TASK_GUARD_MAX_LATENCY_MS` (3,000 cumulative), `SECONDJUDGE_TASK_GUARD_MAX_ATTEMPTS` (2). Zero for any budget disables that call.
- Local advisories fire once per anomaly epoch: three identical failing observations (including non-zero shell exits on OpenCode 2.x), or a repeating 2/3-step action cycle. A new successful action or changed objective counts as progress and allows future advice. State is bounded (24 observations, 12 seen keys, truncated/redacted strings) and lives in plugin memory, so context compaction does not erase it; `session.deleted` does.
- Drift requests contain only the compact redacted objective plus the last six observation signatures, never the full transcript. Every request, retry, failed attempt and token count is charged to the same per-session budget; outages fail closed with no fabricated advice. Results are advisory text only and never execute corrections or trigger correction loops.
- After a warning is actually injected into context, Task Guard follows the next **6 observed tool results** in the same objective (no extra model calls). `task_guard_warning_delivered` records delivery separately from `task_guard_advisory` detection; `task_guard_warning_outcome` records `recovered` only after a successful corrective action (an edit/write/patch-style tool or a recognized mutating shell command) followed by a successful retry of the warned anomaly; action signatures append a truncated SHA-256 fingerprint of the complete whitespace-normalized, redacted arguments so long commands differing after the displayed prefix stay distinct. An unrelated, read-only or failed action never sets a changed approach. Two repeated anomaly observations without a changed approach record `continued_loop`; ending the window, redirecting the objective or `session.idle` records `inconclusive`. An unrelated success never proves recovery. A later warning for the same anomaly records `recurrentOf`. Later gate/verify results are correlated separately as `task_guard_verification` and do not themselves count as recovery. Warning state is bounded per session (8 open, 16 history, 32 queued events); audit events record IDs, type, source and bounded counts, not commands or raw prompt text.

### Local outcome summary (no extra setup or model calls)

`task-guard-report.js` reads `~/.config/opencode/secondjudge-audit.jsonl` by default and prints counts only — never prompt text, command text, advisory text, secrets or review notes:

```powershell
node .\task-guard-report.js                         # text summary
node .\task-guard-report.js --json                  # full aggregate JSON
node .\task-guard-report.js --since-days 7
```

It reports detected/delivered/recovered/repeated/ignored/unknown warnings with denominators, separate completion verdict counts (accepted/rejected judge results, diagnostics, blocked Done transitions, unjudged session ends), and guard overhead (audit bytes, drift attempts vs judgments, guard drift tokens). Mixed legacy records without warning IDs are counted as detected but unidentified; malformed lines are skipped and counted. An empty/missing log yields zero counts with null rates.

Manual false-positive review is by warning ID from `task_guard_advisory`:

```powershell
node .\task-guard-report.js review "<sessionID>:w1" --label false_positive --note "legitimate retry"
node .\task-guard-report.js review "<sessionID>:w2" --label legitimate_warning
node .\task-guard-report.js review "<sessionID>:w3" --label unclear
```

Reviews are stored in `~/.config/opencode/task-guard-reviews.jsonl` (last label per ID wins; override with `--reviews FILE`). The report keeps reviewed and unlabeled counts separate. `confirmedFalsePositives` is only a confirmed count; `falsePositiveRate` stays `null` unless every detected warning is reviewed and none is unclear (`status: unknown_no_reviews | partial_unlabeled | unresolved_labels | complete | no_warnings`). An unresolved or unlabeled warning therefore never implies zero false positives.

Hook limitations: the plugin needs the OpenCode session context hook to expose `messages` with the user's text (verified on OpenCode 2.4.5). If a harness version omits user text, the guard runs without an objective and only reports the generic repetition/cycle advice. Plugin hooks cover tool calls routed through OpenCode, not direct shell edits or external terminals. Plan, hidden-test suite and the offline-only dry-run metering harness live in `bench/task-guard/PLAN.md` and `bench/task-guard.mjs`; live spend requires explicit owner approval.

## Install

```powershell
Copy-Item .\secondjudge-gate.js "$env:USERPROFILE\.config\opencode\plugins\secondjudge-gate.js"
Copy-Item .\verify.md, .\finish-task.md "$env:USERPROFILE\.config\opencode\commands\"
Copy-Item .\secondjudge-audit.ps1 "$env:USERPROFILE\.config\opencode\scripts\secondjudge-audit.ps1"
```

Reload OpenCode or restart it, then open a new session. The plugin requires the `secondjudge` MCP server and the agent rule block from [docs/install/README.md](../../docs/install/README.md#default-agent-rule-to-make-second-judge-get-called).

## Verify it loaded

Start or reload OpenCode, then open a new session and check its log (`~/.local/share/opencode/log/opencode.log` on Windows) for a successful `loading plugin` entry for `secondjudge-gate.js` with no following `failed to load plugin` warning. If an older copy was already loaded, replace the installed file and reload or restart before testing; editing the repository copy alone does not update the installed plugin.

On the first model turn, `~/.config/opencode/secondjudge-audit.jsonl` should gain a `pre_decision_reminder` record even before any file edit. After a completed `secondjudge_decide` call it gains a `decision_call` record, and `session_idle` shows `decisionConsulted: true`. After ordinary edits you can still expect the separate `judge_call` and `session_idle` records used by the completion gate, or a `blocked` record when a Done edit is refused.

If OpenCode 2.x logs `PluginModule.LoadError: Plugin must export a default definition with an id and an effect or setup function` with `Missing key at ["default"]["effect"]`, you have the old plugin copy. Replace it with this version: it exports `id`, non-enumerable `setup(ctx)`, and the legacy `server` hook together (see the export-shape comment at the bottom of `secondjudge-gate.js`).

## Signed completion

Set these in the environment of the OpenCode process that loads the plugin. Scope them to one project. Use a trusted Node executable on PATH and an installed CLI outside the checkout.

- `SECONDJUDGE_ENHANCED_VERIFICATION=true` (or `1`) enables the extra check. Unset, `false` or `0` preserves the original notes check.
- `SECONDJUDGE_EVIDENCE_CLI`: absolute path to the trusted Second Judge `dist/index.js` file.
- `SECONDJUDGE_EVIDENCE_ROOT`: absolute path to a protected directory outside the repository. Each child is named after its uppercase task ID, e.g. `JM-76`.
- For a separate board, set both `SECONDJUDGE_EVIDENCE_REPO` (absolute reviewed Git root) and `SECONDJUDGE_BACKLOG_ROOT` (absolute directory containing `backlog/`). Use the same settings for cleanup. Otherwise use the repository root for both operations.

From the reviewed root, initialize the [private evidence policy](../../README.md#private-evidence-and-local-review) once for the uppercase ID. After updating the task notes, run `secondjudge-mcp evidence run /absolute/private/JM-76 JM-76`. Keep signing keys and policies outside the agent's write access. Use the same review settings for verification. Only an approved review (exit 0) qualifies.

From the board root issue `backlog task edit JM-76 -s Done` as a standalone shell command. The plugin requires the accepted note and automatically runs `evidence verify <directory> <ID> --completion` in the reviewed repository. The CLI checks for a unique task file whose frontmatter ID matches the requested task. Missing setup, invalid receipts, changed evidence, expiry, checks-only results and timeouts block completion. Verification does not rerun tests or call a model. Rerun the review after changes. The hook covers literal Backlog CLI edits in OpenCode shell tools. Direct Markdown edits, scripts, external terminals and other clients are outside its scope.

## Notes

- With the default settings the agent calls `secondjudge_gate` and records the accepted receipt.
- There is no silent bypass. If the task file has no accepted receipt, the Done edit fails with instructions to run the gate first.
- The pre-decision checkpoint is **advisory**, not an edit blocker: it is delivered once per turn before the model acts, and the model remains responsible for skipping routine/deterministic work and calling `secondjudge_decide` for consequential choices. It does not inspect edit content, force a decision call, or delay the first tool call.
- The Done gate only covers Backlog.md; the always-on rule block + `/verify` remain the completion path for other work.
- Offline tests live in `test/opencode-gate.test.mjs` (both 1.x server hooks and 2.x `setup(ctx)` tool/session/event adapters). The local `package.json` in this folder marks the plugin as CommonJS so Node tests can require it directly.
