# ClassEval outcome benchmark — baseline arm

**Status:** complete

## Result

- Completed tasks: **97/97**
- Hidden-test pass rate: **52/97 (53.6%)**
- Wilson 95% CI: 43.7%–63.2%
- Failures: 45

## Setup

- Dataset: ClassEval (https://github.com/FudanSELab/ClassEval) pinned at `e22643b9f1c9df889886e38b47d54d845d9b4658`, 97 valid tasks out of 100.
- Solver: `deepseek/deepseek-v4.1-flash-1214`, temperature 0, max 8,192 tokens per call, up to 2 solver calls.
- Grading: official ClassEval unittest suites in an isolated Python subprocess with a minimal environment and timeout.
- Excluded tasks (environment-dependent official tests, reference solution fails):
  - `ClassEval_17`: CalendarUtil: official test dates are fixed in 2024 and are no longer upcoming, so the reference solution fails after 2024.
  - `ClassEval_31`: DataStatistics4: official test asserts exact float equality that differs by platform (0.9819805060619655 vs 0.9819805060619659).
  - `ClassEval_48`: IpUtil: official test hardcodes the benchmark author's machine hostname (LAPTOP-2CS86KUM).

## Cost and latency

- Counted tokens: 874,994
- Solver-reported cost: $0.278897; judge estimate: $0.000000; total estimate: $0.278897
- Mean / median / p95 task time: 36.70 s / 29.09 s / 86.78 s

## Reproduction

```bash
npm run build
# Use an existing published baseline score (no paired baseline run):
node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline-passes 40 --baseline-n 100 --baseline-source "published score" --out bench/results/classeval-treatment
# Or create a baseline reference once, then reuse its summary.json:
node --use-system-ca bench/outcome-classeval.mjs --arm baseline --out bench/results/classeval-baseline
node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline bench/results/classeval-baseline/summary.json --out bench/results/classeval-treatment
```

Raw traces: `E:\AI Projects\OpenCode\JevMCP\bench\results\classeval-full-baseline-2026-12-18\traces`.
