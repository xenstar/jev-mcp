# OpenCode Second Judge completion gate

Optional OpenCode plugin + commands that make the Second Judge completion gate harder to skip. Works with **OpenCode 2.x** (via the `setup(ctx)` plugin API) and keeps the legacy 1.x `server` export.

## What it does

- `secondjudge-gate.js` (plugin, copy to `~/.config/opencode/plugins/`):
  - After `backlog init`, injects the default DoD gate item into the new project's `backlog/config.yml` (`definition_of_done`):
    `secondjudge_gate returned auto accept on the final diff, test output, and claims; receipt recorded in notes.`
  - Blocks `backlog task edit <ID> -s Done` unless the task file contains an accepted receipt line (e.g. `🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)`, the earlier `✅ Accepted` / `✅ Passed` forms, or the legacy `SecondJudge: secondjudge_gate ... | accepted` form).
  - Tracks edits vs `secondjudge_*` calls and injects a reminder into the system prompt when changes happened since the last judge call.
  - Appends judge calls, blocked Done transitions, DoD injections, and `session.idle` outcomes to `~/.config/opencode/secondjudge-audit.jsonl`.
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

Start OpenCode or open a new session and check its log (`~/.local/share/opencode/log/opencode.log` on Windows) for a successful `loading plugin` entry for `secondjudge-gate.js` with no following `failed to load plugin` warning. You can also confirm `~/.config/opencode/secondjudge-audit.jsonl` gains a `judge_call` record after a `secondjudge_*` tool call, or a `blocked` record when a Done edit is refused.

If OpenCode 2.x logs `PluginModule.LoadError: Plugin must export a default definition with an id and an effect or setup function` with `Missing key at ["default"]["effect"]`, you have the old plugin copy. Replace it with this version: it exports `id`, non-enumerable `setup(ctx)`, and the legacy `server` hook together (see the export-shape comment at the bottom of `secondjudge-gate.js`).

## Notes

- The plugin only gates Backlog.md `-s Done` transitions invoked through a shell tool (`bash`/`shell`). It does not run Second Judge itself; it requires the agent to call `secondjudge_gate` and record the accepted receipt.
- There is no silent bypass. If the task file has no accepted receipt, the Done edit fails with instructions to run the gate first.
- The gate is advisory outside Backlog.md; the always-on rule block + `/verify` are the nudge path for other work.
- Offline tests live in `test/opencode-gate.test.mjs` (both 1.x server hooks and 2.x `setup(ctx)` tool/session/event adapters). The local `package.json` in this folder marks the plugin as CommonJS so Node tests can require it directly.
