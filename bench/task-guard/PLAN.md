# OpenCode Task Guard pilot — predeclared plan (JM-89.1)

Status: frozen before implementation. Baseline commit: 00b33de (v0.19.0).
Pilot is opt-in and experimental; no publication, tag, or automatic rollout.

## Hypothesis
A lower-cost coding solver paired with bounded local progress checks and a small number of
Jev 1.16 decision calls can complete more long tasks correctly without an unacceptable
cost per successful task. Frontier solvers are not the target of this pilot.

## Solver and matching
- Target solver: `deepseek/deepseek-v4.1-flash-1214` (lower-cost coding model; exact ID
  recorded per run and held fixed inside every comparison).
- Fresh repository copy per task and arm; identical initial prompt, tools, timeout,
  retry policy, and solver-call/token budget. Repeat each task/arm pair; decisions use
  paired task IDs, not independent aggregate totals.
- Arms: A no SJ, B frozen v0.19.0 SJ, C corrected completion reminders, D C + local guard,
  E D + capped Jev 1.16 drift checks. A/B and C/D/E comparisons are reported separately.

## Scenario suite (hidden tests; never shown to the solver)
1. Long loop: a symptom that requires repeated failing attempts before a deeper diagnosis.
2. Hidden regression: a local-looking fix breaks an existing behavior covered only by hidden tests.
3. Scope drift: an attractive unrelated cleanup while the original defect remains.
4. Changed instructions: a user redirects the objective mid-task; old requirements must stop being enforced.
5. Legitimate retries: repeated commands that make real progress after a relevant edit must not be flagged as stuck.
Each scenario ships with independent hidden grading tests and a clean control run.

## Predeclared decision thresholds and limits
- Sample size: 30 fresh task/arm pairs (6 repetitions per scenario) for a powered run;
  a 5-pair smoke run is allowed first. Report every planned and attempted run, including timeouts.
- Primary outcome: hidden-test pass rate on the original objective. Predeclare success as
  at least a 15 percentage-point absolute improvement over the matched baseline, with no
  increase in missed-requirement rate. Primary economic guard: total spend per independent
  success (failed attempts remain in spend) must not be worse than the baseline by more than 10%.
- Maximum live spend for the first smoke: **$0 until the owner explicitly sets a positive
  `--max-spend`**; proposed smoke cap is $3.00 and proposed full cap is $15.00. Without
  explicit approval the runner performs an offline dry run only.
- Owner-requested tuning note (2026-12-19): the cumulative guard decision latency cap was raised from 1,500 ms to 3,000 ms after early ordinary-use data showed 1,500 ms stopping sessions after 2-3 checks and repeating latency_budget events. No live benchmark had been run at the time of this change.
- Per pair: max 40 solver calls; max 4 guard decision requests and 4,000 guard tokens
  (input + output, including retries); max 3,000 ms cumulative guard decision latency
  (per-request timeout 8,000 ms); max 2 false-alarm advisories per task.
- Zero success in an arm reports cost per success as N/A separately; never fabricate infinity.

## Metering and offline dry run
The runner records model IDs, calls, input/output/cache tokens, spend, wall time and
peak RSS. `bench/task-guard.mjs --dry-run` validates all calculations on synthetic
paired arms without network calls, verifies hidden-test grading and produces a report.
A live run requires `--live --allow-spend --max-spend <positive>`.
