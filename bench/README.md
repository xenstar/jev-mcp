# Benchmark harness

There are two different benchmarks:

1. **Paired outcome benchmark (customer evidence):** `npm run bench:outcome`
   runs a public GitHub task set with and without the Second Judge review
   workflow and objectively grades hidden tests.
2. **ClassEval single-arm outcome benchmark:** `npm run bench:classeval` runs
   the public ClassEval class-level Python benchmark with the Second Judge
   treatment and compares it against a known baseline score
   (`--baseline-passes` / `--baseline`).
3. **Key-free release scorecard (internal regression):** `npm run bench`
   verifies MCP contracts, workflows, fail-closed behavior, and runtime
   mechanics with controlled answers. It is not evidence of model uplift.

The recorded results and limitations are in
[docs/BENCHMARKS.md](../docs/BENCHMARKS.md).

## Paired outcome benchmark

```bash
npm run build
npm run bench:outcome -- --pilot 16 --out bench/results/outcome-pilot
npm run bench:outcome -- --out bench/results/outcome-full
```

`npm run bench:outcome` invokes Node with `--use-system-ca`. If invoking the
script directly on Windows PowerShell:

```powershell
node --use-system-ca bench\outcome.mjs --pilot 16 --out bench\results\outcome-pilot
```

`OPENROUTER_API_KEY` must be set. Defaults use
`deepseek/deepseek-v4.1-flash-1214` as both arms' solver and `jev-1.16.0` via
the compiled Second Judge MCP server as the judge. The runner pins
`openai/human-eval` commit `b9453e8f1865df0a0057a1383767caa400acfbcf` and all 164
tasks locally under `bench/datasets/` with a SHA-256 check.

What it does:

- Generates one shared initial solution per task, then branches both arms from
  that exact response. Both arms have equal solver-call ceilings; treatment
  adds the judge calls and review feedback.
- Baseline gets a generic self-review prompt for its second solver call.
  Treatment sends the candidate to `secondjudge_review` through the compiled
  MCP server and feeds the result back for its second call.
- Grades every emitted candidate with the official hidden HumanEval tests in a
  separate Python subprocess with a minimal environment and timeout. Hidden
  tests never go to the solver or judge.
- Persists every prompt, raw model response/reasoning, review payload, grade,
  token count, cost, and timing under `<out-dir>/traces/`, then writes
  `summary.json` and `REPORT.md`.
- Stops on a 3,000,000 counted-token or $2 estimated-spend ceiling by default.
  `--resume <out-dir>` continues missing tasks; `--pilot N` selects a
  deterministic spread across the dataset.

The report includes absolute pass rates, Wilson intervals, paired bootstrap
intervals, exact McNemar p-value, false completions, failure reduction, token
and dollar tradeoffs, and latency. Read the [recorded full run](../docs/BENCHMARKS.md)
for the honest limits: HumanEval is small and public, the solver may be near
ceiling, grading is subprocess isolation rather than an OS security sandbox,
and the benchmark measures a harness-mediated review loop rather than an
autonomous repository agent.

## ClassEval single-arm outcome benchmark

HumanEval is saturated for current DeepSeek Flash checkpoints (the recorded
baseline was 161/164 = 98.2%), so it cannot show meaningful headroom. ClassEval
is a public 100-task **class-level** Python benchmark (`FudanSELab/ClassEval`,
pinned in `bench/datasets/` with a SHA-256 check): each task supplies a class
skeleton with docstrings and requires one complete class implementation, graded
by the official unittest suites.

Because the baseline score can be established once and reused, the runner is
single-arm by default:

```powershell
# Only new run: Second Judge treatment, compared against a known baseline score
node --use-system-ca bench/outcome-classeval.mjs `
  --baseline-passes 40 --baseline-n 100 `
  --baseline-source "published DeepSeek score" `
  --python .venv-bench\Scripts\python.exe `
  --out bench/results/classeval-treatment

# Optional: if no baseline score exists yet, establish it once with the
# identical prompt, parameters, and grader, then reuse its summary.json
node --use-system-ca bench/outcome-classeval.mjs --arm baseline `
  --python .venv-bench\Scripts\python.exe `
  --out bench/results/classeval-baseline
node --use-system-ca bench/outcome-classeval.mjs `
  --baseline bench/results/classeval-baseline/summary.json `
  --python .venv-bench\Scripts\python.exe `
  --out bench/results/classeval-treatment
