# Changelog

## 0.19.0

### Added

- Added the `secondjudge-mcp update` command with read-only `--check` and `--json` status modes, a global npm upgrade, restart of an existing managed Windows HTTP task, and refresh of existing copied skills. Updated install docs and config examples to use `npx -y secondjudge-mcp@latest` so fresh launches resolve the latest release (JM-86).

### Fixed

- Clarified OpenCode Code Mode tool invocation as `tools.secondjudge.<name>` across plugin reminders, denial text, skill/reference guidance, and OpenCode install docs while preserving bare names for harnesses that expose the tools directly (JM-87).
- Updated `secondjudge_decide` to accept and advertise `priorities` as either a string or a non-empty string array, normalizing arrays to newline-joined text and rejecting empty, blank, non-string, or over-limit values before any model request (JM-88).
- Made Windows update-simulation tests portable on Linux CI by expecting `npm.cmd` and `powershell.exe` for tests that pass `platform: "win32"`.

## 0.18.0

### Added

- Added `secondjudge-mcp connect codex` for a canonical Codex MCP registration with stdio or HTTP transport, credential forwarding by environment-variable name, and cleanup of only proven legacy Second Judge aliases. Hardened Windows install and autostart scripts and added the shared Windows helper (JM-67).

- Enhanced Verification now checks signed receipts before OpenCode marks a Backlog task Done. Evidence cleanup preserves open or uncertain tasks and checks completion age (JM-76).

