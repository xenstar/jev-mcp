# Benchmark harness

Repeatable performance baseline for Second Judge. See [docs/BENCHMARKS.md](../docs/BENCHMARKS.md) for the recorded 2026-12-16 run and findings.

## Run

```bash
npm run build
npm run bench                         # local-only suites, writes bench/results/latest.json
node bench/run.mjs --live             # also calls OpenRouter (requires OPENROUTER_API_KEY)
node bench/run.mjs --samples 100 --out bench/results/my-run.json
```

`npm run bench` needs no API key: it starts a loopback mock of the compatible decision endpoint and points a fresh server process at it.

## What it measures

- **Startup**: five fresh stdio processes (spawn + MCP handshake + `tools/list`) and five fresh HTTP servers (boot until `/health`, MCP handshake, `tools/list`).
- **Tool latency**: 60 sequential calls per tool for eight representative tools (p50/p90/p99), plus direct loopback provider RTT and a synthetic 50 ms provider-delay decomposition.
- **Transports**: stdio vs stateless HTTP with zero provider delay, and throughput at concurrency 1/4/8/16 with a 30 ms provider delay.
- **Live** (`--live`): `secondjudge_probability` and `secondjudge_classify` against OpenRouter models `google/gemini-decision-2` and `liquid/d1.3-ultra`; records resolved model/status, latency, token usage, and estimated cost using the OpenRouter `usage.cost` rates captured in `eval/results/phase3-latest.json`.
- **Memory**: server process RSS at startup and after load.

The harness uses the compiled `dist/` entrypoint and the same `@modelcontextprotocol/client` package as the test suite.