```

`npm run build` and `OPENROUTER_API_KEY` are required. Thirteen tasks import
third-party packages; create a local venv once:

```powershell
python -m venv .venv-bench
.venv-bench\Scripts\python.exe -m pip install numpy==1.26.4 pandas==2.2.3 scipy==1.13.1 `
  python-docx openpyxl beautifulsoup4 gensim nltk PyPDF2 reportlab pillow
.venv-bench\Scripts\python.exe -c "import nltk; [nltk.download(p, download_dir=r'.venv-bench\share\nltk_data', quiet=True) for p in ['punkt','punkt_tab','averaged_perceptron_tagger','averaged_perceptron_tagger_eng','wordnet','omw-1.4']]"
```

Three tasks are excluded from the graded set (97 valid tasks) because their
official reference solutions fail on this machine for environment reasons
unrelated to the solver: `ClassEval_17` (2024 dates are no longer upcoming),
`ClassEval_31` (exact float equality differs by platform), and `ClassEval_48`
(hardcoded benchmark-author hostname). All 97 remaining reference solutions
pass the grader. The report records the exclusions explicitly.

- `--arm baseline` runs the solver with a generic self-review turn.
- `--arm treatment` (default) sends the candidate to `secondjudge_review`
  through the compiled MCP server and feeds the compact result back before the
  second solver call.
- `--baseline-passes N --baseline-n M [--baseline-source TEXT]` compares the
  treatment directly with an already-known score, such as 40/100 (unpaired
  comparison; no baseline run is needed).
- `--baseline <summary.json>` compares the treatment with a one-time recorded
  baseline summary. It reports absolute difference and relative failure
  reduction; the baseline must use the same prompt, parameters, and grader for
  a like-for-like comparison.
- `--pilot N` / `--limit N` select a deterministic subset; `--resume <dir>`
  continues missing tasks; token and USD budgets fail closed as in `outcome.mjs`.

## Internal release scorecard

```bash
npm run build
npm run bench                                      # scorecard + runtime appendix
npm run bench -- --runtime-samples 60 --out bench/results/my-run.json
npm run bench -- --skip-runtime                    # controlled checks only
npm run bench:runtime                              # original runtime harness only
node bench/run.mjs --live                           # optional OpenRouter measurements
```

`npm run bench` needs no API key. It starts the compiled stdio server with a
loopback compatible decision endpoint and a loopback trajectory-decisions
endpoint, excluding ambient provider credentials from the child environment.

### Release scorecard details

`bench/release.mjs` runs 25 controlled checks through the real MCP boundary:

- **Capability (13):** one representative call for every documented
  `secondjudge_*` tool, including typed trajectory answers with evidence spans.
- **Workflows (3):** release screening through gating, retrieval through
  decision-making, and the trajectory guard preset with a custom policy.
- **Fail-closed (9):** malformed or missing answers, non-argmax choices,
  contradicted completion claims, trajectory refusals, and an unknown input key
  that must be rejected before any provider request.

The report records pass/fail, observed behavior, provider request count, and
per-check latency. Exit status is nonzero if any check fails or the compiled
server does not list all 13 expected tools.

### Scope and limits

The scorecard verifies protocol translation, schema validation, result
composition, and fail-closed behavior with controlled answers. It does **not**
measure live model accuracy, reasoning quality, prompt adherence, task
completion, provider uptime, or live end-to-end latency. Use
`bench/outcome.mjs` for task outcome uplift and `bench/run.mjs --live` for
runtime measurements.

## Runtime appendix

The release scorecard invokes the original `bench/run.mjs` harness and embeds
its full report under `runtime_appendix`. A compact `runtime_summary` highlights:

- startup to MCP handshake and `tools/list` for stdio and stateless HTTP;
- local tool p50/p90/p99 latency against a zero-delay loopback provider;
- stdio versus HTTP latency and concurrency 1/4/8/16 throughput with a
  synthetic 30 ms provider delay;
- RSS before and after load;
- optional live OpenRouter latency, tokens, cost, and resolved model metadata.

Runtime figures are machine-specific. Compare runs on the same machine and use
the controlled scorecard separately from live quality claims.
