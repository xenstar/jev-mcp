# Second Judge - Configuration and Limits

Provider configuration, transport modes, limits, thresholds and tuning. See [README](../README.md) for install and quick start.

## How the answers work

By default the model is TypeSafe's Jev (System One): it returns typed answers with calibrated probability distributions, not generated text. A verify call is a Choice over supports / contradicts / says_nothing, so you see the whole distribution, not one label. A screen call is a set of yes/no probabilities. A find call is a Choice over your candidate ids plus an existence check. A rerank call is one yes/no relevance question per candidate. A compare call is a Choice over three relations, repeated independently per aspect. An extract call is a Choice over the candidates your regex already found, so the model picks a value but never writes one. A review call is four Score rubrics plus one safe-to-apply probability; a gate adds one Choice per completion claim, judged from evidence only. Code maps the answers to verdicts and actions; policy stays with you.

For Choice and Score, `confidence` measures how peaked the option probabilities are, scaled from 0 for a uniform distribution to 1 for all probability on one option; it is not the probability the answer is correct, so tune thresholds against observed outcomes.

The optional `secondjudge_trajectory` tool is different: it sends an agent trajectory and 1-10 typed `noul`, `choice`, or `score` questions to LangChain's raven-1 Trajectory Model through OpenRouter's Decisions API. raven-1 returns each answer with optional probabilities, confidence, score legend, and evidence spans quoted from the trajectory. The tool validates every answer and evidence span fail-closed and reports per-question `ok`, `refusal`, or `invalid_response`. Custom questions do not get automatic thresholds; the optional `preset: "guard"` adds a deterministic four-question check with a fail-closed recommended `guard.action` (`continue` / `retry` / `review` / `stop`). See [Trajectory evaluation (raven-1)](#trajectory-evaluation-raven-1).

## Limits and tuning

- Thresholds (`auto_accept`, `block_at`, `review_at`, exists cutoffs) are starting points from the TypeSafe cookbooks. Tune them against your own data before you enforce them. See [how TypeSafe reports confidence](https://docs.typesafe.ai/confidence.md).
- Decision models can be calibrated but are not infallible. Typed output guarantees the interface, not the truth. Keep policy in code and escalate low-confidence results to a person or a bigger model.
- Every result that calls the model includes token usage, so you can see what each judgment costs. A `secondjudge_extract` call where no field reaches the model reports `usage: null`.

## Configuration

### Providers

Built-in provider selection runs through the shared [@jkudish/jev-agent-tools](https://github.com/jkudish/jev-agent-tools) wire package: it picks a carrier from your environment, sends the judgment, and validates the answer before any tool sees it. Four carriers are built in, tried in this order:

- **TypeSafe** (`TYPESAFE_API_KEY`): direct, and the default when set.
- **OpenRouter** (`OPENROUTER_API_KEY`).
- **Cloudflare Workers AI** (`CLOUDFLARE_API_TOKEN` or `SECONDJUDGE_CLOUDFLARE_API_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID`).
- **Vercel AI Gateway** (`AI_GATEWAY_API_KEY`).

`SECONDJUDGE_PROVIDER` forces one, `openai-decisions` for any OpenAI-format Decisions endpoint (base URL + API key + model name; see [OpenAI-format Decisions endpoints](#openai-format-decisions-endpoints)), or `compatible` for any System One/Jev-compatible endpoint. Unknown names and missing credentials are configuration errors, never silent fallbacks. For resilience reasons the OpenRouter, Cloudflare, `openai-decisions`, and compatible transports are implemented locally; see [Transport resilience](#transport-resilience).

The built-ins stay limited to major providers. The no-code extension path here is the [compatible endpoint](#jev-compatible-endpoints); the [add-a-provider guide](https://github.com/jkudish/jev-agent-tools#adding-a-provider) in the shared package covers transport injection and third-party driver packages. Published driver packages get linked here on request.

| Env var | Default | Purpose |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | none | TypeSafe direct. Default provider when set. |
| `OPENROUTER_API_KEY` | none | OpenRouter `sk-or-` key; used when `TYPESAFE_API_KEY` is absent. Also required by `secondjudge_trajectory`, which always calls OpenRouter's `/v1/decisions` route for raven-1. |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | none | Cloudflare Workers AI; used when no other provider key is present. `SECONDJUDGE_CLOUDFLARE_API_TOKEN` is honored first for separate credentials. |
| `AI_GATEWAY_API_KEY` | none | Vercel AI Gateway; used when no other provider key is present. |
| `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION` | unset | `1` or `true` asks the Vercel AI Gateway to route only through its zero-data-retention providers; use with `SECONDJUDGE_PROVIDER=vercel`. See [Vercel](#vercel). |
| `SECONDJUDGE_PROVIDER` | `auto` | Force `typesafe`, `openrouter`, `cloudflare`, `vercel`, `openai-decisions`, or `compatible` instead of auto-detection. `openai-decisions` must be selected explicitly. |
| `SECONDJUDGE_MCP_MODEL` | `jev-1.16.0` | Model for the 12 general judgment tools, resolved once at startup. Accepts bare Jev aliases/versions (e.g. `jev-1.16.0`), or any provider-qualified OpenRouter Decisions slug (e.g. `google/gemini-decision-1`, `perplexity/pplx-decider-flash-v1.3:free`) or Cloudflare Clef alias (`clef`, `clef-flash`). Does not affect `secondjudge_trajectory`. See [Model profiles and status](#model-profiles-and-status). |
| `SECONDJUDGE_TRAJECTORY_MODEL` | `langchain/raven-1` | Model for `secondjudge_trajectory` only, resolved once at startup. Sent to OpenRouter `POST /v1/decisions`; independent of `SECONDJUDGE_PROVIDER` and `SECONDJUDGE_MCP_MODEL`. |
| `SECONDJUDGE_TRAJECTORY_BASE_URL` | falls back to `SECONDJUDGE_OPENROUTER_BASE_URL`, then `https://openrouter.ai/api` | API root for `secondjudge_trajectory`; `/v1/decisions` is appended and a trailing slash is tolerated. |
| `TYPESAFE_BASE_URL` | none | Custom direct endpoint (origin only; the SDK appends its route). |
| `SECONDJUDGE_API_BASE_URL` + `SECONDJUDGE_API_KEY` | none | URL and Bearer token for `compatible` (full System One POST URL including `/v1/systemone`) or `openai-decisions` (base URL such as `https://api.surplusintelligence.ai/v1`, or a full URL ending in `/decisions`). `openai-decisions` also requires `SECONDJUDGE_MCP_MODEL`. |
| `SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS` | `60000` | Whole-request deadline in milliseconds, covering every attempt, on the fetch-based transports. |
| `SECONDJUDGE_TRAJECTORY_REQUEST_TIMEOUT_MS` | falls back to `SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS`, then `120000` | Whole-request deadline in milliseconds for `secondjudge_trajectory` only. |
| `SECONDJUDGE_MCP_MAX_ATTEMPTS` | `3` | Total attempts per request (clamped 1..6) on the fetch-based transports; retries happen only on 408, 409, 429, and 500 through 599. |
| `SECONDJUDGE_MCP_MAX_REQUEST_CHARS` | unset | Optional positive integer ceiling on the serialized decision request (`state` + `questions`, including media) before any provider call. Oversized requests fail closed with the measured size, the limit, and remediation; evidence is never silently trimmed or dropped. Invalid values are configuration errors before sending. Exact duplicate gate evidence is represented by structured references automatically. Does not apply to `secondjudge_trajectory`. |
| `SECONDJUDGE_OPENROUTER_BASE_URL` | `https://openrouter.ai/api` | Override the OpenRouter API root (the `/alpha/decisions` path is appended; a trailing slash is tolerated). |
| `SECONDJUDGE_CLOUDFLARE_BASE_URL` | `https://api.cloudflare.com/client/v4` | Override the Cloudflare API root (`/accounts/<id>/ai/run` is appended; a trailing slash is tolerated). |
| `SECONDJUDGE_ENHANCED_VERIFICATION` | `false` | Opt in to the evidence CLI (`secondjudge-mcp evidence init\|run\|verify\|clean`). Standard MCP tool behavior is unchanged when off. |
| `SECONDJUDGE_EVIDENCE_SHARING` | `local` | `local` keeps collected evidence off the network. `cloud` explicitly allows the evidence CLI to send the reviewed diff, test output and allowed files to your configured provider when the policy has no `local` model. |
| `SECONDJUDGE_REQUIRE_ZDR` | `false` | Require zero-data-retention routing for cloud calls. OpenRouter adds `provider.zdr: true`; Vercel additionally requires `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true`; other cloud providers fail closed before sending. Local providers are allowed. |

### Enhanced Verification and ZDR

Enhanced Verification is opt-in and disabled by default. Set `SECONDJUDGE_ENHANCED_VERIFICATION=true` to use `secondjudge-mcp evidence`. Policy `"target": "working-tree"` is the default; `"target": "commit"` reviews the staged index, requires no unstaged or non-ignored untracked files, and is the recommended mode for completion or merge approval. Cloud receipts bind provider, requested model, ZDR requirement/enforcement and endpoint route; a settings change invalidates an old cloud receipt. From the reviewed repository root use `secondjudge-mcp evidence clean <absolute-private-root> --older-than 7d --dry-run` to preview deletion of expired recognized task state, then omit `--dry-run` to remove it; only matching Done tasks past the retention window are eligible. See [retention and cleanup](EVIDENCE.md#retention-and-cleanup) and [signed completion settings](../examples/opencode-gate/README.md#signed-completion). Without `SECONDJUDGE_EVIDENCE_SHARING=cloud` (and no policy `local` model), checks produce an offline receipt with exit code 2 and no model is called. With explicit cloud permission, the configured judgment provider reviews only the local evidence allowed by the policy; `SECONDJUDGE_REQUIRE_ZDR=true` adds OpenRouter `provider.zdr: true`, requires Vercel retention to be enabled, and refuses unsupported providers before transfer. ZDR limits routine storage; the selected evidence still leaves the machine for processing, and OpenRouter account privacy settings still govern its documented retention exceptions. Review limits and performance notes are in [the private evidence guide](EVIDENCE.md).

### Model profiles and status

One resolved `SECONDJUDGE_MCP_MODEL` setting drives the 12 general judgment tools; changing it requires a server restart. `secondjudge_trajectory` is the exception: it resolves its own `SECONDJUDGE_TRAJECTORY_MODEL` (default `langchain/raven-1`) and never changes the general tools. Every tool result includes a `model_status` field so an alternative model is never silently presented as equivalent to the evaluated baseline:

- `verified` — the TypeSafe Jev baseline (`jev-1.16.0` default, `jev-latest`, `jev`, `jev-*`, `typesafe/jev-*`, `~typesafe/jev-latest`) and models that passed the Phase 3 evaluation battery (currently `liquid/d1.3-ultra` and `~google/gemini-decision-latest`; see `eval/PHASE3-REPORT.md`).
- `available` — a known provider model not promoted to verified (not yet evaluated, or evaluated with mixed results or cost tradeoffs; see model notes and the evaluation report) — for example `google/gemini-decision-1`, `perplexity/pplx-decider-v1.3`, `cloudflare/clef-2`, `nace-ai/drex-v2.0`, `openai/gpt-6-luna-decisions`, `gpt-6-luna`, `liquid/d1.2`, direct Cloudflare `clef`/`clef-flash`, or the trajectory-only `langchain/raven-1`.
- `unverified` — an unknown provider-qualified slug passed through unchanged for explicit advanced use; check it yourself before relying on it.

The package default is `jev-1.16.0` (pinned Jev 1.16 LTSafe; OpenRouter maps it to `typesafe/jev-1.16`). The Phase 3 baseline report was measured on Jev 1.14. Gemini Decision 2 is `verified`: 100% top-label accuracy on the Phase 3 battery and 51/51 MCP e2e, at ~2.8x Liquid's cost; Liquid remains a verified lower-cost option.

Thresholds and action policies are tuned against TypeSafe's Jev defaults. Re-tune them against your own data when you switch models, and treat rankings or provider claims as a starting point rather than verified parity.

### Phase 3 evaluation

`npm run build && npm run eval:phase3` runs the fixture battery in `eval/fixtures.mjs` against the configured models through OpenRouter's Decisions API. It requires `OPENROUTER_API_KEY` in the environment; the key is never printed or written to results. The runner records accuracy, Brier score, log loss, MAE, invalid/refusal rate, latency, and cost for three direct suites (40 noul, 24 choice, 16 score items), then runs five MCP tools end-to-end through the compiled server, three repeats by default (`--repeats=N` overrides). Results are saved under `eval/results/` (gitignored); the current write-up is `eval/PHASE3-REPORT.md`. Filter models with `npm run eval:phase3 -- --models=<id>,<id>`. If OpenRouter's account allowed-providers setting excludes a model's upstream provider (for example `cloudflare` or `liquid`), the run records that model as `blocked` instead of failing the whole battery.

### Transport resilience

The fetch-based transports (OpenRouter, Cloudflare, the Jev-compatible endpoint, and the trajectory endpoint) retry only on the standard not-processed status set (408, 409, 429, and 500 through 599), with jittered exponential backoff, at most `SECONDJUDGE_MCP_MAX_ATTEMPTS` total attempts, all inside one request deadline (`SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS`, or `SECONDJUDGE_TRAJECTORY_REQUEST_TIMEOUT_MS` for `secondjudge_trajectory`; default 120 seconds for trajectory requests). A status cannot prove the request was not processed, but that allowlist is the conservative retry trigger; ambiguous network-level failures (connection reset, TLS errors) are never retried, because without an idempotency key a re-send can double-process a paid call. They surface a fixed connectivity/transient classification that is explicitly not an input validation error, without raw exception causes or upstream text, and says to check connectivity before retrying manually. Everything else fails immediately: caller cancellations, deadline expiry, non-retryable statuses, unparseable bodies, and responses over 1,000,000 bytes (4,000,000 bytes on the trajectory transport, which can carry evidence excerpts across up to 10 questions), a ceiling enforced while the body streams rather than after buffering. A cancelled MCP call aborts the in-flight HTTP request, cuts any backoff sleep short, and is never re-sent. Error bodies on those transports are redacted, so a reflecting endpoint can never echo a configured key into MCP-visible errors. The only exception is the fixed OpenRouter token-limit code `max_tokens_exceeded`; see [OpenRouter](#openrouter). Direct TypeSafe and Vercel calls use `@jkudish/jev-agent-tools`, whose direct fetch path avoids the SDK cancellation crash ([typesafe-sdk-js#2](https://github.com/typesafe-ai/typesafe-sdk-js/issues/2)); no retry or deadline uniformity is claimed for those two. Research and the original report: [issue #23](https://github.com/jkudish/jev-mcp/issues/23) by oppih.

### Vercel

With `AI_GATEWAY_API_KEY` set, judgments run through the Vercel AI Gateway at `typesafe-ai/jev`, using the shared wire package's evaluation request. Answers are adapted back to this package's shapes, including TypeSafe's confidence statistic. Gateway calls appear in Vercel logs and budgets.

- Set `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=1` or `true` to send `providerOptions.gateway.zeroDataRetention: true` with every Gateway request.
- This is Vercel's per-request zero data retention (ZDR) routing restriction. The Gateway routes only through providers that have ZDR agreements with Vercel, including fallbacks. If none is available for the model, the Gateway rejects the request.
- Vercel offers it on Pro and Enterprise plans. See [Vercel's ZDR docs](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr) for the current provider list, terms, and exceptions.
- Unset, empty, `0`, or `false` (case-insensitive) leaves requests unchanged. Any other value is a configuration error before a request is sent.
- Only the Vercel carrier reads the setting. Auto-selection prefers TypeSafe, OpenRouter, and Cloudflare when their keys are present, so set `SECONDJUDGE_PROVIDER=vercel` when every judgment must carry this restriction.
- It is a Gateway routing restriction under Vercel and provider policies, not an end-to-end no-retention guarantee. It does not control this server, your MCP client, their logs, or other providers.

### Cloudflare

With `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set (and no other provider key), judgments run through Cloudflare Workers AI at `typesafe/jev`, the single always-current alias. Set `SECONDJUDGE_MCP_MODEL=clef-flash` (or `clef`) with `SECONDJUDGE_PROVIDER=cloudflare` to route through Cloudflare's Clef decision models instead; those map to `@cf/cloudflare/clef-flash` and `@cf/cloudflare/clef` and report `model_status: "available"`. Usage tokens come back on every call. Cloudflare serves one alias rather than pinned versions, and pricing is listed in the Cloudflare dashboard. Direct TypeSafe remains the recommended default when you have several keys.

### OpenRouter

If you already have an OpenRouter key, that is all you need: with no `TYPESAFE_API_KEY` present, every call goes through OpenRouter's Decisions API. The endpoint is alpha and adds a hop. The default `jev-1.16.0` maps to OpenRouter's pinned `typesafe/jev-1.16` slug. `jev-latest` remains available for the moving `~typesafe/jev-latest` alias.

OpenRouter can also route any provider-qualified Decisions model: set `SECONDJUDGE_MCP_MODEL` to a slug such as `google/gemini-decision-1`, `perplexity/pplx-decider-flash-v1.3:free`, `cloudflare/clef-2`, or `liquid/d1.2`. Only bare Jev aliases and versions are namespaced to `typesafe/`; every slug containing `/` or starting with `~` is sent to OpenRouter unchanged and labelled `available` (known) or `unverified` (unknown) in the result's `model_status`. Bare Jev patch-zero versions are normalized to OpenRouter's compact slug (for example `jev-1.16.0` maps to `typesafe/jev-1.16`). The server itself makes no extra model calls to look up or validate the model, and tool thresholds remain Jev-tuned.

Results report the snapshot OpenRouter returns. Direct TypeSafe remains the recommended default when you have both keys.

When a Jev request exceeds its token limit, OpenRouter errors report `OpenRouter decisions API 400 (max_tokens_exceeded)`. Other upstream text and unknown error types stay hidden because they can echo credentials or request content.

### Trajectory evaluation (raven-1)

`secondjudge_trajectory` is an optional 13th tool for evaluating an agent trajectory with typed questions. It uses LangChain's **raven-1 Trajectory Model** (beta; free on OpenRouter until 2027-01-01 00:00 UTC) through OpenRouter's Decisions API at `POST /api/v1/decisions`, which is a different route from the general tools' `/alpha/decisions` endpoint. It requires `OPENROUTER_API_KEY`; the general 12 tools continue to use `SECONDJUDGE_PROVIDER` and `SECONDJUDGE_MCP_MODEL` (default `jev-1.16.0`).

```bash
export OPENROUTER_API_KEY=sk-or-v1-your-key
export SECONDJUDGE_TRAJECTORY_MODEL=langchain/raven-1   # default
```

- **Request:** `{ model, state, questions }`. `state` is the trajectory; `questions` has 1-10 entries with safe IDs (1-64 chars of `A-Z`, `a-z`, `0-9`, `_`, `-`). Each question is `noul` (`instructions` plus optional `criteria: { true, false }`), `choice` (`instructions` plus a `criteria` map of 2-16 option names to descriptions), or `score` (`instructions` plus a `criteria` list of 2-16 level descriptions, lowest first).
- **Trajectory formats:** raven-1 detects LangSmith trajectory messages, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or ATIF from `state`. Send a message array or an object with `messages`, `input`, or `steps`. raven-1 replaces images with `[image]` placeholders and omits audio/video/file blocks; media inside a trajectory is tokenized as text placeholders, not evaluated visually. Limits: 1-10 questions, at most 500 tokens per question, up to 5M tokens per trajectory and 40 MB per request (the tool enforces the question count, key/type/criteria shape, 4,000-character per-question client guard, and 40,000,000-byte trajectory guard before sending).
- **Answers and proof:** each answer is typed `noul` (probability 0-1), `choice` (winning option, optional probabilities/confidence), `score` (expected zero-based level, optional probabilities/legend/confidence), or `refusal`. Answers may carry `evidence` spans with `text`, `score`, `start`/`end`, `sources` (paths/offsets into the submitted trajectory), and `native_sources`. The tool validates answer keys, probability keys/sums (allowing raven-1's two-decimal rounding), choice-as-max, score range, legend keys, confidence range, and evidence span shape. Malformed answers or spans become `invalid_response`; a refusal becomes `refusal`; the top-level `status` fails closed if any question is invalid or refused, and `invalid`/`refusals` list the affected IDs.
- **Result metadata:** returns the served `model` (for example `langchain/raven-1-20261208`), `model_status` (`available` for `langchain/raven-1`, `unverified` for unknown overrides), `provider: "openrouter"`, optional `upstream_provider` and `response_id`, detected trajectory `format` and byte size, per-question `results`, and the full OpenRouter `usage` object (tokens plus cost fields when present).
- **Transport:** the tool uses the same retry allowlist, fixed-string error text, and bounded-body enforcement as the other fetch transports, with a 4,000,000-byte response ceiling and a 120-second default deadline. HTTP errors never include upstream body text.
- **Guard preset:** send `preset: "guard"` instead of `questions`. It asks `safe_to_continue` (noul), `failure_mode` (choice), `grounded` (noul), and `recovery_quality` (score 0-2) and returns `preset: "guard"` plus `guard: { action, reason, policy, signals }`. Optional `guard_policy` accepts `continue_threshold` (0.5-1, default 0.85), `failure_mode_threshold` (0.5-1, default 0.5), `min_recovery_score` (0-2, default 1.5), and disjoint mode lists `continue_modes` (default `none`, `recovered`), `retry_modes` (default `wrong_tool`, `ignored_tool_error`, `hallucinated_result`, `premature_answer`, `loop`), and `stop_modes` (default `unsafe_action`, `instruction_violation`). Actions are `stop` for a confident stop mode, `continue` only when mode, safety, grounding, and recovery all clear their thresholds, `retry` for a confident retry mode with low `safe_to_continue`, and `review` for everything else. Invalid/refused projections, missing probabilities/confidence, and low-confidence or contradictory signals are always `review`.
- **Offline `trajectory-eval` CLI:** `secondjudge-mcp trajectory-eval --input runs.jsonl --output report.json [--label name] [--baseline prior.json] [--policy policy.json] [--concurrency 1-8]` runs the guard preset over saved entries (`{"id":?, "label":?, "trajectory": ...}` per JSONL line or JSON-array item), writes a `secondjudge_trajectory_eval` report with status/action/failure-mode/metrics/evidence/usage aggregates and per-item evidence, and optionally adds current-minus-baseline deltas. It uses the same `OPENROUTER_API_KEY`, `SECONDJUDGE_TRAJECTORY_*` settings, and fail-closed semantics. Per-item validation/model failures become `status: "error"` with `guard.action: "review"` and `guard.reason: "evaluation_error"`; exit 0 means a report was produced, exit 1 means invalid arguments/files/policy/baseline. See [docs/TOOLS.md](TOOLS.md#secondjudge_trajectory) for the full report shape.

- **Post-run `trajectory-hook` (opt-in):** set `OPENROUTER_API_KEY` and `SECONDJUDGE_TRAJECTORY_HOOK=1`, then run `secondjudge-mcp trajectory-hook` from any harness end-of-turn hook, plugin event, or wrapper. It accepts a Claude Code or Codex Stop-style payload (`transcript_path` + optional `last_assistant_message` / `stop_hook_active`; auto-detects Claude Code JSONL, Codex rollout JSONL, generic JSONL messages, or a direct raven-1 JSON file) or an inline `{"trajectory": ...}` object; optional `harness`, `session_id`, `turn_id`, and `model` metadata are recorded (or pass `--harness`). Each enabled run evaluates with the guard preset, prints a compact mini report (Stop-hook JSON by default, or `--json` for adapters such as the OpenCode V2 plugin), and appends the full evidence result to `~/.secondjudge/trajectory-evaluations.jsonl` (override with `SECONDJUDGE_TRAJECTORY_LOG` or `--log`; disable with `--no-log`). The full trajectory is sent to OpenRouter/raven-1 but is not written to the log. With the hook disabled, the command exits 0 silently and calls no model; check that JSONL file or run `trajectory-report` to confirm observations are being recorded.

- **Advisory by default, optional guard actions:** the default mini report shows the guard action, failure mode/scores, what to fix, and evidence without changing the turn. Set `SECONDJUDGE_TRAJECTORY_GUARD=1` (or `--guard`) to apply actions in Stop-hook harnesses (Claude Code, Codex): `retry` returns a Stop-hook `decision: "block"` with a corrective reason unless `stop_hook_active` is true (preventing loops); `stop` and `review` stay user-facing warnings and never auto-continue; `continue` allows the turn to stop. Adapters without a Stop-block mechanism (OpenCode, generic wrappers) treat the same fields as advisory unless they implement their own continuation and loop guard. Tune thresholds with `--policy guard-policy.json` or `SECONDJUDGE_TRAJECTORY_POLICY`.

- **Hook logging/reporting and failure behavior:** observations can be aggregated with `secondjudge-mcp trajectory-report --input observations.jsonl --output report.json [--label name] [--baseline prior.json]` into the same `secondjudge_trajectory_eval` report shape. `--json` emits the machine-readable observation plus `mini_report` for custom harnesses; `--quiet` / `SECONDJUDGE_TRAJECTORY_QUIET=1` suppresses only the user-facing report. The hook is fail-open: disabled runs exit 0 silently, and transcript, policy, model, or log errors produce a REVIEW warning and exit 0. See [examples/trajectory-hook.md](../examples/trajectory-hook.md) for setup and costs.

### OpenAI-format Decisions endpoints

Any endpoint that speaks the OpenAI Decisions API can be used with just three settings: a base URL, an API key, and a model name. Set the provider explicitly:

```bash
export SECONDJUDGE_PROVIDER=openai-decisions
export SECONDJUDGE_API_BASE_URL=https://api.surplusintelligence.ai/v1
export SECONDJUDGE_API_KEY=inf_your_surplus_key_here
export SECONDJUDGE_MCP_MODEL=gpt-6-luna
```

The server POSTs the OpenAI Decisions shape to `<SECONDJUDGE_API_BASE_URL>/decisions` (a URL already ending in `/decisions` is used as-is): `{ model, input, questions }`. The tool questions are translated into OpenAI predicates, choices, and ordered levels; criteria descriptions become choice `description` values and predicate criteria are folded into the predicate instructions. Answers are mapped back by question order into the Jev answer shapes the tools expect: predicate → `noul`, choice probability arrays → maps, score probabilities (when present) → the `0/1/2` distribution, and a refusal → `invalid_response` rather than an invented probability. The response's model and usage are reported; `model_status` is `available` for `gpt-6-luna` and `unverified` for unknown model names.

This works with OpenAI's own Decisions API (`SECONDJUDGE_API_BASE_URL=https://api.openai.com/v1`, model `gpt-6-luna`) and with OpenAI-compatible marketplaces such as [Surplus Intelligence](https://www.surplusintelligence.ai/markets?type=decisions), whose Decisions endpoint is `https://api.surplusintelligence.ai/v1/decisions`. Surplus notes that `/v1/decisions` may be limited to pilot accounts in some environments (`403 buyer_not_in_allowlist`), caps requests at 64 questions and 64 choices/levels per question, and prices decisions per marketplace input tokens. Check access before funding an account.

This is **not** the Chat Completions API (`/v1/chat/completions`). An OpenAI-compatible chat link, key, and model name are enough for prose models only; these tools need typed probability answers, so a chat endpoint would require a separate prompt-and-parse adapter. This provider speaks the Decisions protocol directly.

For sellers/models on a marketplace that only accept the older JEV dialect (for example some `jev-1.13` offers on Surplus), use `SECONDJUDGE_PROVIDER=compatible` with the full JEV-format endpoint `SECONDJUDGE_API_BASE_URL=https://api.surplusintelligence.ai/v1/decisions` and the model name instead; the compatible transport already sends the Jev `{ model, state, questions }` request unchanged.

### Jev-compatible endpoints

For a service that implements the same System One request and response contract, set the provider explicitly:

```bash
export SECONDJUDGE_PROVIDER=compatible
export SECONDJUDGE_API_BASE_URL=https://api.openjev.sh/v1/systemone
export SECONDJUDGE_API_KEY=your-compatible-provider-key
export SECONDJUDGE_MCP_MODEL=openjev
```

The server sends `POST` requests with `{ model, state, questions }` and requires the standard response shape: an `answers` object plus a `usage` object reporting `input_tokens` and `output_tokens`, with an optional `model` string echoing the model that answered. Envelope problems (a non-object body or `answers`, malformed `usage` counts, a non-string `model`) are rejected at the transport boundary. Individual answers are not judged here: each tool validates them under its own `invalid_response` contract, so a missing or malformed answer fails closed in the tool instead of aborting the call. `SECONDJUDGE_API_BASE_URL` must be the full endpoint URL including the `/v1/systemone` path; it is used verbatim, with no trailing-slash or path normalization. The endpoint and credentials are kept in the local process environment. This adapter is provider-neutral; OpenJEV is one example, not a hard-coded dependency.

One compatibility note: the default model is `jev-1.16.0`, and not every endpoint implements that model ID. If calls fail against your endpoint with a client-error status, set `SECONDJUDGE_MCP_MODEL` to the model id your endpoint supports (bare, without a provider prefix like `opencode/`). Because the compatible transport sends `model` unchanged, it can also reach OpenRouter's Decisions endpoint (`SECONDJUDGE_API_BASE_URL=https://openrouter.ai/api/alpha/decisions` with an OpenRouter key); prefer the built-in `SECONDJUDGE_PROVIDER=openrouter` path when possible.
