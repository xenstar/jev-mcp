# Benchmarks and performance baselines

## Paired outcome benchmark — 2026-12-18 (JM-81)

This is the customer-outcome benchmark. It asks whether the same solver,
starting from the same first response, completes more hidden-test tasks when
the review step uses Second Judge instead of a generic self-review.

- **Dataset:** [`openai/human-eval`](https://github.com/openai/human-eval),
  pinned to commit `b9453e8f1865df0a0057a1383767caa400acfbcf`; all 164 tasks.
  Dataset SHA-256:
  `b796127e635a67f93fb35c04f4cb03cf06f38c8072ee7cee8833d7bee06979ef`.
- **Solver:** `deepseek/deepseek-v4.1-flash-1214` on OpenRouter, temperature 0,
  max 8,192 tokens per call, two solver calls per arm.
- **Judge:** `jev-1.16.0` through the compiled Second Judge MCP server and
  `secondjudge_review`.
- **Grading:** official hidden HumanEval tests in a separate Python subprocess
  with a minimal environment and 10-second timeout. Grading never calls Second
  Judge and never exposes hidden tests to the solver.
- **Harness:** [`bench/outcome.mjs`](../bench/outcome.mjs). Raw traces and
  machine-readable results are in
  [`bench/results/outcome-full-2026-12-18-shared-8192`](../bench/results/outcome-full-2026-12-18-shared-8192/REPORT.md).

Both arms received the **same initial solver response** for each task. The
baseline then received a generic self-review turn. Treatment sent that same
candidate to `secondjudge_review` through the compiled MCP boundary and fed the
result back before its second solver call. This removes provider
nondeterminism on attempt 1 as a confounder; the experiment measures the
review-plus-revision workflow, including its token and latency cost.

| Metric | Baseline | Second Judge treatment |
| --- | ---: | ---: |
| Hidden-test pass rate | **161/164 (98.2%)** | **162/164 (98.8%)** |
| Wilson 95% CI | 94.8%–99.4% | 95.7%–99.7% |
| False completions | 1 | 1 |
| Judge auto-approvals that failed | n/a | 0 |
| Standalone tokens | 319,852 | 741,025 |
| Standalone estimated cost | $0.103044 | $0.110774 |
| Mean / median / p95 task time | 9.50 / 5.47 / 26.06 s | 9.56 / 5.69 / 23.67 s |

### What the result means

- **Observed difference:** +1 task (+0.61 percentage points), a **33.3%
  relative reduction in the observed failure count** (3 failures to 2), or an
  exploratory **1.5× failure-count ratio**. This is not a speed multiplier.
- **Uncertainty:** paired bootstrap risk-difference 95% CI is **0.0 to +1.83
  percentage points**; exact two-sided McNemar **p = 1.0** with one discordant
  task. At 164 tasks and near-ceiling baseline accuracy, the run is not
  statistically conclusive and must not be marketed as a 5–10× or 50× uplift.
- **What changed:** the single discordant task was `HumanEval/39`. Its shared
  initial answer already passed hidden tests. Baseline's generic self-review
  rewrote it into an implementation that timed out; treatment received Second
  Judge feedback with high correctness but low spec-match confidence and kept
  the exact passing code. The observed benefit is therefore **preventing one
  self-review regression**, not rescuing a wrong first answer. Judge feedback
  did not automatically approve it: the action was `escalate`.
- **What did not change:** both arms still failed `HumanEval/116` and
  `HumanEval/145`. Task 145 hit the 8,192-token reasoning ceiling in both arms
  (and on both shared/follow-up attempts); task 116 hit it on the shared first
  attempt and baseline's second attempt, while treatment's second attempt
  produced a wrong algorithm. Baseline's third failure was the task 39 timeout.
  These are not clean algorithmic comparisons at a larger output budget.
- **Judge behavior:** across 322 successful review calls, final review actions
  were 14 `auto`, 67 `review`, and 82 `escalate` for 163 tasks with an emitted
  code candidate; task 145 emitted no code and therefore had no review call.
  No `auto` approval failed hidden tests. Reviews were conservative because the
  benchmark supplies no test evidence to the judge.
- **Cost tradeoff:** the shared phase used 149,161 solver tokens ($0.054616).
  The final run used **911,716 actual tokens** total (shared initial once, both
  second turns, 420,580 judge tokens). Solver-reported spend was **$0.143103**;
  adding the conservative judge estimate gives roughly **$0.159** for the final
  run. Treatment used about **2.32×** the standalone tokens of baseline and an
  estimated **7.5%** more standalone dollars for one extra pass.

### Honest scope

This is one HumanEval run, one solver snapshot, one judge model, and a
harness-mediated `secondjudge_review` feedback loop. It is not a full
repository coding-agent benchmark, does not test other models or judges, and
does not establish a repeatable uplift beyond this sample. HumanEval is public
and partly saturated for this solver. Earlier development runs used the same
dataset and budget but are excluded from the final evidence because they either
truncated reasoning at 2,048 tokens or generated independent attempt-1 outputs
per arm. Including those discarded attempts and the 16-task pilot, development
burned roughly **2.95M tokens / $0.48 estimated**; the clean final result above
is the 911,716-token run.

Reproduce with:

```bash
npm run build
node --use-system-ca bench/outcome.mjs --pilot 16 --out bench/results/outcome-pilot
node --use-system-ca bench/outcome.mjs --out bench/results/outcome-full
```

`OPENROUTER_API_KEY` is required. Defaults stop at 3M counted tokens or a $2
estimated-spend ceiling. Keep `npm run bench` for internal regression checks;
it is not outcome evidence.

## ClassEval single-arm outcome benchmark — 2026-12-18 (JM-85)

HumanEval is saturated for this solver (98.2% baseline), so it cannot show
meaningful headroom. This benchmark uses **ClassEval**, a public 100-task
class-level Python benchmark: each task supplies a class skeleton with
docstrings and requires a complete class implementation, graded by the
official unittest suites.

- **Dataset:** [`FudanSELab/ClassEval`](https://github.com/FudanSELab/ClassEval),
  pinned to commit `e22643b9f1c9df889886e38b47d54d845d9b4658`. Dataset SHA-256:
  `50a1ac0e4d0c238573c10c0ab11feae00b14a80ae9e4c9cc28148707ecf0b6a2`.
  License: MIT (`bench/datasets/ClassEval-LICENSE.txt`).
- **Valid set:** 97 of 100 tasks. `ClassEval_17` (2024 date assumptions),
  `ClassEval_31` (platform-dependent exact float equality), and `ClassEval_48`
  (hardcoded author hostname) are excluded because their official reference
  solutions fail on this environment. All 97 remaining reference solutions
  pass the grader.
- **Solver:** `deepseek/deepseek-v4.1-flash-1214`, temperature 0, max 8,192
  tokens per call, two solver calls.
- **Judge:** `jev-1.16.0` through the compiled Second Judge MCP server
  (`secondjudge_review`).
- **Grading:** official ClassEval unittest suites in a separate Python
  subprocess with a minimal environment and 20-second timeout. Hidden tests are
  never sent to the solver or judge.
- **Harness:** [`bench/outcome-classeval.mjs`](../bench/outcome-classeval.mjs);
  raw traces and machine-readable results are under
  [`bench/results/classeval-full-baseline-2026-12-18`](../bench/results/classeval-full-baseline-2026-12-18/REPORT.md)
  and
  [`bench/results/classeval-full-treatment-2026-12-18`](../bench/results/classeval-full-treatment-2026-12-18/REPORT.md).

### Single-arm logic

Only the Second Judge treatment needs to be run. It is compared with an
already-known baseline score—either a supplied score (`--baseline-passes N
--baseline-n M`) or a previously recorded `summary.json` (`--baseline`). No
paired baseline run is required. For this recorded run, no published score for
this pinned DeepSeek checkpoint and exact 97-task subset was available, so the
baseline was established once with the identical prompt, parameters, and
grader; the treatment run then reused that fixed reference.

### Results

| Metric | Known baseline | Second Judge treatment |
| --- | ---: | ---: |
| Hidden-test pass rate | **52/97 (53.6%)** | **53/97 (54.6%)** |
| Wilson 95% CI | 43.7%–63.2% | 44.7%–64.2% |
| Failures | 45 | 44 |
| False completions | 38 | 38 |
| Judge final actions (auto / review / escalate) | n/a | 0 / 3 / 88 |
| Judge auto-approvals that failed | n/a | 0 |
| Counted tokens | 874,994 | 1,299,687 |
| Estimated cost | $0.278897 | $0.284330 |
| Mean / median / p95 task time | 36.70 / 29.09 / 86.78 s | 38.34 / 32.70 / 82.68 s |

### What the result means

- **Observed difference:** +1 task (+1.03 percentage points), or a 2.2%
  relative reduction in the observed failure count (45 to 44). This is
  exploratory and unpaired; it is **not** a demonstrated performance multiplier.
- **Attempt analysis:** attempt 1 passed 53 tasks for baseline and 52 for
  treatment; effective final passes were 52 and 53. Both arms had **0 rescues**
  (a first submitted implementation failing, then the final implementation
  passing) and **1 regression** each (`ClassEval_37`).
- **Where the +1 came from:** treatment-only passes were `ClassEval_5`,
  `ClassEval_33`, and `ClassEval_58`; baseline-only passes were
  `ClassEval_13` and `ClassEval_98`. `ClassEval_5` and `ClassEval_58` already
  passed on treatment attempt 1, and `ClassEval_13` and `ClassEval_98` already
  passed on baseline attempt 1. The net difference reflects first-attempt run
  variance, not a rescue caused by the review feedback.
- **Judge behavior:** across all 166 successful judge calls, the action was
  `escalate` 160 times and `review` 6 times, never `auto`. The review payload
  exposed scores, confidence, and reason codes rather than a concrete defect
  description, so the feedback gave the solver little actionable signal to fix
  a wrong implementation.
- **Why this matters:** ClassEval has real headroom (53.6% baseline), unlike
  HumanEval. But the current `secondjudge_review` feedback loop did not improve
  the outcome on this run. Do not market this result as a 5–10× or 50× uplift.

### Honest scope

This is one solver snapshot, one judge model, one prompt loop, and 97 public
tasks. It measures a harness-mediated review-and-revision workflow, not an
autonomous repository agent. The three excluded tasks and the 97-vs-100
denominator mean these figures are not directly comparable to a published
100-task leaderboard without checking the exact task set and grader.

Reproduce (one new treatment run against a known baseline score):

```powershell
npm run build
node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline-passes 40 --baseline-n 100 --baseline-source "published baseline" --python .venv-bench\Scripts\python.exe --out bench/results/classeval-treatment
```

Or establish the pinned baseline once and reuse it:

```powershell
node --use-system-ca bench/outcome-classeval.mjs --arm baseline --python .venv-bench\Scripts\python.exe --out bench/results/classeval-baseline
node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline bench/results/classeval-baseline/summary.json --python .venv-bench\Scripts\python.exe --out bench/results/classeval-treatment
```

`OPENROUTER_API_KEY` is required. Defaults stop at 2.5M counted tokens or a $2
estimated-spend ceiling. Use `--pilot N` or `--limit N` for a deterministic
subset and `--resume <dir>` to continue an interrupted run.

## Internal release scorecard — 2026-12-17 (JM-79)

Measured from the JM-79 working tree based on `f9f958b`: Windows 11 x64,
Node `v24.23.0`. Raw JSON:
[`bench/results/latest.json`](../bench/results/latest.json). Harness:
[`bench/release.mjs`](../bench/release.mjs).

`npm run bench` is key-free. It drives the compiled server over stdio while a
loopback compatible endpoint returns controlled answers, and it excludes ambient
provider credentials from the child environment.

### Controlled protocol scorecard

| Category | Passed | What it verifies |
| --- | ---: | --- |
| Capability | 13/13 | One representative call per `secondjudge_*` tool |
| Workflows | 3/3 | Screen→verify→review→gate, find→rerank→classify→compare→decide, and trajectory guard policy |
| Fail-closed | 9/9 | Missing/malformed answers, non-argmax choice, gate contradiction, trajectory refusal, and strict schema rejection |
| **Total** | **25/25** | **Controlled checks completed in 35.0 s; 13/13 tools listed and covered** |

The run verified, among other contracts:

- all 13 tools listed by the compiled MCP server and exercised through the
  client boundary;
- two-claim verification, clean screening, retrieval ordering, classification,
  verbatim regex extraction, audit, review, completion gating, comparison,
  decisions, and trajectory typed answers with evidence spans;
- malformed probability answers became `invalid_response` with no label or
  `auto` flag;
- missing screening answers required `review`, and missing verification
  answers became `unknown`;
- a contradicted completion claim escalated the gate;
- trajectory refusal and malformed answers both produced `guard.action = review`;
- an unknown top-level input key was rejected with zero provider requests.

**Limits:** controlled answers verify translation, validation, composition, and
fail-closed behavior. They do not measure live model accuracy, reasoning
quality, provider uptime, or live model latency.

### Runtime appendix

The scorecard also ran the existing runtime harness with 20 samples per tool:

| Metric | Result |
| --- | ---: |
| stdio startup cold / warm median | 265.1 / 271.2 ms |
| HTTP boot / total median | 245.4 / 363.3 ms |
| Local tool p50 range (8 tools) | 8.2–9.3 ms |
| `secondjudge_extract` local p50 | 9.0 ms |
| Transport p50, stdio / HTTP | 10.6 / 23.8 ms |
| HTTP minus stdio p50 | +13.2 ms |
| HTTP throughput, 30 ms provider delay, c=1 / 4 / 8 / 16 | 15.9 / 64.4 / 122.1 / **188.1** calls/s |
| stdio throughput, 30 ms provider delay, c=1 / 16 | 21.2 / **298.7** calls/s |
| RSS after transport load, stdio / HTTP | 95.3 / 113.4 MB |

These figures are machine-specific. They are useful as a reproducible local
baseline and as the runtime context beside the capability scorecard, not as a
live-provider quality claim.

## Runtime baseline — 2026-12-16 (T21)

Measured build: commit `b3ec18b` (Second Judge after T18-T20 rename and neutral docs).
Environment: Windows 11 x64, Node `v24.23.0`, local loopback mock for local suites; OpenRouter Decisions API for live calls.
Raw JSON: [`bench/results/2026-12-16-baseline.json`](../bench/results/2026-12-16-baseline.json). Harness: [`bench/run.mjs`](../bench/run.mjs).

The T21 benchmark adds no runtime optimization, so the tool behavior and the Phase 3 quality battery are unchanged from the pre-benchmark build. Re-run `npm run eval:phase3` after T22/T23 runtime changes before adopting them.

## Startup

Five fresh processes per transport. "Cold" is the first run; the median is warm-OS-cache.

| Transport | Metric | Cold / first run | Warm median |
| --- | --- | ---: | ---: |
| stdio | spawn + MCP handshake | 183.2 ms | 181.4 ms |
| stdio | `tools/list` | 10.7 ms | 9.6 ms |
| stdio | process start to tools listed | 193.9 ms | 190.4 ms |
| HTTP | server boot to reported URL/health | 205.7 ms | 189.8 ms |
| HTTP | MCP connect | 60.9 ms | 39.5 ms |
| HTTP | `tools/list` | 34.3 ms | 24.7 ms |
| HTTP | boot + connect + tools listed | 300.9 ms | 255.8 ms |

Server RSS immediately after stdio startup: **75.8 MB**.

## Local tool latency

60 sequential calls per tool over warm stdio against a zero-delay loopback compatible endpoint (all times in ms):

| Tool | p50 | p90 | p99 | mean |
| --- | ---: | ---: | ---: | ---: |
| `secondjudge_probability` | 5.50 | 6.24 | 6.89 | 5.55 |
| `secondjudge_verify` | 5.54 | 6.22 | 7.56 | 5.63 |
| `secondjudge_screen` | 5.56 | 6.99 | 8.03 | 5.80 |
| `secondjudge_classify` | 5.09 | 5.76 | 7.10 | 5.17 |
| `secondjudge_extract` | 25.82 | 30.08 | 42.21 | 27.02 |
| `secondjudge_decide` | 5.99 | 6.87 | 7.87 | 6.03 |
| `secondjudge_review` | 5.39 | 7.03 | 8.73 | 5.72 |
| `secondjudge_gate` | 5.84 | 7.39 | 8.85 | 6.08 |

### Where local time goes

For `secondjudge_verify` over stdio with the loopback mock:

| Component | p50 |
| --- | ---: |
| Full tool call | 5.54 ms |
| Direct provider HTTP round trip (no MCP) | 0.44 ms |
| Server overhead attributed to MCP/validation/translation | **5.10 ms** |
| Same call with a synthetic 50 ms provider delay | 62.41 ms (delta +56.87 ms) |

- **Provider/network time dominates live calls.** Live OpenRouter calls are 400-600 ms; the local non-provider overhead is about 5 ms (roughly 1-2%).
- **`secondjudge_extract` is the outlier locally**: ~20 ms slower than every other tool, consistent with spawning the regex worker for a call. It is a clear T22 candidate for worker reuse/lazy loading.
- **HTTP costs about 8.2 ms more p50 than stdio** for the same tool: stdio 5.65 ms vs HTTP 13.71 ms (mock provider delay 0).

## Transport overhead and throughput

Throughput uses a synthetic 30 ms provider delay, 32 calls per measurement:

| Transport | c=1 | c=4 | c=8 | c=16 |
| --- | ---: | ---: | ---: | ---: |
| HTTP (calls/s) | 20.3 | 68.6 | 126.2 | 194.6 |
| stdio (calls/s) | 21.7 | — | — | 331.6 |

HTTP concurrency scales 9.6x from c=1 to c=16; stdio reaches 331.6 calls/s at c=16. The server's default max concurrency is 16.

RSS after transport load: stdio **93.4 MB**, HTTP **111.1 MB**; RSS after the longer tool-latency loop ranged **75.4 → 118.7 MB** without a forced GC. These are baseline numbers for the T22 footprint audit.

## Live provider latency, tokens, and cost

Warm stdio server, `SECONDJUDGE_PROVIDER=openrouter`, 8 measured calls per model (5 `secondjudge_probability`, 3 `secondjudge_classify`) after one warmup call:

| Requested model | Resolved model | Status | p50 | p90 | Mean input tokens/call | Output tokens | Est. cost (8 calls) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `google/gemini-decision-2` | `google/gemini-decision-2-20261215` | `verified` | 513.2 ms | 595.2 ms | 187.3 | 0 | $0.000150 (~$0.0188/1k calls) |
| `liquid/d1.3-ultra` | `liquid/d1.3-ultra-20261130` | `verified` | 415.8 ms | 443.8 ms | 194.3 | 0 | $0.000065 (~$0.0081/1k calls) |

Cost is estimated from the prompt-token rates derived from OpenRouter `usage.cost` in `eval/results/phase3-latest.json` ($0 completion cost there); this run's small sample is directional, not a pricing guarantee. RSS after live calls: ~90.9 MB (Gemini) / ~90.6 MB (Liquid).

## Addendum — post-optimization (T23, 2026-12-16)

After adopting the reusable regex worker in `src/lib.ts`, the local benchmark was re-run with the same harness (local suites, 60 samples/tool) and saved to [`bench/results/2026-12-16-post-regex-worker.json`](../bench/results/2026-12-16-post-regex-worker.json):

| Metric | T21 baseline | Post-worker |
| --- | ---: | ---: |
| `secondjudge_extract` local p50 / p90 / p99 | 25.82 / 30.08 / 42.21 ms | **4.94 / 5.61 / 6.20 ms** |
| Other seven tools local p50 range | 5.09-5.99 ms | 4.52-5.36 ms |
| stdio startup cold / warm median | 193.9 / 190.4 ms | 180.5 / 176.4 ms |
| HTTP boot + connect + list median | 255.8 ms | 243.7 ms |
| HTTP / stdio transport p50 | 13.71 / 5.65 ms | 14.56 / 5.89 ms |
| HTTP throughput c16 (30 ms provider) | 194.6 calls/s | 207.7 calls/s |

`secondjudge_extract` now sits with the other local tools (~5 ms); the ~20 ms local outlier is gone. Live provider latency (hundreds of ms) still dominates end-to-end calls.

Quality regression check: Phase 3 battery re-run on this build (`npm run eval:phase3`) produced the same direct metrics as the 2026-12-16 baseline report for every available model: Jev 1.14, Clef 2, Liquid d1.3 Ultra and Gemini Decision Latest all 240/240 valid; MCP strict results Jev 48/51 (baseline), Clef/Liquid/Gemini 51/51; Drex v2.0 remained blocked at 404 as before.

## Takeaways for T22

1. Provider latency is ~98% of an end-to-end live call; local optimization cannot move live latency much beyond a few milliseconds per call.
2. `secondjudge_extract`'s ~20 ms regex-worker overhead is the largest local optimization target.
3. HTTP adds ~8 ms p50 per call but scales cleanly with concurrency; stdio is faster for single-call throughput.
4. The server footprint baseline is ~76 MB idle RSS; after-load spikes to ~119 MB warrant a lazy-loading / dependency audit in T22.

## Addendum — runtime efficiency and distribution (JM-30, 2026-12-16)

Raw JSON: [`bench/results/2026-12-16-jm30-baseline.json`](../bench/results/2026-12-16-jm30-baseline.json) and [`bench/results/2026-12-16-jm30-post.json`](../bench/results/2026-12-16-jm30-post.json). Analysis: [`docs/RUNTIME-EFFICIENCY.md`](RUNTIME-EFFICIENCY.md).

After moving to local question constructors (removing `@typesafe-ai/sdk` from production), lazy-loading provider transports, enabling Node's compile cache, and adding explicit `stdio`/`http` CLI modes:

| Metric | JM-30 baseline | JM-30 post |
| --- | ---: | ---: |
| stdio cold / warm median total | 201.9 / 184.3 ms | 186.0 / 178.8 ms |
| HTTP boot / total median | 183.8 / 255.5 ms | 169.0 / 250.4 ms |
| stdio / HTTP startup RSS | 82.1 / 92.8 MB | 83.1 / 93.3 MB |
| local tool p50 range | 4.45–5.48 ms | 4.83–5.90 ms (noise) |
| HTTP throughput c=16 | 236 calls/s | 230 calls/s (noise) |

A minimal Rust stdio probe measured 11.3 ms handshake + `tools/list` at 4.3 MB RSS versus Node's 182.5 ms / 83.4 MB, but Node's local tool overhead is only ~5 ms against 400–600 ms provider calls. Rust was evaluated and rejected for now; Bun 1.4.5 still connected slower than Node (338.9 ms vs 161.6 ms).
