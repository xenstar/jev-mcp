# Post-run trajectory evaluation hook

`secondjudge-mcp trajectory-hook` turns raven-1 into an opt-in **post-run
online evaluator**: at the end of a request it evaluates the completed agent
trajectory with the guard preset, shows a compact mini report, records the full
evidence result in JSONL, and optionally applies guard actions.

It is harness-neutral. Use it from any harness that has an end-of-turn hook,
a plugin event, or a wrapper that can send a trajectory:

- **Claude Code** and **Codex** `Stop` hooks (both share the same payload and
  `systemMessage` / `decision: "block"` wire format);
- **OpenCode V2** plugins listening to `session.idle` (example plus
  `openCodeTrajectory` helper below);
- **generic adapters, wrappers, or CI jobs** that send an inline raven-1
  trajectory or a transcript file.

It is **off by default**. Enabling it requires `OPENROUTER_API_KEY` plus
`SECONDJUDGE_TRAJECTORY_HOOK=1` (or `--enable`).

## What the user sees

For a `Stop` hook (Claude Code, Codex), the default output is hook JSON with a
`systemMessage` warning, even in advisory mode:

```json
{"systemMessage":"Second Judge trajectory: RETRY — retryable_failure_mode (advisory only)\nstatus: ok · failure_mode: ignored_tool_error (0.78) · safe_to_continue: 0.05 · grounded: 0.20 · recovery_quality: 0.50/2\nwhat to do: Retry and tell the agent to read and handle the tool error before answering.\nevidence: \"Error: file not found: notes.md\" (chars 10-34)"}
```

The mini report includes the guard action, failure mode and scores, a
deterministic next step matched to the failure mode, and the strongest evidence
span. In advisory mode it does not affect the turn. It still records the full
result and can be aggregated later with `trajectory-report`.

Use `--json` for plugin/adapter wiring: it prints the observation object plus
`mini_report` instead of the Stop-hook fields.

## Input contract

The hook reads one JSON object from stdin or `--input <file>`:

### Inline trajectory (any harness)

```json
{
  "trajectory": {"messages": [{"role": "user", "content": "hi"}]},
  "harness": "opencode",
  "session_id": "s1",
  "turn_id": "t1",
  "model": "gpt-5",
  "label": "nightly"
}
```

`trajectory` can be any raven-1 trajectory format (Anthropic Messages, OpenAI
Chat Completions, OpenAI Responses, LangSmith, or ATIF). `harness`,
`session_id`, `turn_id`, and `model` are optional metadata recorded in the
observation; `--harness <name>` overrides/sets the harness label.

### Transcript file (Claude Code, Codex, or normalized JSON)

Send a hook-style object with `transcript_path`:

```json
{
  "transcript_path": "/path/to/session.jsonl",
  "cwd": "/path/to/project",
  "hook_event_name": "Stop",
  "last_assistant_message": "Final answer text when the file lags",
  "stop_hook_active": false,
  "session_id": "s1"
}
```

`transcript_path` may point to:

- a **Claude Code** JSONL transcript;
- a **Codex rollout** JSONL transcript (metadata and duplicated `event_msg`
  records are skipped; `response_item` messages, reasoning, tool calls, and
  tool results are mapped in order);
- generic JSONL message records (`role` + `content`), including
  `input_text` / `output_text` content parts; or
- a direct raven-1 trajectory JSON file (array, or object with `messages`,
  `steps`, or `input`).

Relative paths resolve against `cwd` (the payload's `cwd`, then the hook's
working directory), and `~` expands to the user home directory.
`last_assistant_message` is appended only when it differs from the transcript's
last assistant message, which handles files that have not caught up yet.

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
            "command": "npx -y secondjudge-mcp@latest trajectory-hook",
            "timeout": 140
          }
        ]
      }
    ]
  }
}
```

The hook reads Claude Code's Stop payload from stdin. It auto-detects the
Claude Code transcript format and treats the command as a user warning unless
guard mode is enabled.

## Codex setup

Codex uses the same `Stop` hook wire format. Add the hook to
`~/.codex/hooks.json` (or a trusted project `.codex/hooks.json`):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "npx -y secondjudge-mcp@latest trajectory-hook",
            "timeout": 140
          }
        ]
      }
    ]
  }
}
```

