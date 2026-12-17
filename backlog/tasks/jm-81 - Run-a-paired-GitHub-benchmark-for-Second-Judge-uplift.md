---
id: JM-81
title: Run a paired GitHub benchmark for Second Judge uplift
status: Done
assignee:
  - '@codex'
created_date: '2026-12-17T15:42:12Z'
updated_date: '2026-12-17T18:52:00Z'
labels:
  - benchmark
milestone: m-8
dependencies: []
priority: high
type: feature
ordinal: 80000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Add and run an evidence-backed benchmark on a public GitHub task set that compares the same base model solving tasks with and without Second Judge. Record objective pass/fail outcomes, false completions, calls, tokens, cost, latency, and failure reduction; distinguish a statistically defensible result from a small pilot or saturation.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A public GitHub benchmark is pinned to an exact source commit and its objective grading is independent of Second Judge
- [x] #2 Baseline and treatment use the same solver model, tasks, limits, and prompts; treatment differs by compiled Second Judge MCP integration and review/gate workflow
- [x] #3 A small paired pilot validates the harness end to end before the full configured run
- [x] #4 Raw per-task code, outcomes, tool calls, token usage, estimated cost, and timing are persisted without credentials
- [x] #5 A reproducible summary reports absolute pass rates, relative failure reduction, uncertainty, cost/latency tradeoffs, and honest limits for multipliers
- [x] #6 README and benchmark documentation explain how to run the compared benchmark and distinguish it from the key-free release scorecard
- [x] #7 npm run build, npm run typecheck, npm test, and the benchmark tests pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Pin the public HumanEval dataset and inspect task/test format. 2. Implement a paired baseline-versus-Second-Judge runner with persistent raw traces and hard budget controls. 3. Add deterministic tests, run a small paired pilot, and verify the two arms differ only in Second Judge integration. 4. Run the full configured benchmark, calculate uncertainty and tradeoffs, and document results and limits. 5. Run build, typecheck, tests, benchmark checks, and close the task.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:IMPLEMENTATION_NOTES:BEGIN -->
Implemented a paired HumanEval outcome benchmark (`bench/outcome.mjs`) pinned to `openai/human-eval` commit `b9453e8f1865df0a0057a1383767caa400acfbcf` (164 tasks, SHA-256 verified). Both arms branch from one shared initial solver response. Baseline receives a generic self-review turn; treatment calls `secondjudge_review` through the compiled MCP server and feeds the result into its second solver call. Official hidden tests are graded independently in a restricted Python subprocess.

Final clean run (`bench/results/outcome-full-2026-12-18-shared-8192`):

- Baseline: 161/164 (98.17%, Wilson 95% CI 94.76%-99.38%).
- Treatment: 162/164 (98.78%, Wilson 95% CI 95.66%-99.66%).
- Difference: +1 task / +0.61 percentage points; relative failure reduction 33.3% (3 to 2 failures), exploratory failure-count ratio 1.5x.
- Paired bootstrap risk-difference 95% CI 0.0 to +1.83 percentage points; exact two-sided McNemar p = 1.0. The result is not statistically conclusive and is not a 5-10x or 50x uplift claim.
- The lone discordant task, HumanEval/39, started with a passing shared solution. Baseline self-review rewrote it into a timeout; treatment kept the passing code after judge feedback. The observed benefit is preventing a self-review regression.
- Final run used 911,716 actual tokens and an estimated $0.159203 (solver-reported $0.143103 plus conservative judge estimate $0.016100). Including pilot and discarded development runs, development used about 2.95M tokens / $0.48 estimated.

The earlier pilot, truncated 2,048-token full run, and invalid independent-first-attempt run are archived under the gitignored `bench/results/exploratory/` directory and excluded from the evidence.

Verification:

- `node --check bench/outcome.mjs` passed.
- `node --test test/bench-outcome.test.mjs`: 13/13 passed.
- `npm run build` and `npm run typecheck` passed.
- `npm test`: 447/447 passed when run with normal OS permissions so the existing Windows directory-junction safety test could create its temporary junction; the sandbox alone blocks that operation with `EPERM`.
- `npm run bench -- --skip-runtime`: 25/25 controlled checks passed.
- The full-suite run exposed a Windows-only capitalization mismatch in Enhanced Verification's Git-root comparison; `src/collector.ts` now compares case-insensitively on Windows while keeping POSIX behavior exact.
<!-- SECTION:IMPLEMENTATION_NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added and ran the paired outcome benchmark, documented its result and limits, and distinguished it from the internal key-free release scorecard. The honest outcome is a small, uncertain reduction in failures driven by one regression-prevention case, not a large multiplier.
<!-- SECTION:FINAL_SUMMARY:END -->

## Changed Files

<!-- SECTION:CHANGED_FILES:BEGIN -->
- `bench/outcome.mjs`
- `bench/datasets/HumanEval-b9453e8f1865df0a0057a1383767caa400acfbcf.jsonl.gz`
- `bench/datasets/openai-human-eval-LICENSE.txt`
- `bench/results/outcome-full-2026-12-18-shared-8192/` (config, summary, report, and 164 raw traces)
- `test/bench-outcome.test.mjs`
- `package.json`
- `bench/README.md`
- `docs/BENCHMARKS.md`
- `README.md`
- `CHANGELOG.md`
- `.gitignore`
- `src/collector.ts`
- `backlog/tasks/jm-81 - Run-a-paired-GitHub-benchmark-for-Second-Judge-uplift.md`
<!-- SECTION:CHANGED_FILES:END -->