- Added the paired outcome benchmark `npm run bench:outcome` (JM-81) on the pinned MIT-licensed `openai/human-eval` dataset: shared first solver response, baseline generic self-review versus mandatory compiled-MCP `secondjudge_review` feedback, independent hidden-test grading, raw traces, token/dollar stop controls, Wilson and paired bootstrap intervals, exact McNemar testing, and a reproducible report. The clean 164-task run on DeepSeek V4.1 Flash 1214 passed 161/164 baseline versus 162/164 treatment (one prevented self-review regression; exact McNemar p = 1.0), so it is documented as a small directional result rather than a multiplier claim. The key-free `npm run bench` remains internal regression evidence.
- Added the optional Codex completion gate plugin under `plugins/secondjudge/` and a root Codex marketplace manifest (`.agents/plugins/marketplace.json`). It ships a portable Agent Plugins manifest plus a synchronized `.codex-plugin` compatibility overlay, and ports the OpenCode gate to Codex `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, and `Stop` hooks: blocks Backlog.md Done transitions without an accepted `secondjudge_gate` receipt, injects the Definition of Done gate item after `backlog init`, tracks unjudged edits per session, writes `~/.codex/secondjudge-audit.jsonl`, and stays advisory at Stop unless `SECONDJUDGE_GATE_STRICT=1` is set (respecting `stop_hook_active`). Only adjudicative `secondjudge_gate`, `secondjudge_verify`, and `secondjudge_review` calls clear the unjudged flag; other `secondjudge_*` utility calls still increment `judgeCalls` but do not mark edited work as judged. Tool-name matching handles plain names, `functions.` prefixes, standard `mcp__secondjudge__<tool>` names, and Codex's concatenated `mcp__secondjudgesecondjudge_<tool>` event names. The root manifest declares its hook file under `extensions.com.openai.hooks` so Codex registers the hooks when the OpenAI extension object is present, while the compatibility overlay remains for older clients. The plugin bundles the Second Judge skill and hooks only, with no MCP server, and offline tests cover manifests, helpers, hooks, audit records, and CLI fail-open behavior.
- Clarified mid-task `secondjudge_decide` triggers across the skill, agent instructions, server guidance, docs, and hook reminders so consequential evidence-backed choices get a decision check without flagging deterministic work (JM-81).
- Added an earlier advisory OpenCode decision checkpoint to `examples/opencode-gate/secondjudge-gate.js`. The legacy system-transform and OpenCode 2.x session-context hooks inject one `secondjudge_decide` reminder before the first tool call of each user turn even when no files are dirty, exempt routine/deterministic work, suppress the reminder for the rest of that turn after a completed decide call (other Second Judge calls do not count), and reset on `session.idle`. The existing dirty-change completion reminder and Backlog.md Done gate remain separate and intact. Audit JSONL now records `pre_decision_reminder`, `decision_call`, and per-turn decision state in `session_idle`.

### Fixed

- Raised `secondjudge_decide`'s requirements limit from 3 to 8 and clarified validation/error-shape guidance across the general tools so malformed calls recover cleanly (JM-84).

- Fixed hook transcript path resolution for Windows-style absolute and `cwd` paths on POSIX hosts.

- Fixed Enhanced Verification Git-root detection on Windows to compare canonical paths case-insensitively while preserving exact case-sensitive checks on POSIX.

### Changed: documentation clarity

- Moved the detailed Enhanced Verification and private evidence guide out of the README into [docs/EVIDENCE.md](docs/EVIDENCE.md), leaving a short plain-language overview and link. Clarified that `secondjudge_trajectory` runs only when called, that the post-run trajectory hook is off by default, how to confirm it is recording, and where observations are stored. Qualified the website privacy card in English and Chinese for opt-in local records.

## 0.17.0

### Added: trajectory evaluation

- Added the optional 13th tool, `secondjudge_trajectory`, for evaluating agent trajectories with LangChain's **raven-1 Trajectory Model** (beta) through OpenRouter's Decisions API (`POST /api/v1/decisions`). It accepts LangSmith, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, and ATIF trajectories; enforces the 1-10 question, 5M-token, and 40 MB limits; supports typed `noul`, `choice`, and `score` questions with safe IDs; returns probabilities, confidence, score legends, and evidence spans mapped back into the submitted trajectory; and fails closed on malformed answers, invalid spans, or provider refusals. Configure it independently with `OPENROUTER_API_KEY`, `SECONDJUDGE_TRAJECTORY_MODEL` (default `langchain/raven-1`), `SECONDJUDGE_TRAJECTORY_BASE_URL`, and `SECONDJUDGE_TRAJECTORY_REQUEST_TIMEOUT_MS`.
- Added the deterministic `preset: "guard"` to `secondjudge_trajectory`: four fixed checks (`safe_to_continue`, `failure_mode`, `grounded`, `recovery_quality`) produce a fail-closed recommended `guard.action` (`continue`, `retry`, `review`, or `stop`) with reason, normalized policy, and signals. Invalid or refused projections, missing mode probabilities, and contradictory or low-confidence signals resolve to `review`; optional `guard_policy` can override thresholds and mode lists.
- Added the offline `secondjudge-mcp trajectory-eval` CLI for JSONL or JSON-array trajectory sets: bounded concurrency, guard evaluation, a `secondjudge_trajectory_eval` report with statuses, actions, failure modes, metrics, evidence spans and usage, per-item fail-closed errors, and optional `--baseline` deltas.
- Added the opt-in post-run `secondjudge-mcp trajectory-hook` workflow with multi-harness support: reads Claude Code or Codex Stop payloads, auto-detects transcript formats, or accepts inline/generic JSON/JSONL trajectories; supports optional harness/session/turn/model metadata and `--harness`; prints a compact user-facing mini report in text or `--json` mode; records observations without storing the full trajectory; suppresses stop-hook retry loops via `stop_hook_active`; and is advisory by default, fail-open, and disabled unless enabled with `SECONDJUDGE_TRAJECTORY_HOOK=1` or `--enable`. Optional `--guard` / `SECONDJUDGE_TRAJECTORY_GUARD=1` surfaces guard actions. Added `secondjudge-mcp trajectory-report` to aggregate saved observations into the `secondjudge_trajectory_eval` report shape, plus a generic adapter example for OpenCode V2 and other harnesses.

### Added: Enhanced Verification and evidence

- Added opt-in **Enhanced Verification** (`SECONDJUDGE_ENHANCED_VERIFICATION=true`, disabled by default): the `secondjudge-mcp evidence` CLI provides `init`, `run`, `verify`, and `clean` for private, per-task evidence directories outside the repository, with a signing key, verification key, policy, snapshot hashing, trusted local checks, signed receipts, offline verification, and 15-minute receipt expiry. The MCP server gains no filesystem or execution tools.
- Added local-only and explicitly permitted cloud review paths: local loopback Decisions routing (`SECONDJUDGE_PROVIDER=local` / policy `local`, `POST http://127.0.0.1:8123/decisions`, redirects rejected, no cloud fallback, attachments rejected) and cloud review gated by `SECONDJUDGE_EVIDENCE_SHARING=cloud`. Added `SECONDJUDGE_REQUIRE_ZDR=true` / Vercel zero-data-retention support, secret and sensitive-path filtering, input limits, commit-mode policies that reject unstaged and non-ignored untracked files, cloud receipts bound to provider/model/ZDR/route, and safe `evidence clean --older-than ... --dry-run` cleanup that preserves recent, busy, unknown, and unrelated entries.
- Added the gate preflight helper `scripts/gate-preflight.mjs`: builds `secondjudge_gate` packets from declared commands, extracts and validates counts and exit codes before writing, emits one claim per check with raw evidence, validates UTF-8 file content without U+FFFD, and writes ASCII-safe JSON that preserves emoji through transport. Documented in `docs/gate-preflight.md`.

