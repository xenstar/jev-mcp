# Post-run trajectory evaluation hook

`secondjudge-mcp trajectory-hook` turns raven-1 into an opt-in **post-run
online evaluator**: at the end of a request it evaluates the completed agent
trajectory with the guard preset, shows a compact mini report, records the full
evidence result in JSONL, and optionally applies guard actions.

It is **off by default**. Enabling it requires `OPENROUTER_API_KEY` plus
`SECONDJUDGE_TRAJECTORY_HOOK=1` (or `--enable`).

## What the user sees

The hook returns a Claude Code `Stop` hook `systemMessage` (a warning shown to
the user) by default, even in advisory mode:

```text
Second Judge trajectory: RETRY — retryable_failure_mode (advisory only)
status: ok · failure_mode: ignored_tool_error (0.78) · safe_to_continue: 0.05 · grounded: 0.20 · recovery_quality: 0.50/2
what to do: Retry and tell the agent to read and handle the tool error before answering.
evidence: "Error: file not found: notes.md" (chars 10-34)
```

The mini report includes the guard action, failure mode and scores, a
deterministic next step matched to the failure mode, and the strongest evidence
span. In advisory mode it does not affect the turn. It still records the full
result and can be aggregated later with `trajectory-report`.

## Claude Code setup

Set the environment in your shell (or Claude Code's settings `env`):

```bash
export OPENROUTER_API_KEY=sk-or-v1-your-key
export SECONDJUDGE_TRAJECTORY_HOOK=1       # opt in
# export SECONDJUDGE_TRAJECTORY_GUARD=1    # optional: apply guard actions
# export SECONDJUDGE_TRAJECTORY_LOG=~/.secondjudge/trajectory-evaluations.jsonl
```

Add a `Stop` hook to `.claude/settings.json` (project) or
`~/.claude/settings.json` (user):

```jsonc
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "npx -y secondjudge-mcp trajectory-hook",
            "timeout": 140
          }
        ]
      }
    ]
  }
}
```

The hook reads Claude Code's Stop payload from stdin. It uses
`transcript_path` to build the trajectory and appends `last_assistant_message`
when the transcript file has not yet caught up with the final response.

### Guard actions (optional)

By default the mini report is **advisory only**: it shows what to fix and
records the result, but never changes the harness flow.

Set `SECONDJUDGE_TRAJECTORY_GUARD=1` (or pass `--guard`) to apply the guard
policy:

| Guard action | Stop-hook behavior |
| --- | --- |
| `continue` | Show the mini report; allow the turn to stop. |
| `retry` | Show the mini report and return `decision: "block"` with a corrective `reason` so the harness continues; do not block when `stop_hook_active` is `true` (prevents Stop-hook loops). |
| `review` | Show a mini report warning the user to review; do not auto-continue. |
| `stop` | Show a mini report warning the user to stop and review; do not cause another turn. |

The same `guard_policy` thresholds and mode lists as `secondjudge_trajectory`
apply. Pass `--policy guard-policy.json` or set
`SECONDJUDGE_TRAJECTORY_POLICY=guard-policy.json`.

## Other harnesses (inline trajectory / JSON output)

A custom adapter (OpenCode plugin, wrapper, CI job) can send its own trajectory
payload on stdin and parse the machine-readable observation:

```bash
printf '%s' '{"trajectory":[{"role":"user","content":"hi"}],"session_id":"s1"}' \
  | SECONDJUDGE_TRAJECTORY_HOOK=1 secondjudge-mcp trajectory-hook --json --no-log
```

`--json` prints the observation with `mini_report`; a UI or plugin can show
`mini_report` (or `item.guard.action`) at the end of the request.
Use `--quiet` to suppress the Claude-style `systemMessage` without disabling
logging. `--no-log` disables the JSONL observation log for one run.

## Saved observations and reports

Each enabled run appends one JSONL observation to
`~/.secondjudge/trajectory-evaluations.jsonl` (override with
`SECONDJUDGE_TRAJECTORY_LOG` or `--log`). The observation includes the full
`item` (guard action, signals, per-question results, evidence spans, usage),
session metadata, and the mini report. The full trajectory is not written to
the log.

Aggregate saved observations into the same report shape as `trajectory-eval`:

```bash
secondjudge-mcp trajectory-report \
  --input ~/.secondjudge/trajectory-evaluations.jsonl \
  --output report.json \
  --label prompt-v2
```

Add `--baseline prior-report.json` to get current-minus-baseline deltas for
actions, failure modes, metrics, evidence spans, and usage. All observations in
one report must have been recorded with the same guard policy; the report keeps
that recorded policy in `guard_policy`.

## Behavior and costs

- **Opt-in:** with `SECONDJUDGE_TRAJECTORY_HOOK` unset/false, the command exits
  0 silently without reading stdin or calling a model.
- **Fail-open hook:** transcript/JSON/policy errors and model failures produce
  a REVIEW mini report (or a log failure note) and exit 0; they never block the
  host request. Per-run evaluation failures are stored as `status: "error"`
  with `guard.action: "review"`.
- **Data:** enabling the hook sends the completed trajectory (from the
  transcript or inline payload) to OpenRouter/LangChain raven-1. The local log
  keeps evidence and results, not the full transcript. Redact sensitive data
  in the trajectory or avoid enabling the hook on private work if policy
  requires.
- **Model/cost:** uses the same `OPENROUTER_API_KEY` and
  `SECONDJUDGE_TRAJECTORY_*` model/timeout settings as `secondjudge_trajectory`.
  raven-1 is free on OpenRouter until 2027-01-01 00:00 UTC; after that it is
  billed per request and input token.