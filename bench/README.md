# Benchmark harness

Repeatable, key-free release scorecard for Second Judge. The current recorded
run is in [docs/BENCHMARKS.md](../docs/BENCHMARKS.md), with raw JSON in
[`results/latest.json`](results/latest.json).

## Run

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

## Release scorecard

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
measure live model accuracy, reasoning quality, provider uptime, or live
end-to-end latency. Those remain separate concerns; use `bench/run.mjs --live`
and the project evaluation suite for live measurements.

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