### Added: hooks, gates, and agent guidance

- Added the optional OpenCode completion-gate plugin under `examples/opencode-gate/` with offline tests: it injects the Backlog.md definition-of-done gate item, blocks unjudged task completion, reminds after unjudged edits, and logs unjudged session ends.
- Made Second Judge calls mandatory-triggered at observable moments (final answers with claims, marking work done, screening untrusted content, and bounded choices), with subagent coverage and plain-language, action-first verdict receipts. Receipts are now truthful: an approved receipt is allowed only after the matching tool actually ran and accepted or verified the work, deterministic checks are evidence rather than judge approval, `Not checked` is required when no check ran, and advisory rules are distinguished from installed hard gates.
- Closed trigger loopholes: before editing or running code with runtime side effects (background work, timers, polling, wake/resume, network calls, device access) or self-invented remedies, agents must call `secondjudge_decide` with binding constraints and existing comments as requirements; "obvious", "small", "standard", "internal", and "bug-fix-only" are not exemptions. Server instructions, schemas, docs, global guidance, and tests carry the same rule.
- Reduced duplicate gate input without losing evidence: `secondjudge_gate` replaces exact duplicate evidence (matching `diff`, `tests`, file diffs, or an earlier evidence item) with structured references reported in `deduplication`, and added opt-in `SECONDJUDGE_MCP_MAX_REQUEST_CHARS` to fail closed before sending oversized serialized decision requests with measured size and remediation.
- Added Windows delayed-logon autostart for the shared HTTP server: `scripts/windows/install-http-autostart.ps1` registers the `SecondJudge-HttpMCP` scheduled task with a configurable delay (default 120 seconds), installs a supervisor that restarts crashed servers, refuses to double-bind the port, rotates logs, and supports `-StartNow` and `-Uninstall`.

### Changed: defaults, install, docs, and website

- Changed the default decision model to Jev 1.16 LTSafe (`jev-1.16.0`, mapped to `typesafe/jev-1.16` on OpenRouter). `jev-latest` remains supported; the 12 general tools keep their model configuration, while `secondjudge_trajectory` is configured separately.
- Hardened installation onboarding with a Node.js 22+ preflight, harness detection, safe credential handling, idempotent rule wiring using `<!-- secondjudge:rule:start -->` / `<!-- secondjudge:rule:end -->` markers, and skill replacement instead of duplication across harness guides.
- Added the Second Judge landing page for GitHub Pages (English and Simplified Chinese, responsive layout, language switches, branded/model/provider assets, and OpenRouter model links), a Simplified Chinese README, refined mobile navigation, and refreshed GitHub About/discovery metadata and package keywords.
- Included the `examples/` workflows and documentation in the npm package, and expanded configuration, tools, install, and agent-policy documentation.

