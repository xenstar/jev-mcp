# Lightweight footprint audit and technology evaluation (T22)

Date: 2026-12-16. Build measured: `b48c6a9` (Second Judge 0.15.0).
Measurement box: Windows 11 x64, Node `v24.23.0`, Bun `1.4.5` available for the runtime probe; local loopback providers otherwise. T21 baseline in [`docs/BENCHMARKS.md`](BENCHMARKS.md).

## Footprint snapshot

| Metric | Measurement |
| --- | ---: |
| npm tarball (`npm pack --dry-run`) | 110,298 bytes (~108 KB) |
| Unpacked package | 425,996 bytes (~416 KB), 31 files |
| Source maps inside package | 123,294 bytes (~29% of unpacked) |
| `dist/` output | ~0.30 MB |
| Direct runtime dependencies | 5 |
| Full production dependency tree | 8 packages |
| Full tree including dev dependencies | 42 packages |
| Full `node_modules` (dev + prod) | 55.1 MB |
| Production-only install (`npm ci --omit=dev --ignore-scripts`) | 15.79 MB `node_modules` / 15.81 MB total, ~1.65 s |
| Build (`tsc`, TypeScript 7.0.2 native) | ~0.57 s |
| Idle server RSS after stdio startup (T21) | 75.8 MB |
| RSS after transport load (T21) | 93.4 MB stdio / 111.1 MB HTTP |
| RSS after tool-latency loop, no forced GC (T21) | 75.4 → 118.7 MB |
| Import-only probe: bare Node / `dist/server.js` | 16.1 ms / 49.2 MB → 158.0 ms / 70.4 MB |

Production tree (8 packages, ~15.79 MB on disk): `@modelcontextprotocol/server` 6.70 MB, `zod` 5.86 MB, `@modelcontextprotocol/core` 1.31 MB, `hono` 1.25 MB, `@typesafe-ai/sdk` 0.32 MB, `@modelcontextprotocol/node` 0.15 MB, `@hono/node-server` 0.13 MB, `@jkudish/jev-agent-tools` 0.07 MB.

Dev-only packages are 34 of 42 and ~39.3 MB of `node_modules`, dominated by the platform-native TypeScript compiler (`@typescript/typescript-win32-x64` 27.05 MB) and `@modelcontextprotocol/client` 6.97 MB (tests/benchmarks). None of that ships to consumers.

### Import-time probe (warm OS, single run each)

| Import | Time | RSS |
| --- | ---: | ---: |
| bare Node process | 16.1 ms | 49.2 MB |
| `zod` | 63.9 ms | 57.4 MB |
| `@typesafe-ai/sdk` | 6.4 ms | 50.2 MB |
| `@jkudish/jev-agent-tools` | 6.7 ms | 50.1 MB |
| `@modelcontextprotocol/server` | 103.7 ms | 68.0 MB |
| full `dist/server.js` | 158.0 ms | 70.4 MB |

Most import cost is Node plus the MCP SDK/Zod stack; the provider SDKs and wire package are small. Startup is ~190 ms end-to-end over stdio (T21), dominated by process spawn + SDK import; per-call work is then ~5-6 ms local unless provider-bound.

## What is heavy, redundant, or optional?

- **Zod (5.86 MB) is not redundant even if this package stopped using it.** `@modelcontextprotocol/server` and `@modelcontextprotocol/core` both depend on `zod ^4.2.0`; replacing our own imports with Zod Mini, Valibot, or hand-written checks would still leave Zod in the tree and add rewrite risk. There is one deduplicated `zod 4.6.7`.
- **`hono` + `@hono/node-server` + `@modelcontextprotocol/node` (~1.5 MB) are HTTP-only and already lazy-loaded.** `src/index.ts` dynamically imports `./http.js` only for `--http` / HTTP mode, so the stdio path never loads Hono. Keep them for the stateless HTTP transport.
- **Provider SDKs and HTTP client are already minimal.** `@typesafe-ai/sdk` and `@jkudish/jev-agent-tools` are ~0.39 MB combined; provider transports use Node's built-in `fetch` (undici). No axios/ky/got dependency exists to remove.
- **`@modelcontextprotocol/client` and the TypeScript native compiler are dev-only.** The client is needed for tests and the benchmark harness; TypeScript 7 native is the reason builds take ~0.57 s. Consumers installing with `--omit=dev` do not pay for them.
- **Source maps are ~29% of unpacked bytes.** Turning them off would shrink the tarball slightly but has zero runtime/memory effect and hurts debugging; not recommended unless package size becomes a goal.
- **Regex worker spawn in `secondjudge_extract` is the one measurable local outlier** (T21 p50 25.8 ms vs 5.1-6.0 ms for other tools, ~20 ms overhead).

## Prototype 1 — reuse the regex worker (recommended for T23)

[`bench/prototypes/regex-worker-reuse.mjs`](../bench/prototypes/regex-worker-reuse.mjs) runs the same regex job as `src/lib.ts` 40 times, fresh worker per call vs one persistent worker receiving messages:

| Path | p50 | p90 | p99 | mean |
| --- | ---: | ---: | ---: | ---: |
| Fresh worker per call | 16.87 ms | 17.53 ms | 19.06 ms | 17.01 ms |
| Reused worker | 0.09 ms | 0.11 ms | 0.15 ms | 0.09 ms |

Projected effect: `secondjudge_extract` local p50 drops from ~25.8 ms to ~6-8 ms (about 20 ms saved per tool call locally). Live impact is small (~4% of a ~500 ms Gemini call, ~5% of a ~416 ms Liquid call) because provider latency dominates.

Safety/compatibility requirements before adopting:
- Keep regex execution off the main thread; do not replace the worker with an in-process `RegExp`.
- One job in flight per worker; queue additional requests. Run each job with local `RegExp`/`Set` state so no pattern state crosses requests.
- On timeout or caller abort, settle that job immediately, terminate the worker (the only reliable way to stop a catastrophic backtrack), and lazily spawn a replacement for queued/new jobs. Do not cancel unrelated queued jobs.
- Keep the worker `unref()`-ed while idle so importing/using the package cannot keep a CLI process alive.
- Add tests for concurrent queueing, abort before start, abort mid-run (including a following request still succeeding), timeout recovery, and no leaked worker handles.

Verdict: **adopted in T23.** `src/lib.ts` now uses one reusable, `unref()`-ed worker with a serial job queue, 30-second idle expiry, and terminate-and-respawn on timeout/abort/error. New unit tests cover concurrent queueing, invalid-pattern recovery, timeout recovery, and abort followed by a successful request (full suite 310/310 pass). Post-change benchmark (`bench/results/2026-12-16-post-regex-worker.json`): `secondjudge_extract` local p50 dropped from 25.82 ms to **4.94 ms** (p90 30.08 → 5.61 ms), now in line with the other tools (~4.5-5.4 ms p50).

## Prototype 2 — alternative runtime (Bun 1.4.5, not recommended)

[`bench/prototypes/runtime-probe.mjs`](../bench/prototypes/runtime-probe.mjs) runs the compiled server under Node and Bun against the same loopback mock. Basic MCP handshake, `tools/list`, and positive/zero-match `secondjudge_extract` calls succeeded under Bun:

| Runtime | connect | `tools/list` | extract with match | extract zero match | Errors |
| --- | ---: | ---: | ---: | ---: | --- |
| Node 24.23.0 | 185.5 ms | 10.8 ms | 72.6 ms | 22.4 ms | none |
| Bun 1.4.5 | 311.6 ms | 11.5 ms | 58.5 ms | 12.7 ms | none |

Bun was slower to cold-connect here and the full test suite was not validated under it; Node LTS remains the compatibility and support choice, and the workload is provider-bound. **Keep Node.**

## Alternatives researched (current as of 2026-12-16)

| Area | Current choice | Alternatives / status | Recommendation |
| --- | --- | --- | --- |
| Runtime | Node 24.23.0 locally; `engines.node >=22` | Node 22 (Maintenance LTS until 2027-04-30), Node 24 (Maintenance LTS until 2028-04-30), Node 26 (Active LTS since 2026-10-28) per [nodejs/Release](https://github.com/nodejs/Release). Bun 1.4.5 probed above. | **Keep Node + `>=22`.** Optionally add Node 24/26 to CI in T23; no runtime custody change. |
| MCP SDK / transport | `@modelcontextprotocol/server` 2.4.0 + `@modelcontextprotocol/node` 2.1.2; `serveStdio` factory and stateless HTTP handler per [SDK v2 docs](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio) | npm latest is 2.5.0 (client too); no lighter official transport. Hono adapter is already lazy-loaded only for HTTP. | **Keep v2 + stateless HTTP + stdio; no transport rewrite.** A 2.5.0 patch bump can be evaluated separately in T23 with tests/bench; no expected footprint win. |
| Schema validation | `zod` 4.6.7 | Zod Mini is tree-shakable when bundled, and Valibot is much smaller in bundled frontend builds ([Valibot comparison](https://valibot.dev/guides/comparison)), but the MCP SDK requires full Zod `^4.2.0` anyway. | **Keep Zod.** Switching our schemas would not remove the dependency and risks API-validation drift. |
| HTTP client | Built-in `fetch` (undici) with timeout/abort/resilience wrapper | No external HTTP client in the tree; adding one increases install footprint and TLS/proxy divergence. | **Keep built-in fetch.** |
| Build tooling | TypeScript 7.0.2 native `tsc` (`npm run build` ~0.57 s) per [TS 7 announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) | esbuild/tsdown/rolldown could bundle/shrink dist but add dev deps and risk dynamic `import("./http.js")`, worker eval source, and `createRequire("../package.json")`. | **Keep `tsc`.** No bundler adoption. |

## Decision summary

- **Keep:** Node >=22 LTS runtime, MCP SDK v2 (stdio + lazy stateless HTTP), Zod 4, built-in fetch, TypeScript 7 native build.
- **Adopt in T23:** reusable regex worker in `src/lib.ts` (with timeout/abort/queue/isolation tests) — expected ~20 ms local `secondjudge_extract` win.
- **No heavy or redundant production dependency found.** The production tree is 8 packages / ~15.8 MB installed; the package tarball is ~108 KB.