Set the same environment variables in the shell or environment that launches
Codex. Codex requires reviewing and trusting a new or changed hook in
`/hooks` before it runs; re-trust after editing the command. Codex includes
`transcript_path`, `last_assistant_message`, `turn_id`, and `model` in its
`Stop` payload, so the hook records `harness: "codex"` automatically. Codex
`Stop` supports the default `systemMessage` warning, and guard mode's
`decision: "block"` + `reason` continues the turn unless
`stop_hook_active` is true.

If a Codex build changes its rollout transcript format or provides no
transcript file, use the adapter below and send an inline trajectory instead.

## OpenCode V2 plugin

OpenCode V2 plugins receive events in-process. Create
`.opencode/plugins/secondjudge-trajectory.ts` (project) or
`~/.config/opencode/plugins/secondjudge-trajectory.ts` (user), set the same
environment variables, and run Node.js 22+ with the built CLI. This example
uses `session.idle`, reads the session messages with
`ctx.session.context()`, and maps them through the shared adapter:

```ts
import { Plugin } from "@opencode/plugin";
import {
  openCodeTrajectory,
  runTrajectoryHook,
} from "/path/to/secondjudge-mcp/examples/trajectory-hook-adapter.mjs";

const SECONDJUDGE_CLI = "/path/to/secondjudge-mcp/dist/index.js";

export default Plugin.define({
  id: "secondjudge.trajectory-hook",
  async setup(ctx) {
    const controller = new AbortController();
    const lastEvaluated = new Map<string, string>();

    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["session.idle"],
        signal: controller.signal,
      })) {
        const sessionID = event.properties.sessionID;
        try {
          const messages = await ctx.session.context({ sessionID });
          const lastAssistant = [...messages]
            .reverse()
            .find((message) => message.type === "assistant");
          if (!lastAssistant || lastEvaluated.get(sessionID) === lastAssistant.id) continue;

          const trajectory = openCodeTrajectory(messages);
          if (!trajectory) continue;

          const result = await runTrajectoryHook(
            {
              trajectory,
              session_id: sessionID,
              harness: "opencode",
              cwd: ctx.location.directory,
            },
            {
              // Avoid spawning the installed CLI through a shell; OpenCode's
              // own executable is not a Node.js runtime.
              command: "node",
              args: [SECONDJUDGE_CLI, "trajectory-hook", "--json"],
              env: process.env,
            },
          );
          if (!result?.mini_report) continue;

          lastEvaluated.set(sessionID, lastAssistant.id);
          console.log(result.mini_report);
        } catch (error) {
          // Fail open: never break the OpenCode session.
          console.error("Second Judge trajectory hook failed open:", error);
        }
      }
    })();

    return () => controller.abort();
  },
});
```

`openCodeTrajectory` maps OpenCode V2 `user` / `assistant` / `shell` messages
to Anthropic Messages shape (text, reasoning, tool calls, and completed/error
tool results). The plugin logs the mini report to OpenCode's server output;
replace `console.log` with your preferred notification surface, or aggregate
saved observations with `trajectory-report`.

OpenCode's plugin event has no Stop-block decision, so the example is
advisory-only even if `--guard` is enabled: it reads `result.mini_report` and
leaves `result.decision` / `result.reason` unused. If you want to act on a
retry decision in a plugin, you own the continuation and loop-suppression
logic. For an installed global CLI instead of a source checkout, pass that
CLI path as `SECONDJUDGE_CLI` (and use `process.execPath` only when it is a
Node binary).

## Generic adapter, wrapper, or CI job

Any process can pipe an inline payload to the CLI and parse `--json`:

```bash
printf '%s' '{"trajectory":[{"role":"user","content":"hi"}],"session_id":"s1"}' \
  | SECONDJUDGE_TRAJECTORY_HOOK=1 secondjudge-mcp trajectory-hook \
      --json --no-log --harness my-harness
```