### Fixed and hardened

- Fixed the OpenCode completion-gate plugin to load in OpenCode 2.x: it now exports the required plugin definition (`id` and `setup(ctx)`) alongside legacy server hooks, adapts V2 `execute.before` / `execute.after`, session context, and event subscriptions, accepts both friendly receipt formats, and is covered by offline tests for both generations.
- Hardened post-run trajectory hook path handling and reporting across platforms: tilde expansion for input and policy paths, Windows path handling, bounded policy/transcript handling, and end-to-end coverage of the built `trajectory-report` CLI.
- Hardened evidence verification and cloud receipts: policy `target: "commit"` rejects unstaged and non-ignored untracked files; cloud receipts bind provider, requested model, ZDR requirement/enforcement, and endpoint route; `evidence clean` validates recognized task directories and preserves recent, busy, unknown, and unrelated files; added a mocked Vercel ZDR wire test and expanded unit, mock, provider, hook, and CLI tests.

**Full changelog:** https://github.com/xenstar/second-judge/compare/v0.16.0...v0.17.0

## 0.16.0

- Added the **Ask SJ shortcut**: start a request with `ask sj` or `ask Second Judge` and the skill routes it to the matching one of the twelve tools (for example, `ask sj verify "tests pass" against this log` calls `secondjudge_verify`). The MCP server also advertises the routing in its initialize instructions, and the README includes examples for all twelve tools; no thirteenth tool is added.
- Runtime/packaging: unified the single `secondjudge-mcp` install around explicit `stdio` and `http`/`serve` modes (plus `--help`/`--version`), enabled Node's built-in compile cache before loading the MCP SDK, lazy-loaded provider transports, and replaced the `@typesafe-ai/sdk` question-builder import with local constructors (removing one production dependency). Startup improved ~3% stdio warm / ~8% HTTP boot; steady-state RSS and local tool latency are unchanged within noise. Shared stateless HTTP remains the multi-user option (one ~93 MB process for concurrent clients). Rust/native evaluation and measurements are in `docs/RUNTIME-EFFICIENCY.md`; no rewrite was adopted because provider latency dominates and the JS behavior surface is large.
- Added optional multimodal `media` attachments to all twelve tools: `text`, `image`, `audio`, `video`, and `pdf` content parts are validated and forwarded as top-level state array parts to OpenRouter (and compatible multimodal endpoints), with `label` text, base64/data-URL/HTTPS support, per-type limits, and provider/model capability notes in the README. `secondjudge_screen` can screen media without `text`. Unsupported providers fail clearly instead of silently degrading media to text.
- Performance: `secondjudge_extract` now reuses a warm regex worker instead of spawning a fresh worker per call. Timeout and cancellation still terminate the worker immediately, and the next request lazily starts a replacement; idle workers exit after 30 seconds. Local `secondjudge_extract` p50 dropped from 25.8 ms to 4.9 ms in the 2026-12-16 benchmark (`docs/BENCHMARKS.md`).
- Released as **Second Judge** (npm package and bin `secondjudge-mcp`, MCP server name `secondjudge-mcp`, skill `secondjudge`). All twelve tools use the `secondjudge_*` prefix and product-owned environment variables use `SECONDJUDGE_*`. This is a hard rename with no legacy aliases; provider-owned model slugs and API keys remain unchanged.
- Added the Phase 3 evaluation harness (`eval/`, `npm run eval:phase3`) and report (`eval/PHASE3-REPORT.md`): 80 direct decision items across noul/choice/score plus five MCP tools end-to-end, three repeats per model, recording accuracy, Brier, log loss, MAE, validity, latency, and OpenRouter cost.
- Evaluated `~google/gemini-decision-latest` (OpenRouter, resolves to `google/gemini-decision-2-20261215`): 240/240 valid, 100% top-label accuracy, 51/51 MCP e2e with zero errors; promoted to `verified` alongside `liquid/d1.3-ultra` while Liquid remains the lower-cost default. Four-model run (Jev 1.14, Clef 2, Drex v2.0, Liquid d1.3 Ultra): Liquid d1.3 Ultra came out best overall (98.8% top-label accuracy, noul/score Brier 0.0005/0.0012, 35% cheaper than Jev, 51/51 MCP e2e) and was promoted to `verified`; Clef 2 is a mixed specialist (perfect noul/choice, weaker score calibration, ~5.2x cost) and remains `available`; Drex v2.0 trails Jev and is `available`. Jev 1.14 remains the default model. Added `nace-ai/drex-v2.0` to the known-model registry as `available`.
- Added an `openai-decisions` provider for generic OpenAI-format Decisions endpoints: configure `SECONDJUDGE_PROVIDER=openai-decisions`, `SECONDJUDGE_API_BASE_URL` (base URL or full `/decisions` URL), `SECONDJUDGE_API_KEY`, and `SECONDJUDGE_MCP_MODEL`. The adapter translates Jev questions to the OpenAI Decisions dialect (predicate/choice/score) and normalizes ordered answers back (including refusals and score answers without per-level probabilities), so marketplaces such as Surplus Intelligence and OpenAI's own Decisions API work with just a link, key, and model name. Chat Completions endpoints are intentionally not used.
- Made `SECONDJUDGE_MCP_MODEL` model-agnostic for OpenRouter's Decisions API: bare Jev aliases and versions keep their existing `typesafe/` mapping and default, while any provider-qualified slug (for example `google/gemini-decision-1` or `perplexity/pplx-decider-flash-v1.3:free`) reaches OpenRouter unchanged. Added a small typed model-profile registry and `model_status` (`verified` | `available` | `unverified`) to every tool result and startup log; model selection is resolved once in `src/env.ts`, and tools no longer read model environment variables directly.
- Added direct Cloudflare Workers AI routing for Cloudflare's Clef models (`clef`, `clef-flash`, and `cloudflare/...` slugs) while keeping the existing Jev alias mapping.
- Documented the existing `compatible` provider path to OpenRouter for zero-code access to non-Jev decision models.

