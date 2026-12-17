# Second Judge paired outcome benchmark

Generated: 2026-12-17T18:30:48.142Z

**Scope:** 164/164 paired tasks on `openai/human-eval` commit `b9453e8f1865`.

## Method

- Solver for both arms: `deepseek/deepseek-v4.1-flash-1214`; temperature 0; seed per task/attempt; max 8192 tokens per call; 2 solver calls per task per arm.
- Initial system/user prompts are identical. Baseline's second turn is a generic self-review; treatment's second turn includes the result of a mandatory `secondjudge_review` call made through the compiled Second Judge MCP server.
- Both arms branch from one shared initial solver response per task, so provider nondeterminism on attempt 1 cannot masquerade as a Second Judge effect. Arm totals below are standalone (each includes that shared response once); combined actual tokens subtract it once.
- Judge: `jev-1.16.0` through the compiled MCP server configured for OpenRouter.
- Hidden official HumanEval tests run in a separate Python process with a minimal environment and a timeout; the solver never receives hidden-test results.
- Both arms use the same hidden tests. The judge only sees the task and proposed code; grading is independent of Second Judge.

## Outcome

| Metric | Baseline | Second Judge treatment |
| --- | ---: | ---: |
| Passed | 161/164 (98.2%) | 162/164 (98.8%) |
| Wilson 95% CI | [94.8%, 99.4%] | [95.7%, 99.7%] |
| False completions (submitted code failed hidden tests) | 1 | 1 |
| Judge auto-approvals that failed hidden tests | n/a | 0 |

- Absolute pass-rate difference (treatment − baseline): **+0.6%**; paired bootstrap 95% CI **[0.0%, 1.8%]**.
- Relative failure reduction: **33.3%**; paired bootstrap 95% CI **[0.0%, 100.0%]**.
- Exact two-sided McNemar p-value: **1.000000** (discordant pairs: 1 treatment-only, 0 baseline-only).
- Paired table: both pass 161; only baseline passes 0; only treatment passes 1; both fail 2.

## Tokens, cost, and latency

| Metric | Baseline | Second Judge treatment |
| --- | ---: | ---: |
| Solver calls | 328 | 328 |
| Solver tokens | 319,852 | 320,445 |
| Solver attempts hitting max_tokens | 7 (7 without code) | 6 (6 without code) |
| Second Judge calls / tokens | 0 / 0 | 322 / 420,580 |
| Total tokens | 319,852 | 741,025 |
| Solver provider-reported cost | $0.103044 | $0.094674 |
| Judge cost estimate | $0.000000 | $0.016100 |
| Estimated arm cost | $0.103044 | $0.110774 |
| Task latency mean / median / p95 | 9504.2 / 5469.5 / 26060 ms | 9557 / 5686.1 / 23666.3 ms |

- Combined counted tokens: **911,716**; solver-reported cost: **$0.143103**.
- The shared initial phase covered 164 tasks and used 149,161 solver tokens ($0.054616).
- Estimated combined provider cost: **$0.159203** (solver-reported spend plus the conservative judge estimate).
- The run resumed after interruption, so the full-run key-usage delta was not captured; the resumed segment alone was $0.039977. Use the solver-reported plus judge estimate above for the full run.
- Judge cost is estimated at $0.000050 per review because the MCP response exposes token usage but not a provider cost field.

## How to read the result

- The paired result is not statistically conclusive at the two-sided 0.05 level. Report the observed rates and uncertainty, not a categorical win.
- Exploratory failure-count ratio: baseline failures / treatment failures = **1.50×**. Counts, not task-completion speed, and not a separately powered estimate.
- Baseline pass rate was at or above 90%, leaving little headroom; ceiling effects can hide or exaggerate intervention effects.
- At least one solver attempt reached max_tokens without emitting code. Those are budget-truncation outcomes, not demonstrated algorithm failures; increase the per-call ceiling before drawing a strong quality conclusion.

## Limits

- One run per task; no repeat seeds, alternate judges, or different solver models were tested.
- Equal solver-call ceilings control the largest obvious test-time-compute difference. Treatment still spends extra judge calls and sees judge feedback on its second solver turn; baseline sees generic self-review instead.
- This is a harness-mediated integration: the benchmark calls `secondjudge_review` as a mandatory workflow step rather than measuring an autonomous coding agent choosing tools in a full repository session.
- HumanEval is public and function-level; training exposure and saturation limit generalization to repository work and to other models.
- Grading uses a separate Python subprocess with a restricted environment and timeout, not an OS-level security sandbox. Do not interpret it as a malware containment boundary.
- Costs use provider-reported solver usage and a conservative judge estimate; key-usage delta is an observed run-level cross-check.

## Reproduction

```bash
npm run build
node --use-system-ca bench/outcome.mjs --pilot 16 --out bench/results/outcome-pilot
node --use-system-ca bench/outcome.mjs --out bench/results/outcome-full
```

Raw traces: `E:\AI Projects\OpenCode\JevMCP\bench\results\outcome-full-2026-12-18-shared-8192/traces`. Machine-readable summary: `E:\AI Projects\OpenCode\JevMCP\bench\results\outcome-full-2026-12-18-shared-8192/summary.json`.
