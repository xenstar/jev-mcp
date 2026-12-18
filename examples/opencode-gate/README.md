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