> Historical notes below describe releases under the original package name; they use the pre-rename `jev_*` tool names and `JEV_*` environment variables.

## 0.15.0

- Clarified `spec_match` scoring in `jev_review` and `jev_gate`: 0 means the task was not accomplished, 1 means it was accomplished but misses a required detail or adds material unrequested scope, and 2 means every explicit requirement and boundary is met without material unrequested scope. Per-file scoring considers only each file's responsibilities. Scores may shift slightly; thresholds and weights are unchanged. Thanks to [xenstar](https://github.com/xenstar) for [#67](https://github.com/jkudish/jev-mcp/pull/67).

## 0.14.8

- Updated locked Hono and Node HTTP adapter dependencies to address upstream security advisories. These lockfile updates do not enforce a minimum in consumers’ existing lockfiles.

## 0.14.7

- Updated the repository's locked Hono dependency to 4.13.14 and `@hono/node-server` to 2.1.5, including its static-file middleware fix. This package does not use that middleware; these lockfile updates do not enforce a minimum in consumers' existing lockfiles.

## 0.14.6

- Updated MCP SDK to 2.4.0 and Node adapter to 2.1.2.

## 0.14.5

- Updated the repository's locked Hono dependency to 4.13.13. No tool behavior changes; this does not enforce a Hono minimum in consumers' existing lockfiles.

## 0.14.4

- Updated TypeSafe SDK to 0.7.0; no tool behavior changes.

## 0.14.3

- Updated Zod to 4.6.7.

## 0.14.2

- Updated jev-agent-tools to 0.2.1 and Zod to 4.6.6. MCP's per-tool validation rules are unchanged.

## 0.14.1

