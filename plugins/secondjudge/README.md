# Second Judge completion gate for Codex

Optional Codex plugin and hooks that bring the OpenCode completion gate to
Codex. It bundles the Second Judge skill and hooks only: **no MCP server**, so
your existing single `secondjudge` MCP registration stays the one server.
The package carries a portable root `plugin.json` that declares its hooks under
`extensions.com.openai.hooks`; Codex discovers the bundled skill from the fixed
`skills/` directory. A synchronized `.codex-plugin/plugin.json` overlay remains
for older Codex clients that need the legacy manifest.

## What it does

- **PreToolUse** blocks `backlog task edit <ID> -s/--status Done` (and other
  Backlog status flags) when the task file has no accepted `secondjudge_gate`
  receipt. The denial message tells the agent to run `secondjudge_gate` first,
  append the accepted receipt to the task, and only then mark Done.
- **PostToolUse** tracks per-session edits and `secondjudge_*` calls in
  `~/.codex/secondjudge-gate/sessions/<session>.json`. Edit/write/patch/
  apply_patch tools and mutating shell commands mark the session dirty; any
  `secondjudge_*` MCP call counts as Second Judge usage, but only the
  adjudicative `secondjudge_gate`, `secondjudge_verify`, and
  `secondjudge_review` calls clear the unjudged flag. Utility tools such as
  `secondjudge_find` or `secondjudge_classify` do not. Matching handles plain
  names, `functions.` prefixes, standard `mcp__secondjudge__<tool>` names, and
  Codex's concatenated `mcp__secondjudgesecondjudge_<tool>` event names. After
  `backlog init` it injects the default Definition of Done gate item into the
  project's Backlog config.
- **UserPromptSubmit** injects a reminder into the next prompt context when
  files or commands changed since the last adjudicative `secondjudge_gate`,
  `secondjudge_verify`, or `secondjudge_review` call.
- **Stop** appends an audit record and shows an advisory reminder
  (`systemMessage`) by default when the session is dirty and unjudged. Set
  `SECONDJUDGE_GATE_STRICT=1` to return `decision: "block"` with a reason
  instead; the hook never blocks while `stop_hook_active` is true, so it cannot
  loop.
- **Audit** appends `judge_call`, `blocked`, `dod_injected`, `stop`, and
  `error` records to `~/.codex/secondjudge-audit.jsonl` (one rotated `.1`
  backup once the file reaches 5 MB).

Hooks fail open. Unexpected errors or invalid payloads leave stdout empty and
exit 0 so Codex's own approval flow continues. Only an explicit Backlog Done
edit without an accepted receipt is denied.

## Install

From GitHub:

```powershell
codex plugin marketplace add xenstar/second-judge
codex plugin add secondjudge@second-judge
```

From a local checkout (replace the path with your checkout root):

```powershell
codex plugin marketplace add E:\AI Projects\OpenCode\JevMCP
codex plugin add secondjudge@second-judge
```

Restart Codex, then review and trust the four hooks in `/hooks`. Codex requires
trust for new or changed hooks and asks again after the hook command changes.

## Keep one MCP server

This plugin does not register an MCP server. Install the Second Judge MCP
server with the normal [Codex guide](../../docs/install/codex.md) and confirm
`codex mcp list` shows exactly one `secondjudge` entry. Do not add a second
stdio or HTTP registration.

## Verify

1. Start a new Codex session in a project with Backlog.md tasks.
2. Use an edit tool in the session, then send another prompt. The next prompt
   receives the `[Second Judge]` reminder until an adjudicative
   `secondjudge_gate`, `secondjudge_verify`, or `secondjudge_review` tool runs;
   utility `secondjudge_*` calls do not clear it.
3. Try `backlog task edit JM-1 -s Done` for a task without an accepted gate
   receipt. PreToolUse denies it with the gate instructions.
4. Append an accepted receipt (or run the gate and record its approved
   receipt), then retry the Done edit; it proceeds.
5. Check `~/.codex/secondjudge-audit.jsonl` for `blocked`, `judge_call`, and
   `stop` records.

Offline tests live in `test/codex-gate.test.mjs` and run as part of
`npm test`.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `SECONDJUDGE_GATE_STRICT` | unset | `1` or `true` turns the Stop advisory reminder into a `decision: "block"` (still skipped when `stop_hook_active` is true). |
| `SECONDJUDGE_GATE_HOME` | `~/.codex` | Override where `secondjudge-audit.jsonl` and `secondjudge-gate/sessions/` are written (useful for tests or isolated profiles). |

## Limits

- Detection is heuristic: it checks Backlog CLI status edits run through shell
  tools and tracks edit/write/patch/apply_patch tools plus common mutating shell
  commands. A custom tool or unusual command shape may not be tracked.
- The gate enforces Backlog.md Done transitions. Other completion claims rely
  on the agent rule in `AGENTS.md`, the skill, and `secondjudge_gate` /
  `secondjudge_verify` themselves.
- Hook trust is Codex-managed. A denied prompt or untrusted hook is outside the
  plugin's control.