For JavaScript/TypeScript plugins, extensions, or wrappers,
`examples/trajectory-hook-adapter.mjs` exports `runTrajectoryHook(payload,
options)` (timeout, bounded stdout, fail-open `null` on errors) and
`openCodeTrajectory(messages)`. To use a file instead of an inline object,
write a normalized trajectory JSON (or JSONL transcript) and send
`{"transcript_path": "...", "harness": "my-harness"}`.

`--json` prints the observation with `mini_report`; a UI or plugin can show
`mini_report` (or `item.guard.action`) at the end of the request. Use
`--quiet` to suppress the default Stop-hook `systemMessage` without disabling
logging. `--no-log` disables the JSONL observation log for one run.

If a harness exposes no end-of-turn hook or plugin event, run it through a
wrapper that captures the completed trajectory and invokes the CLI after the
run; the hook itself remains advisory unless your wrapper acts on
`result.decision` or `result.item.guard.action`.

## Guard actions (optional)

By default the mini report is **advisory only**: it shows what to fix and
records the result, but never changes the harness flow.

Set `SECONDJUDGE_TRAJECTORY_GUARD=1` (or pass `--guard`) to apply the guard
policy. For Stop-hook harnesses (Claude Code, Codex):

| Guard action | Stop-hook behavior |
| --- | --- |
| `continue` | Show the mini report; allow the turn to stop. |
| `retry` | Show the mini report and return `decision: "block"` with a corrective `reason` so the harness continues; do not block when `stop_hook_active` is `true` (prevents Stop-hook loops). |
| `review` | Show a mini report warning the user to review; do not auto-continue. |
| `stop` | Show a mini report warning the user to stop and review; do not cause another turn. |

Other adapters (OpenCode, generic wrappers) treat the same `guard.action` and
`decision` fields as advisory output unless the adapter explicitly implements
continuation and its own loop guard.

The same `guard_policy` thresholds and mode lists as `secondjudge_trajectory`
apply. Pass `--policy guard-policy.json` or set
`SECONDJUDGE_TRAJECTORY_POLICY=guard-policy.json`.

## Saved observations and reports

Each enabled run appends one JSONL observation to
`~/.secondjudge/trajectory-evaluations.jsonl` (override with
`SECONDJUDGE_TRAJECTORY_LOG` or `--log`). The observation includes the full
`item` (guard action, signals, per-question results, evidence spans, usage),
session/harness metadata, and the mini report. The full trajectory is not
written to the log.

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

## Confirm it is running

- **Check the log.** Each enabled run appends one JSON line to
  `~/.secondjudge/trajectory-evaluations.jsonl` (or your
  `SECONDJUDGE_TRAJECTORY_LOG` / `--log` path). If no file appears, the hook is
  not enabled or not wired into the harness, or no request has finished yet.
- **Run a smoke test.** With `OPENROUTER_API_KEY` and
  `SECONDJUDGE_TRAJECTORY_HOOK=1` set, pipe a small trajectory to the CLI and
  check for `mini_report` and `item.guard.action` in the output:

  ```bash
  printf '%s' '{"trajectory":[{"role":"user","content":"hi"}],"session_id":"s1"}' \
    | SECONDJUDGE_TRAJECTORY_HOOK=1 secondjudge-mcp trajectory-hook \
        --json --no-log --harness manual
  ```

- **Check your harness wiring.** Claude Code and Codex must have the Stop hook
  configured (Codex also requires trusting the hook in `/hooks`); OpenCode V2
  needs the plugin listening to `session.idle`. Confirm the environment the
  harness launches the hook with includes `SECONDJUDGE_TRAJECTORY_HOOK=1` and
  `OPENROUTER_API_KEY`.
- **Errors are fail-open.** Invalid input or configuration returns a REVIEW
  warning and exit 0, and host turns are never blocked. Model or per-run
  evaluation failures are recorded in the observation as `status: "error"`
  with `guard.action: "review"`.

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