- OpenRouter: token-limit rejections report `OpenRouter decisions API 400 (max_tokens_exceeded)`; unknown error types and all upstream text stay hidden. Via [#57](https://github.com/jkudish/jev-mcp/pull/57) by [@nicolas-found42](https://github.com/nicolas-found42).

## 0.14.0

- OpenRouter: `jev-latest` uses `~typesafe/jev-latest`, an explicit alias is no longer double-prefixed, and results report the returned snapshot. Explicit pins are unchanged. Reported in [#55](https://github.com/jkudish/jev-mcp/issues/55).
- Vercel: opt-in Gateway zero-data-retention routing with `JEV_VERCEL_ZERO_DATA_RETENTION=1`, via `@jkudish/jev-agent-tools` 0.2.0 ([jev-agent-tools#7](https://github.com/jkudish/jev-agent-tools/pull/7)). Docs via [#56](https://github.com/jkudish/jev-mcp/pull/56) by [@lloydsilvertwo](https://github.com/lloydsilvertwo).
- Dependency updates: MCP SDK 2.3.1.

## 0.13.0

- `jev_verify`: contradictions now require evidence about the claim's own subject. Off-subject contradictions become `unsupported` and require review; missing subject judgments also require review. Via [#54](https://github.com/jkudish/jev-mcp/pull/54) by [@deadczarvc](https://github.com/deadczarvc), prompted by [#53](https://github.com/jkudish/jev-mcp/issues/53).
- Runnable deny-only coding-agent hook example, with optional human escalation and bounded input, runtime, and subprocess cleanup. Via [#52](https://github.com/jkudish/jev-mcp/pull/52) by [@Rex-Gao](https://github.com/Rex-Gao), prompted by [#51](https://github.com/jkudish/jev-mcp/issues/51).

## 0.12.0

- Side-effect-free imports: the package root and `/server` export `createServer()` without starting a transport; the CLI stays unchanged. The new exports map replaces `dist/*` deep imports. Requested in [#49](https://github.com/jkudish/jev-mcp/issues/49) by [@deadczarvc](https://github.com/deadczarvc).
- Opt-in `/mcp/<token>` authentication for HTTP clients that cannot send bearer headers, with URL-safe token validation and token stripping after authentication. Via [#50](https://github.com/jkudish/jev-mcp/pull/50).
- TypeSafe requests retry transient HTTP failures, honor bounded `Retry-After`, and report the effective model through `jev-agent-tools` 0.1.4; exhausted rate limits and server failures remain tool errors rather than invalid judgments. Reported in [jev-agent-tools#5](https://github.com/jkudish/jev-agent-tools/issues/5) by [@deadczarvc](https://github.com/deadczarvc).

## 0.11.0

- New `jev_audit` tool: a max-gated failure-mode battery (hallucinated, off-target, incomplete, wrong format) plus an omission check, auditing extracted values against their source before they're trusted. Via [#48](https://github.com/jkudish/jev-mcp/pull/48) by Rex-Gao, prompted by [#45](https://github.com/jkudish/jev-mcp/issues/45).
- `jev_decide`: names `contradicted_requirements` on the recommendation, and opt-in `escalate_on_contradiction` withdraws a contradicted pick in addition to the warning; no silent re-selection. Via [#46](https://github.com/jkudish/jev-mcp/pull/46) by Rex-Gao, prompted by [#43](https://github.com/jkudish/jev-mcp/issues/43); the structural-field idea from [#44](https://github.com/jkudish/jev-mcp/pull/44) by xujiantop-crypto.
- `jev_review` / `jev_gate`: optional per-file review mode — one request, composed auto/mean/min/limiting, combined request+tests+diffs budget, per-file truncation. Via [#47](https://github.com/jkudish/jev-mcp/pull/47) by Rex-Gao, prompted by [#42](https://github.com/jkudish/jev-mcp/issues/42).
- Docs: runnable Exa search → classification example. Via [#41](https://github.com/jkudish/jev-mcp/pull/41) by RogueTex.

## 0.10.1

- `--http` advertises a static tool list and refuses `subscriptions/listen` in-band: previously a client that opened a listener parked an idle stream on a concurrency slot for its lifetime, and enough listeners could starve the server of slots. Slot accounting no longer leaks on a rejected handler either.
- Docs: the HTTP section names the transport env var and the static tool list.

## 0.10.0

- Opt-in stateless Streamable HTTP: `jev-mcp --http` (or `JEV_MCP_TRANSPORT=http`) serves MCP 2026-07-28 per request and 2025-era clients through the SDK's stateless fallback, with no sessions, on `PORT` (default 8080) at `/mcp`, with `/health`. `HOST` defaults to loopback; binding beyond it is explicit. `JEV_MCP_AUTH_TOKEN` gates it with a bearer token and is required unless `HOST` is loopback; Host/Origin rebinding guards answer fixed-string 403s. Concurrent requests are capped at `JEV_MCP_MAX_CONCURRENCY` (default 16) with `429` backpressure, and a cancelled request aborts its in-flight regex worker and Jev calls. Stdio stays the default. Via [#37](https://github.com/jkudish/jev-mcp/pull/37) by shivasymbl.
- Stdio now also answers 2026-07-28 clients; 2025-era clients see no change.
- Client-visible provider errors are fixed strings (provider name and status only); upstream response text, including reflected credentials, never reaches tool error content.
- `jev_classify` keeps label ids collision-free and tallies on a null prototype, so labels like `constructor` or `__proto__` can no longer shadow `Object.prototype` or collide with generated ids. Via [#36](https://github.com/jkudish/jev-mcp/pull/36) by kittimzhe.
- `jev_verify` no longer mistakes an evidence item literally named `none` for its internal no-source option; the internal key now skips occupied `none_N` ids. Via [#38](https://github.com/jkudish/jev-mcp/pull/38) by xujiantop-crypto.
- Internal: `@modelcontextprotocol/sdk` 1.x replaced by the v2 packages `@modelcontextprotocol/server` and `@modelcontextprotocol/node` 2.1.0; tools are registered once and replayed onto a fresh server per connection or request.

## 0.9.0

- Ships an agent skill inside the package: `skills/jev/` is included in the npm tarball, so coding agents get judgment-tool policy — which tool to call when, fail-closed handling, privacy — without hand-written prompts. Prompted by [#34](https://github.com/jkudish/jev-mcp/issues/34) by panaalexandrucristian.
- `jev_extract` keeps multi-letter regex flags (`gi`) intact instead of mangling them into `gig` and throwing. Found in [#34](https://github.com/jkudish/jev-mcp/issues/34).
- Internal: zod 4 and TypeScript 7; no tool behavior changes. `tools/list` input schemas gain a `propertyNames` field from zod 4's JSON Schema conversion. Via [#35](https://github.com/jkudish/jev-mcp/pull/35).
- Dependency updates: `@jkudish/jev-agent-tools` 0.1.2 and `@modelcontextprotocol/sdk` 1.30.1.

## 0.8.0

- New `jev_noul` tool: batched calibrated probability for stated propositions, labeled likely / unlikely / uncertain. Prompted by [#31](https://github.com/jkudish/jev-mcp/issues/31).

## 0.7.0

- Use `@jkudish/jev-agent-tools` for built-in provider selection and direct TypeSafe/Vercel judgments; retain MCP-specific retry and compatible endpoint handling.
- Node.js 22 or newer is required (was 20); the shared wire package declares it.
- Docs: provider setup notes and a pointer to the shared package's add-a-provider guide.

## 0.6.0

- Transport resilience: bounded retries on 408, 429, and 5xx only; ambiguous network failures never retry, so a paid call cannot double-process. Adds a request deadline, a 1 MB body ceiling, and cancellation wiring. Via [#23](https://github.com/jkudish/jev-mcp/issues/23) by oppih.
- The typesafe transport routes its SDK through standalone undici to avoid an SDK process-crash bug on cancellation ([typesafe-sdk-js#2](https://github.com/typesafe-ai/typesafe-sdk-js/issues/2)), with a regression test.
- `jev_review` and `jev_gate` now validate score distributions and explain their decision with `reason_codes` and `limiting_rubrics`; a malformed distribution marks the rubric `invalid_response`. Via [#20](https://github.com/jkudish/jev-mcp/pull/20) by deadczarvc.
- Strict tool inputs: all ten tools reject unknown arguments and nested keys; a typo is a client error, not a silently missing argument. Via [#19](https://github.com/jkudish/jev-mcp/pull/19) by deadczarvc.
- Every tool fails closed on a null or non-object answers envelope instead of crashing; each reports its structured `invalid_response` results.
- `jev_verify`, `jev_screen`, and `jev_find` fail closed on malformed answers: verify marks claims `invalid_response`, screen recommends `review`, find refuses to rank. Via [#8](https://github.com/jkudish/jev-mcp/pull/8) by oppih.
- Choice answers are validated by one shared contract across tools; `jev_classify` reports a non-finite confidence as `null` instead of passing it through.
- `jev_extract` uses the shared float-safe sum tolerance, so a 0.33 / 0.33 / 0.33 distribution is accepted like everywhere else.
- Jev-compatible endpoints: `JEV_API_KEY` plus `JEV_API_BASE_URL` runs judgments through any System One-compatible service; error bodies are redacted so the endpoint cannot echo your key. Via [#6](https://github.com/jkudish/jev-mcp/pull/6) by Garfielk.

## 0.5.0

- New `jev_review`: score a diff against the request on four rubrics plus safe-to-apply, returning one `auto | review | escalate` action with thresholds you control. Adapted from [burnigtm/jev-mcp](https://github.com/burnigtm/jev-mcp), via [#2](https://github.com/jkudish/jev-mcp/pull/2) by rimusz.
- New `jev_gate`: the completion gate. The same patch review plus up to 16 completion claims checked against caller-supplied evidence in one request, with `reason_codes` for the final action.
- Deliberately excluded: the upstream PR's `jev_coding_loop` agent loop. This package stays judgment primitives that a coding agent calls.
- New `jev_rerank`: one independent relevance probability per candidate in a single request, sorted, ids preserved. Bounded at 250 candidates and a 100,000-character budget.
- New `jev_compare`: same_fact / contradicts / different_facts between two passages, plus optional per-aspect judgments, each with distributions and an auto-versus-review decision.
- New `jev_extract`: your regex finds candidate substrings, Jev picks each field's value, and values return verbatim. Regexes run in a sandboxed worker; zero-match fields skip the model entirely.
- Docs: README restructured around the ten tools, with when-to-call-which guidance and a live-captured `jev_rerank` example.

## 0.4.0

- New `jev_classify`: assign up to 64 items to a shared catalog of up to 250 classes in one batched request. Per-item distribution, confidence, margin, and an auto-versus-review decision; malformed answers surface as `invalid_response`, never uncertainty.

## 0.3.0

- Cloudflare Workers AI support: with `CLOUDFLARE_API_TOKEN` (or `JEV_CLOUDFLARE_API_TOKEN`) and `CLOUDFLARE_ACCOUNT_ID` set, judgments run through Cloudflare at the `typesafe/jev` alias; `JEV_PROVIDER=cloudflare` forces it.
- Vercel AI Gateway support: with `AI_GATEWAY_API_KEY` set, judgments run through the AI SDK evaluate API at `typesafe-ai/jev`; `JEV_PROVIDER=vercel` forces it.
- Provider resolution order: TypeSafe direct, OpenRouter, Cloudflare, Vercel.

## 0.2.0

- OpenRouter support: with only an `OPENROUTER_API_KEY`, all judgments route through OpenRouter's Decisions API (alpha) at the same pricing; `JEV_PROVIDER` forces `typesafe` or `openrouter`.
- Results now report the transport used (`provider`, resolved `model`).

## 0.1.0

Initial release, published to npm as `@jkudish/jev-mcp` (the unscoped `jev-mcp` name belongs to another project).

- `jev_verify`: claims versus evidence with supports / contradicts / says_nothing distributions, confidence, and an auto-versus-review gate.
- `jev_screen`: injection, substance, and relevance probabilities with an advisory pass / review / block / skip recommendation.
- `jev_find`: semantic ranking of up to 250 candidates plus an existence check, no embeddings.
- Token usage and estimated cost on every result.

No versioning policy has been declared yet; treat 0.x APIs as unstable.
