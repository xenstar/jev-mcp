# Task Guard live measurement

`bench/task-guard-live.mjs` runs real headless OpenCode sessions on the starter tasks in this folder and compares Task Guard on vs off. It is the live adapter for the pilot; the synthetic dry-run in `bench/task-guard.mjs` only validates the math and never counts as evidence. See `VALIDATION.md` for the offline end-to-end replay/mock results, overhead, three-adapter-vs-five-pilot arm differences, and observational-vs-causal limits.

## What it measures

Each task is copied to a fresh temporary workspace per run, OpenCode receives only the task prompt, and a hidden grader outside the workspace decides pass/fail.

| Arm | Task Guard setting | Model cost |
|---|---|---|
| `A_no_guard` | `SECONDJUDGE_TASK_GUARD=0` (off) | Normal solver calls only |
| `B_local_guard` | Default-on local checks with `SECONDJUDGE_TASK_GUARD_DRIFT=0` | Normal solver calls only; zero drift calls |
| `C_guard_drift` | Default-on plus explicit `SECONDJUDGE_TASK_GUARD_DRIFT=1` | Adds capped drift checks (needs `OPENROUTER_API_KEY`; also the default for ordinary sessions) |

All other installed OpenCode configuration (MCP servers, skills, existing Second Judge tools) stays identical across arms. The comparison shows the incremental effect of Task Guard under your installed setup.

For every run the runner records:

- hidden-grader pass/fail, missed requirement count and failure reasons;
- separate **solver steps** (`solverSteps`) and **solver tools** (`solverTools`), plus `valid` and `invalidReasons`;
- solver tokens (input, output + reasoning, cache), guard tokens, verified token total and reported cost (or `null` with `costStatus: "unavailable"`);
- separate **drift network attempts** (`driftAttempts`, including retries/failures) and **successful drift judgments** (`driftJudgments`);
- wall time, process exit/timeouts and protected-file scope violations;
- Task Guard audit evidence (start/advisory/delivery/verification) strictly for that session ID; records from other sessions are ignored;
- the model ID and session ID.

Unavailable cost, retries, false alarms and human interventions are recorded as `null` / unknown, never as zero. The report and per-run JSONL are written next to `--out`.

Pairing compares the same task id and repetition index across arms. Invalid runs are excluded from paired uplift and counted with reasons; missing counterparts are counted as incomplete pairs. Arm summaries still include all attempts, failures, timeouts and known spend.

## Safety limits

The runner refuses to start unless all of these are supplied:

```powershell
node bench/task-guard-live.mjs --live --allow-spend --max-spend 3 --max-total-tokens 200000 --model <provider/model> --reps 1 --out bench/results/task-guard-live.json
```

- `--max-spend` stops before the next run once reported cost reaches the cap. If a run does not report cost, the runner stops before the next run (`cost_unavailable_under_spend_cap`) instead of assuming the cap is safe.
- `--max-total-tokens` also stops further runs; use it when the provider reports `cost: 0` (for example some subscription/opencode-go models).
- A single run can cross a cap because the runner cannot predict its usage in advance; the report records total spend/tokens and the stop reason.
- Add `--with-drift` to include `C_guard_drift`. It requires `OPENROUTER_API_KEY` and spends small capped Jev tokens.
- Optional: `--tasks-dir <dir>`, `--audit-file <file>`, `--timeout <seconds>`, `--keep`, `--arms A_no_guard,B_local_guard`.

No live run is executed by the test suite or by `npm test`; the tests use a mock OpenCode executable and a synthetic fixture.

## Starter tasks

`tasks/` contains three runnable starter fixtures (`idle-shutdown`, `explicit-quit`, `scope-discipline`). They are examples/plumbing checks, not a validated benchmark.

To add a task, create `tasks/<name>/`:

```text
task.json        { "id": "...", "prompt": "...", "timeoutSec": 180, "hidden": "grade.cjs",
                   "protectedFiles": ["utils.js"] }
workspace/       copied verbatim for every run; keep hidden checks OUT of this folder
grade.cjs        invoked as: node grade.cjs <workdir>; print a JSON line
                 {"pass":true,"missedRequirements":0,"failures":[]} and exit 0 for pass
                 (a missing/malformed grade line is a grader_error invalid run)
```

## Choosing a real run

- 1 rep is a smoke test: it shows the plumbing, cost per run, whether the guard fired, and any obvious grader problems. It cannot prove uplift.
- The predeclared pilot thresholds in `bench/task-guard/PLAN.md` call for 30 task/arm pairs and a success gain of at least 15 percentage points with cost per success no worse than 1.10x control. Use enough tasks and reps before treating a result as a conclusion.
- Check `opencodeStderr` and grader output in the runs JSONL for setup failures before interpreting pass rates.
- Report reported spend and tokens honestly; if the provider reports zero cost, report tokens per success rather than inventing a dollar figure.

## Reading the result

- `B_local_guard` only sends local advisories on repeated failures/cycles, so on short tasks it may fire rarely or not at all; a null result there is useful evidence about whether Task Guard's loop advice matters for that task type.
- `C_guard_drift` also evaluates objective alignment at steps 5/12/24/40. It costs tokens and must fit the per-session cap.
- False alarms and retries are not automatically classified in the live runner; they stay unknown (`null`) until manually reviewed. Inspect `task_guard_advisory` records alongside grader results; do not report zero false alarms from an unlabeled run.
- A run with missing guard evidence, unexpected guard evidence in the no-guard arm, a failed/timeout process, grader error or protected-file scope violation is invalid for uplift but remains in totals and spend.
