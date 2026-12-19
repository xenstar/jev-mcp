# Task Guard offline validation (JM-89.13)

This validation is fully offline. It replays sanitized sessions through the real OpenCode plugin hooks and the report library, then runs the live adapter with a mock OpenCode executable. It does **not** call a real model provider, spend money, or prove that Task Guard improves outcomes.

## Reproduce

```powershell
node --test test/task-guard-e2e.test.mjs
node --test test/task-guard-report.test.mjs test/task-guard-live.test.mjs test/task-guard-bench.test.mjs test/task-guard-recovery.test.mjs test/task-guard.test.mjs test/opencode-gate.test.mjs
node bench/task-guard.mjs --dry-run
```

`npm run bench:taskguard:validate` runs the end-to-end test alone.

## Replay results (hand-counted expectation asserted by the test)

| Scenario | Warnings detected/delivered | Outcome | Other evidence |
|---|---:|---|---|
| Recovery | 1 / 1 | recovered | gate result accepted; separate verification-after-warning event |
| Persistent loop | 1 / 1 | ignored (continued_loop) | two repeated anomalies after delivery |
| Legitimate retry | 0 / 0 | none | failures alternate with relevant edits, then pass |
| Clean control | 0 / 0 | none | distinct successful actions |
| Redirection | 1 / 1 | unknown (inconclusive, objective_changed) | new substantive user prompt clears stale warning |

Aggregate from the generated audit log: detected **3**, delivered **3**, recovered **1**, ignored **1**, unknown **1**, repeated **0**; rates recovered/delivered = 1/3, ignored/delivered = 1/3, unknown/detected = 1/3. Completion verdicts: 1 judge result accepted; verification-after-warning 1/1 accepted. Manual review state: **0 reviewed, 3 unlabeled**, status `unknown_no_reviews`, false-positive rate `null` (never reported as zero). The summary contains no prompt or command text.

## Mock paired adapter results

Three synthetic tasks, two arms, one repetition via `bench/task-guard-live.mjs`:

| Metric | Result |
|---|---:|
| Runs / valid / invalid | 6 / 5 / 1 |
| Matched valid pairs | 2 |
| Paired wins | 1 (win-task) |
| Paired regressions | 1 (regress-task) |
| Excluded invalid pairs | 1 (invalid-task: missing guard evidence, though grader passed) |
| Incomplete pairs | 0 |
| Reported spend / total tokens | $0.012 / 7,560 |
| Verdict | `smoke_only_not_conclusive` |

This confirms pairing counts wins and regressions only on valid matched pairs and excludes unknown/invalid runs from uplift while still counting runs, failures and spend. It is a plumbing test, not a sample size or effect estimate.

## Recorded checks and overhead

- `npm run build`: pass (in each task worktree after `npm ci`).
- `npm run typecheck`: pass.
- Fresh task worktree `npm test`: **510 tests, 506 pass, 4 fail** — all four are the pre-existing `bench-classeval` dataset SHA-256 mismatch (dataset file untouched). On the merged main worktree after all five merges: `npm test` **510 tests, 510 pass, 0 fail** (build and typecheck also pass); targeted task-guard/gate tests 29/29 pass. After JM-89.15: merged main npm test 513 tests, 513 pass, 0 fail; targeted task-guard/gate tests 32/32 pass (fresh JM-89.15 worktree again had only the four unrelated ClassEval checksum failures before merge). After JM-89.16 (default-on decision checks): merged main npm test 514 tests, 514 pass, 0 fail; targeted Task Guard/gate tests 33/33 pass (fresh JM-89.16 worktree 514 tests, 510 pass, only four unrelated ClassEval checksum failures before merge).
- Offline overhead measured in JM-89.10: 20,000 unique no-warning observations took 144.99 ms (~7.25 microseconds/observation); 2,000 warn/deliver/recover lifecycles took 99.26 ms (~8.27 microseconds/observation). One sample warning lifecycle audit trail measured 1,083 bytes total (advisory 397, delivered 156, verification 153, outcome 264). These are local machine measurements, not production guarantees.
- Local Task Guard makes zero model calls; drift checks are on by default and capped, with `SECONDJUDGE_TASK_GUARD_DRIFT=0` as the local-only opt-out. Replay/mock validation made no network calls; tests delete `OPENROUTER_API_KEY`.

## Three adapter arms vs five pilot arms

| Pilot plan arm (5) | Live adapter arm (3) | Difference |
|---|---|---|
| `A_no_sj` | none directly | Adapter `A_no_guard` disables Task Guard but leaves the installed SJ MCP/skills/config in place; it is not "no Second Judge". |
| `B_frozen_sj` | none | Adapter runs the currently installed SJ configuration; it cannot switch to old/frozen SJ logic. |
| `C_corrected_sj` | none directly | The adapter compares Task Guard under the current installed SJ configuration; it does not isolate corrected reminders as a separate arm. |
| `D_local_guard` | `B_local_guard` | Roughly equivalent: local Task Guard default-on with explicit `SECONDJUDGE_TASK_GUARD_DRIFT=0`, zero drift calls, other installed SJ config unchanged. |
| `E_local_plus_jev` | `C_guard_drift` | Roughly equivalent: capped drift checks (now the Task Guard default, set explicitly for this arm); other installed SJ config unchanged, so the incremental effect is relative to installed SJ, not a bare model. |

Because the adapter has three arms, its results do not directly test the five-arm thresholds in `bench/task-guard/PLAN.md`. Use the adapter to answer "does Task Guard add benefit under my installed OpenCode/SJ setup?" and keep five-arm comparisons for a separate controlled setup.

## Observational vs causal boundary

- Audit summaries (recovery rate, ignored/unknown counts, guard overhead) are **observational** records of normal work. Tasks, models, user steering and warning causes are not randomized; the 6-observation recovery window and action-signature rules are heuristics. A higher recovery rate does not prove Task Guard caused success.
- False positives require manual review by warning ID; unlabeled or unclear warnings leave the false-positive rate unknown.
- Only a predeclared, paired, owner-approved live run with enough tasks/repetitions (and independent review in JM-89.6) can support causal or release claims. Synthetic dry runs and mock runs are never evidence of uplift.

## Limitations

- No real provider call, live drift response, paid benchmark or live release validation was performed.
- Replay covers the local plugin hook logic and report math, not every OpenCode harness version or direct shell edits outside OpenCode.
- Protected-file scope checks cover explicitly listed `protectedFiles`; they are not a complete filesystem sandbox.
- Recovery classification is deliberately conservative: corrective actions are recognized by mutating tool names and a bounded list of shell mutation patterns, so indirect or unrecognized fixes become inconclusive rather than falsely recovered.
- Regression/incomplete handling is verified with mock records; real OpenCode JSON event shapes may evolve and should be inspected in the first live smoke run.
- Fresh worktree full-test failure is in the unrelated ClassEval dataset checksum; no dataset file was modified.
