# Runtime efficiency, Rust evaluation, and single-install distribution (JM-30)

Date: 2026-12-16.

## Short answer: should this be rewritten in Rust?

**Not now.** A native Rust binary would cut the process floor dramatically, but the
actual local work is already small compared with provider latency:

- A minimal std-only Rust MCP stdio probe (`bench/prototypes/rust-mcp-probe.rs`)
  completed `initialize` + `tools/list` in **11.3 ms** with **4.3 MB** RSS.
- The full Node server completed the same handshake in **182.5 ms** with
  **83.4 MB** RSS.
- However, the Node server's local tool overhead is only **~5 ms p50 over stdio**
  (and ~13.5 ms over HTTP), while a live provider call is **~400–600 ms**.
  Rewriting would remove roughly 1–2% of live end-to-end latency while risking
  tool semantics that are expensive to reproduce: JavaScript regex lookarounds/
  backreference behavior in the isolated worker, Zod input validation and the
  twelve tool schemas, provider retry/redaction/media rules, both MCP protocol
  eras, HTTP auth/path-token/SSRF guards, and the 300+ test suite.

The Rust figure is a handshake-only **floor**, not a full implementation benchmark.
**Keep Node >=22 LTS.** Revisit a native rewrite only if many independent stdio
processes make per-process RSS dominant (use the shared HTTP mode below first), or
if provider latency drops enough that local overhead becomes material.

## Prototype measurements

Raw results: [`bench/results/2026-12-16-rust-probe.json`](../bench/results/2026-12-16-rust-probe.json)
and [`bench/results/2026-12-16-jm30-post.json`](../bench/results/2026-12-16-jm30-post.json).

| Runtime | Handshake + `tools/list` p50 | RSS | Scope |
| --- | ---: | ---: | --- |
| Node 24.23.0 (full server) | 182.5 ms | 83.4 MB | all 12 tools, schemas, providers |
| Rust minimal probe | 11.3 ms | 4.3 MB | stdio handshake + 12 names only |
| Bun 1.4.5 (current build) | connect 338.9 ms, list 22.2 ms | — | slower cold connect than Node; full behaviour not parity-tested |

Bun probe output (current build, `bench/prototypes/runtime-probe.mjs`):
`connect 338.9 ms` vs Node `161.6 ms`; `list 22.2 ms` vs `19.8 ms`;
`extract_match 58.3 ms` vs `69.3 ms` (first-call worker warm-up variance), zero-match
1 ms for both. This agrees with the T22 finding: Bun is not a drop-in win and
remains unvalidated across the full suite.

## What changed (adopted, all in Node)

1. **Single install, multiple launch modes.** The same npm package/bin now has an
   explicit CLI:
   - `secondjudge-mcp` or `secondjudge-mcp stdio` — stdio, one process per client.
   - `secondjudge-mcp http` or `secondjudge-mcp serve` (or the legacy `--http`) — one
     shared stateless HTTP server at `/mcp` (plus `/health`) for many concurrent
     users/clients.
   - `secondjudge-mcp --help` and `--version` exit without loading the MCP SDK.
   - `SECONDJUDGE_MCP_TRANSPORT=http` remains supported; an explicit `stdio` argument
     overrides an ambient HTTP transport.
2. **Built-in Node compile cache.** `src/index.ts` enables
   `node:module.enableCompileCache()` (feature-detected for older Node 22.x) before
   dynamically importing the MCP SDK/server, so repeated stdio spawns reuse
   bytecode. Failures are ignored if the temp directory is unavailable.
3. **Smaller startup path / dependency tree.** Replaced the three one-line
   `@typesafe-ai/sdk` question builders with local validated constructors in
   `src/questions.ts`, and lazy-load `src/provider.ts` on the first tool call.
   `@typesafe-ai/sdk` is removed from production dependencies (8 → 7 production
   packages, ~0.32 MB less).
4. **One shared process for concurrent users.** Stateless HTTP keeps no sessions,
   serves 2025-era and 2026-07-28 clients, and passed a new test with four clients
   listing tools concurrently from one process. At 30 ms mock provider delay, one
   HTTP process handled **230 calls/s at concurrency 16** (baseline 236, within
   run noise). Memory math is the real multi-user win: one HTTP process is
   ~93 MB at idle vs ~83 MB **per** stdio process; ten independent stdio clients
   would be ~830 MB vs ~93 MB for one shared server.

## Benchmark baseline vs post

Same machine, Node 24.23.0, Windows 11, local loopback mock, 60 samples.
Raw JSON: [`2026-12-16-jm30-baseline.json`](../bench/results/2026-12-16-jm30-baseline.json)
and [`2026-12-16-jm30-post.json`](../bench/results/2026-12-16-jm30-post.json).

| Metric | Baseline | Post | Change |
| --- | ---: | ---: | --- |
| stdio cold total | 201.9 ms | 186.0 ms | −7.9% |
| stdio warm median total | 184.3 ms | 178.8 ms | −3.0% |
| HTTP boot median | 183.8 ms | 169.0 ms | −8.0% |
| HTTP total median | 255.5 ms | 250.4 ms | −2.0% |
| stdio startup RSS | 82.1 MB | 83.1 MB | flat/noise |
| HTTP startup RSS (median) | 92.8 MB | 93.3 MB | flat/noise |
| Local tool p50 range | 4.45–5.48 ms | 4.83–5.90 ms | flat/noise |
| HTTP minus stdio p50 | +8.15 ms | +7.97 ms | flat |
| HTTP throughput c=16 | 236 calls/s | 230 calls/s | flat/noise |

Honest interpretation: startup got a modest repeatable win from the compile
cache/lazy imports; steady-state RSS and local call latency are dominated by
Node + MCP SDK/Zod and were effectively unchanged. The largest efficiency win for
multiple users is architectural — run one shared HTTP process rather than one
stdio process per user when clients permit it.

## Single documented install path

```bash
npm install -g secondjudge-mcp@latest
secondjudge-mcp --help
```

Then choose the mode at launch: `secondjudge-mcp` (stdio) or `secondjudge-mcp http`
(shared server). HTTP environment: `HOST`, `PORT`,
`SECONDJUDGE_MCP_AUTH_TOKEN` (required for non-loopback), and optional
`SECONDJUDGE_MCP_MAX_CONCURRENCY` (default 16). The npm package stays the single
distribution path; no separate Rust/Bun binary is required.

## Verification

- `npm run typecheck`
- `npm run build`
- `npm test`
- `npm run bench:runtime` (baseline and post JSON above)
- `rustc -O bench/prototypes/rust-mcp-probe.rs -o bench/prototypes/rust-mcp-probe.exe && node bench/prototypes/rust-probe.mjs`
