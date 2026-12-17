---
id: JM-85
title: Add a ClassEval single-arm outcome benchmark
status: Done
assignee:
  - '@codex'
created_date: '2026-12-17T20:34:30Z'
labels:
  - benchmark
milestone: m-8
dependencies: []
modified_files:
  - .gitignore
  - bench/README.md
  - bench/outcome.mjs
  - bench/outcome-classeval.mjs
  - bench/datasets/ClassEval-e22643b9f1c9df889886e38b47d54d845d9b4658.json
  - bench/datasets/ClassEval-LICENSE.txt
  - bench/results/classeval-full-baseline-2026-12-18/
  - bench/results/classeval-full-treatment-2026-12-18/
  - bench/results/classeval-pilot-baseline-2026-12-18/
  - bench/results/classeval-pilot-treatment-2026-12-18/
  - docs/BENCHMARKS.md
  - package.json
  - test/bench-classeval.test.mjs
  - backlog/tasks/jm-85 - Add-a-ClassEval-single-arm-outcome-benchmark.md
priority: high
type: feature
ordinal: 84000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Add and run an outcome benchmark on the public ClassEval dataset with real headroom for DeepSeek V4.1 Flash 1214, comparing only the Second Judge treatment run against a fixed known baseline score rather than requiring a dual run. Record pass/fail outcomes, attempt analysis, false completions, judge actions, tokens, cost, latency, and honest limits; document the result and keep the runner reproducible.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 ClassEval is pinned to an exact source commit with SHA-256 verification and documented exclusions for environment-dependent tests
- [x] #2 The harness defaults to a single treatment run and compares against either a known passes/n baseline score or a reused baseline summary JSON
- [x] #3 The grader runs official unittest suites independently in a subprocess and never exposes hidden tests to the solver or judge
- [x] #4 Per-task traces persist code, outcomes, review payloads, token usage, estimated cost, and timing without credentials
- [x] #5 The report includes pass rates, uncertainty, attempt/rescue analysis, judge actions, cost/latency tradeoffs, and honest limits
- [x] #6 Documentation and README explain single-arm reproduction, the known-baseline flags, exclusions, and why this is not a multiplier claim
- [x] #7 Tests cover dataset integrity, exclusions, prompt/extraction, grader behavior, argument parsing, baseline resolution, summary comparison, and report formatting
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a pinned 97-task ClassEval single-arm outcome harness, tests, and documentation. The honest result is baseline 52/97 (53.6%) versus Second Judge treatment 53/97 (54.6%), a +1 task exploratory difference with zero rescues in either arm; the current review feedback loop did not improve the outcome and no multiplier should be claimed.
<!-- SECTION:FINAL_SUMMARY:END -->
