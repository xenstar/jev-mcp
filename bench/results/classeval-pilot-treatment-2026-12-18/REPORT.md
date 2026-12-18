# ClassEval outcome benchmark — treatment arm

**Status:** complete

## Result

- Completed tasks: **16/16**
- Hidden-test pass rate: **6/16 (37.5%)**
- Wilson 95% CI: 18.5%–61.4%
- Failures: 10
- Judge actions: 0 auto, 0 review, 14 escalate
- Judge auto-approvals that failed hidden tests: 0
- Reference baseline score: **6/16 (37.5%)**
- Difference (treatment − baseline): **+0.0 percentage points**
- Relative failure reduction vs reference: **0.0%**

## Setup

- Dataset: ClassEval (https://github.com/FudanSELab/ClassEval) pinned at `e22643b9f1c9df889886e38b47d54d845d9b4658`, 16 valid tasks out of 100.
- Solver: `deepseek/deepseek-v4.1-flash-1214`, temperature 0, max 8,192 tokens per call, up to 2 solver calls.
- Judge: `jev-1.16.0` through the compiled Second Judge MCP server (`secondjudge_review`).
- Grading: official ClassEval unittest suites in an isolated Python subprocess with a minimal environment and timeout.
- Excluded tasks (environment-dependent official tests, reference solution fails):
  - `ClassEval_17`: CalendarUtil: official test dates are fixed in 2024 and are no longer upcoming, so the reference solution fails after 2024.
  - `ClassEval_31`: DataStatistics4: official test asserts exact float equality that differs by platform (0.9819805060619655 vs 0.9819805060619659).
  - `ClassEval_48`: IpUtil: official test hardcodes the benchmark author's machine hostname (LAPTOP-2CS86KUM).

## Cost and latency

- Counted tokens: 204,135
- Solver-reported cost: $0.044385; judge estimate: $0.001300; total estimate: $0.045685
- Mean / median / p95 task time: 28995.29 / 20492.58 / 66681.59 s

## Reproduction

```bash
npm run build
node --use-system-ca bench/outcome-classeval.mjs --arm baseline --out bench/results/classeval-baseline
node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline bench/results/classeval-baseline/summary.json --out bench/results/classeval-treatment
```

Raw traces: `E:\AI Projects\OpenCode\JevMCP\bench\results\classeval-pilot-treatment-2026-12-18\traces`.
