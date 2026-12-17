<h1 align="center">Second Judge</h1>

<p align="center">
  <strong>Boost your agent's judgment.</strong><br/>
  Your agent shouldn't grade its own homework.
</p>

<p align="center">
  <a href="https://github.com/xenstar/second-judge"><img src="docs/assets/secondjudge-banner-1280x320.png" alt="Second Judge: Boost your agent's judgment. Your agent shouldn't grade its own homework." width="900" /></a>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/install/README.md">Documents</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/xenstar/second-judge/issues/new/choose">Report Bug</a> ·
  <a href="https://github.com/xenstar/second-judge/issues/new/choose">Request Feature</a> ·
  <a href="https://t.me/secondjudge">Community</a> ·
  <a href="https://ko-fi.com/hishadman">Support</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/secondjudge-mcp"><img src="https://img.shields.io/npm/v/secondjudge-mcp?label=npm&amp;color=4059FF&amp;labelColor=171717&amp;style=flat-square" alt="npm version" /></a>&nbsp;
  <a href="https://github.com/xenstar/second-judge/actions/workflows/ci.yml"><img src="https://github.com/xenstar/second-judge/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>&nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFD447?style=flat-square&amp;labelColor=171717" alt="MIT license" /></a>&nbsp;
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D22-C7FF4A?style=flat-square&amp;labelColor=171717" alt="Node.js 22+" /></a>&nbsp;
  <a href="https://t.me/secondjudge"><img src="https://img.shields.io/badge/Telegram-community-26A5E4?logo=telegram&amp;logoColor=white&amp;style=flat-square" alt="Telegram community" /></a>&nbsp;
  <a href="https://ko-fi.com/hishadman"><img src="https://img.shields.io/badge/Ko--fi-support-ff5f5f?logo=kofi&amp;style=flat-square" alt="Ko-fi support" /></a>
</p>

<br/>

Boost your AI agent's judgment so it makes better decisions and delivers work you can trust. Bring your own decision model (Jev, Gemini, Perplexity…), feed it text, images, PDFs and more, and get fast, low-cost checks.

Works with **Claude Code · Codex · Grok Build (formerly Cursor) · OpenCode · Gemini CLI · Cline · any MCP client**.

## Table of contents

- 🧩 [The problem](#-the-problem)
- 💡 [The solution](#-the-solution)
- ✨ [Features](#-features)
- ⚡ [Quick start](#-quick-start)
- 🔌 [Install by harness](#-install-by-harness)
- 🧰 [The 13 tools](#-the-13-tools)
- 🛡️ [Example: when your agent says "done"](#-example-when-your-agent-says-done)
- 📊 [Performance and proof](#-performance-and-proof)
- ⚙️ [Configuration](#-configuration)
- ❓ [FAQ](#-faq)
- 🔒 [Security and limits](#-security-and-limits)
  - 🔏 [Private evidence and local review](#private-evidence-and-local-review)
- 💬 [Community and support](#-community-and-support)
- 🤝 [Contributing](#-contributing)
- 🔗 [Links, credits and license](#-links-credits-and-license)

## 🧩 The problem

Your coding agent writes the code, runs the tests, and then grades its own homework.

It sounds certain right up to the moment you open the app:

> "their agents will confidently declare that a feature was complete, only for basic functionality to fail when they opened the application for testing."
>
> Source: [Stack Overflow Blog, "Your coding agent shouldn't grade its own homework"](https://stackoverflow.blog/2026/11/13/your-coding-agent-shouldn-t-grade-its-own-homework/)

One developer described the same moment: "a clean summary of a green test run that never happened." The scale is bigger than one bad day. In an audit of **1,000 AI-authored unit tests**, only **9.6% were useful verification checks**. In a 111-task comparison cited in the same post, agents that wrote their own tests scored **65.3%**, versus **66.2%** without them.

When the reviewer shares the author's model, context, and blind spots, "tests pass" is a claim you have to re-check. That is the work you wanted your agent to take off your plate.

## 💡 The solution

Second Judge gives your agent a second opinion from a separate decision model built for fast, calibrated judgments.

Before your agent says "done", Second Judge checks each claim against the evidence you supply, screens untrusted pages and files before they enter context, and reviews the diff for correctness, spec match, test gaps, and blast radius. You get a verdict with a probability distribution and confidence score. Low-confidence or malformed answers fail closed as `review` or `escalate` instead of passing quietly.

It typically runs in roughly **400–600 ms** on live OpenRouter calls, with about **5 ms** of local server overhead, for a **fraction of a cent** per check, using decision models purpose-built for calibrated, typed answers rather than general chat. Your code still owns the policy: thresholds, retries, blocks, and enforcement stay in your harness.

For outcome evidence, the paired HumanEval benchmark branches both arms from the same DeepSeek V4.1 Flash 1214 initial answer: baseline passed **161/164** tasks and the Second Judge review workflow passed **162/164**, a small directional result (**+0.6 percentage points**, one task; exact McNemar p = 1.0; 95% paired risk-difference CI 0.0 to +1.8 points) that came from preventing one self-review regression. It used **911,716 tokens** and about **$0.16** in the final run. This is not a multiplier claim; read the [method, costs, and limits](docs/BENCHMARKS.md#paired-outcome-benchmark--2026-12-18-jm-81). The key-free `npm run bench` scorecard remains an internal regression check, not customer-outcome proof.

The payoff: when your agent says "done", you can trust the evidence behind it and ship work you would sign your name to.

## ✨ Features

- [x] 🧑‍⚖️ **13 typed judgment tools**: verification, screening, review, gating, search by meaning, classification, extraction, audit, comparison, decisions, probability, and optional agent-trajectory evaluation in one MCP server.
- [x] 📊 **Paired outcome benchmark + regression scorecard**: `npm run bench:outcome` compares the same solver with and without the Second Judge review workflow on a pinned public GitHub task set with hidden tests, raw traces, uncertainty, and budget caps. `npm run bench` remains the key-free internal check of all 13 tools, workflows, and fail-closed behavior.
- [x] 🧭 **Optional trajectory evaluation and guard reports**: `secondjudge_trajectory` uses LangChain's raven-1 Trajectory Model through OpenRouter to answer typed `noul`, `choice`, and `score` questions about an agent trajectory, with evidence spans mapped back to the trace. Send `preset: "guard"` instead of questions for a fail-closed `guard.action` (`continue` / `retry` / `review` / `stop`) with reason and signals, or aggregate saved runs offline with `secondjudge-mcp trajectory-eval` and compare against a baseline report. The other 12 tools keep the configured default decision model.
- [x] 🎯 **Calibrated, fail-closed answers**: probability distributions, verdicts, confidence scores, and `auto` / `review` / `escalate` labels. Low-confidence or malformed answers never pass silently.
- [x] ⚡ **Fast and cheap**: ~5 ms of local server overhead, with live OpenRouter calls typically 400–600 ms, for a fraction of a cent per check ([benchmarks](docs/BENCHMARKS.md)); cheap enough to re-check claims a frontier model is too slow or too expensive to verify.
- [x] 🖼️ **Multimodal inputs**: attach text, images, audio, video, and PDFs (up to 16 media items per call) through OpenRouter or a compatible endpoint when your model supports that modality.
- [x] 🔑 **Your key, your model**: use TypeSafe direct, any provider-qualified OpenRouter Decisions model, Cloudflare Workers AI, Vercel AI Gateway, OpenAI-format Decisions endpoints, or a Jev/System One-compatible endpoint. Each result reports `model_status` as `verified`, `available`, or `unverified`.
- [x] 🧰 **Any MCP harness**: Claude Code, Codex, Grok Build (formerly Cursor), OpenCode, Gemini CLI, Cline, Windsurf, Amp, and any standard MCP client.
- [x] 📦 **Skill included**: the agent-assisted install copies the `skills/secondjudge/` folder (`SKILL.md`, `reference/tools.md`, `reference/agent-policy.md`) into your skills directory when supported, so your agent knows when and how to call each tool and can route `ask sj` requests automatically.
- [x] 🆓 **Free and open source**: MIT licensed, no paid tier or license keys. You pay only your decision-model provider.

## ⚡ Quick start

Requires **Node.js 22+**. The agent install prompt below checks for it and helps install it if missing. The default setup uses **Jev 1.16 on OpenRouter**; create a key at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys). Other providers are supported below.

### 1. Let your agent install it (easiest)

Paste this prompt into your coding agent. It checks for Node.js 22+, detects your harness, registers Second Judge, stores your provider key safely, copies the skill when supported, adds the mandatory-trigger rule and truthful receipt contract (idempotently, so re-runs do not duplicate it), and runs a smoke test.

<details>
<summary><strong>Copy the install prompt for your agent</strong></summary>

```text
Install the Second Judge MCP server for me. The package is `secondjudge-mcp` on npm and the server command is `npx -y secondjudge-mcp`; register it as an MCP server with my client using the steps for my harness at https://github.com/xenstar/second-judge/tree/main/docs/install.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Detect which harness I am using and whether the install should be user-scope or project-scope. Use the per-harness guide and the config paths that exist; if more than one harness is installed, ask me which one to wire. Merge into my existing config without removing other servers.

Default to Jev 1.16 on OpenRouter: `OPENROUTER_API_KEY`, `SECONDJUDGE_PROVIDER=openrouter`, and `SECONDJUDGE_MCP_MODEL=jev-1.16.0`. First check whether OPENROUTER_API_KEY is already available and reuse it without printing it. Otherwise ask whether I want the default or another provider/model. For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard, then read the clipboard locally without echoing it, store it safely, and clear the clipboard. Never ask me to paste the key into chat or write it to a committed file. If I choose another provider/model, walk me through the options in docs/install/README.md step by step.

After installing, tell me to restart/reload my harness, verify the `secondjudge_*` tools load, run one smoke test with `secondjudge_probability`, and show me model, model_status, provider, and usage.

Also wire the calling rule and skill into my harness. Append (without overwriting existing notes) the Second Judge agent rule block from docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to my existing default agent instruction file (for example ~/.config/opencode/AGENTS.md or ~/.codex/AGENTS.md), wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If those markers already exist, update the rule between them instead of adding a duplicate. Copy the whole skills/secondjudge folder into my skills directory if supported, replacing any older copy rather than duplicating it; if my harness has no writable instruction file or skills directory, show me the exact rule and path to add manually.
```

</details>

### 2. Or run it directly

```bash
npx -y secondjudge-mcp
```

### 3. Try one judgment in plain language

Ask your agent:

> Use Second Judge to check this claim: "Wearing a helmet is optional for adult riders." Evidence: "City Bicycle Safety Ordinance, s.4: Every rider must wear an approved helmet at all times while cycling on public roads."

Your agent calls `secondjudge_verify` and gets back `contradicted` with a confidence score and the full probability distribution.

<details>
<summary>See the raw tool call (JSON)</summary>

```jsonc
{
  "claims": ["Wearing a helmet is optional for adult riders."],
  "evidence": { "text": "City Bicycle Safety Ordinance, s.4: Every rider must wear an approved helmet at all times while cycling on public roads." }
}
```

</details>

### 4. Shortcut: `ask sj`

You do not need to remember any of the 13 tool names. Start a request with **`ask sj`** (or **`ask Second Judge`**) and describe what you want judged. Your agent reads the bundled skill, picks the right MCP tool automatically, fills the arguments from your message and context, and calls it.

<details>
<summary><strong>See all 13 <code>ask sj</code> examples</strong></summary>

| Say this | Agent calls | What you get |
| --- | --- | --- |
| `ask sj screen this fetched page before I use it: <page>` | `secondjudge_screen` | Pass/review/block with injection, substance, and relevance probabilities |
| `ask sj verify "tests pass" against this log: <log>` | `secondjudge_verify` | Verified/contradicted/unsupported per claim against cited evidence |
| `ask sj how likely is it that <statement>?` | `secondjudge_probability` | Calibrated probability and label for each proposition |
| `ask sj find which file answers <question> in <list>` | `secondjudge_find` | Best candidates plus an `exists_verdict` |
| `ask sj rank these results by relevance to <query>: <list>` | `secondjudge_rerank` | Every candidate ordered by relevance score |
| `ask sj classify these tickets into bug / feature / question` | `secondjudge_classify` | Label, confidence, and margin per item |
| `ask sj decide between <A> and <B> given <priorities>` | `secondjudge_decide` | Selected option, warnings, or an `escalate` escape hatch |
| `ask sj compare this summary with the source: <texts>` | `secondjudge_compare` | Overall relation and optional per-aspect judgments |
| `ask sj extract the date and price from <document>` | `secondjudge_extract` | Verbatim field values with match status |
| `ask sj audit these extracted values against <source>` | `secondjudge_audit` | Pass/wrong/unknown per value against its source |
| `ask sj review this diff before I call it done: <diff>` | `secondjudge_review` | Composite scores, `safe_to_apply`, and action |
| `ask sj gate this patch and the claim "tests pass" using <log>` | `secondjudge_gate` | Patch review plus completion-claim verification in one call |
| `ask sj evaluate this agent trajectory for whether it recovered from the failed tool call: <trajectory>` | `secondjudge_trajectory` | Typed answers with evidence spans from raven-1 |

</details>

`ask sj` is a routing shortcut, not a separate tool of its own: it maps your request to one of the thirteen `secondjudge_*` tools, keeping the same typed output and fail-closed behavior. If a required input is missing, your agent asks one concise question instead of guessing. The bundled skill (installed automatically by the agent install prompt, or copy `skills/secondjudge` manually) teaches the routing, and the server also advertises it in its initialize instructions.

> **Status:** Early software. Product identity and naming: [docs/IDENTITY.md](docs/IDENTITY.md). The npm package is `secondjudge-mcp`.

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🔌 Install by harness

Each guide includes a tailored agent prompt, manual config, verification, and provider switching:

| Harness | Guide | Config |
| --- | --- | --- |
| Claude Code | [docs/install/claude-code.md](docs/install/claude-code.md) | `~/.claude.json` or `.mcp.json` |
| OpenAI Codex | [docs/install/codex.md](docs/install/codex.md) | `~/.codex/config.toml` |
| Grok Build (formerly Cursor) | [docs/install/cursor.md](docs/install/cursor.md) | `~/.cursor/mcp.json` or `.cursor/mcp.json` |
| OpenCode | [docs/install/opencode.md](docs/install/opencode.md) | `~/.config/opencode/opencode.json` |
| Gemini CLI | [docs/install/gemini-cli.md](docs/install/gemini-cli.md) | `~/.gemini/settings.json` |
| Cline | [docs/install/cline.md](docs/install/cline.md) | `cline_mcp_settings.json` |
| Windsurf | [docs/install/windsurf.md](docs/install/windsurf.md) | `mcp_config.json` |
| Amp | [docs/install/amp.md](docs/install/amp.md) | `~/.config/amp/settings.json` |
| Generic MCP client | [docs/install/generic.md](docs/install/generic.md) | any standard MCP config |

### Add the skill: automatic with the agent install

The install prompt copies `skills/secondjudge` into your skills directory when supported. The skill ships in the npm package and repo, so skip this step when using the agent install.

For manual setups, copy the [`skills/secondjudge/`](skills/secondjudge/) folder (including `SKILL.md` and `reference/tools.md`) into `.claude/skills`, `.opencode/skills`, `.agents/skills` (Codex and generic agents), or your harness's skills directory. In Amp, the skill's frontmatter bundles the MCP server.

<details>
<summary><strong>Show the default stdio config and shared HTTP server setup</strong></summary>

#### Default server block (stdio)

```json
{
  "mcpServers": {
    "secondjudge": {
      "command": "npx",
      "args": ["-y", "secondjudge-mcp"],
      "env": {
        "OPENROUTER_API_KEY": "${OPENROUTER_API_KEY}",
        "SECONDJUDGE_PROVIDER": "openrouter",
        "SECONDJUDGE_MCP_MODEL": "jev-1.16.0"
      }
    }
  }
}
```

Some MCP clients filter the environment or use their own environment-reference syntax. Each harness guide shows the exact form. Keep literal keys in user-scoped config only.

#### Shared HTTP server

```bash
# Set OPENROUTER_API_KEY, SECONDJUDGE_PROVIDER=openrouter, and
# SECONDJUDGE_MCP_MODEL=jev-1.16.0 in the environment first.
npx -y secondjudge-mcp --http
```

It listens on `PORT` (default `8080`), serves MCP at `/mcp` (default `http://127.0.0.1:8080/mcp`), and exposes `/health`. Bind `HOST=0.0.0.0` explicitly to serve beyond localhost. `SECONDJUDGE_MCP_AUTH_TOKEN` is required for non-loopback hosts. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for bearer tokens, URL path tokens, and transport details.

On Windows, `scripts/windows/install-http-autostart.ps1` registers a logon Scheduled Task that starts the shared server after a two-minute delay (configurable with `-DelaySeconds`) and keeps it supervised across restarts. See [docs/install/README.md](docs/install/README.md#optional-shared-http-server) for options and uninstall.

</details>

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🧰 The 13 tools

Thirteen purpose-built calls, all with typed results and fail-closed handling.

<details>
<summary><strong>See all 13 tools and when to call them</strong></summary>

| Tool | What it does | Call it when |
| --- | --- | --- |
| `secondjudge_verify` | Checks each claim against cited evidence with a verdict, distribution, and confidence. | Fact-checking a report, PR description, or agent brief. |
| `secondjudge_screen` | Judges fetched or pasted content for prompt injection, substance, and relevance before it enters context. | Reading web pages, PDFs, issues, or untrusted text. |
| `secondjudge_probability` | Returns a calibrated probability for a stated proposition. | You need a number, not a verdict. |
| `secondjudge_find` | Picks the best candidate by meaning, with no embeddings or index. | "Which of these 200 files or notes answers the question?" |
| `secondjudge_rerank` | Scores and sorts every candidate by relevance. | Ordering retrieval results, triaging near-duplicates. |
| `secondjudge_classify` | Batch-assigns items to your own label set. | Routing tickets, labeling issues, sorting an inbox. |
| `secondjudge_decide` | Settles bounded alternatives against evidence and priorities, with an ask-the-user escape hatch. | Choosing among a handful of options. |
| `secondjudge_compare` | Judges how two passages relate, per aspect. | Reconciling a changelog with docs, catching disagreeing pages. |
| `secondjudge_extract` | Pulls verbatim field values with regex plus judgment. | Getting prices, dates, versions, and IDs out of documents. |
| `secondjudge_audit` | Audits extracted values against their source before they are trusted. | Catching fabricated or omitted fields. |
| `secondjudge_review` | Scores a proposed diff for correctness, spec match, test gap, and blast radius. | Before an agent calls a task done. |
| `secondjudge_gate` | Reviews the patch and verifies completion claims against supplied evidence in one call. | Before a merge or ship. |
| `secondjudge_trajectory` | Evaluates an agent trajectory with typed `noul`, `choice`, and `score` questions using optional OpenRouter-hosted raven-1, returning answers plus evidence spans. `preset: "guard"` returns a fail-closed recommended `guard.action`. | Reviewing long agent runs, debugging tool use, or judging behavior from a trace. |

Every general decision-model tool accepts optional multimodal `media` attachments (text, images, audio, video, PDFs) when the provider and model support them, up to 16 items per call. `secondjudge_trajectory` is separate: it requires `OPENROUTER_API_KEY` and sends the trajectory itself to raven-1 via OpenRouter `POST /api/v1/decisions`; the other 12 tools keep `SECONDJUDGE_MCP_MODEL` (default `jev-1.16.0`).

</details>

Full schema, thresholds, and routing guidance: [docs/TOOLS.md](docs/TOOLS.md).

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🛡️ Example: when your agent says "done"

Your agent reports: *"The full test suite passes with no failures."* The test log says: *2 passed, 1 failing.*

Second Judge returns an `escalate` action with the failing claim marked `contradicted`, so your hook or policy can stop the hand-off before it reaches you.

<p align="center"><img src="docs/assets/secondjudge-gate-example-1200x630.png" alt="Second Judge gate example: all tests pass claim contradicted by evidence of 2 passed and 1 failing, action escalate." width="720" /></p>

<details>
<summary>See the raw gate result (JSON)</summary>

```jsonc
// secondjudge_gate (abridged result)
{
  "action": "escalate",
  "reason_codes": ["review_escalated", "claims_contradicted"],
  "review": { "action": "escalate", "composite": 0.816, "safe_to_apply": 0.19 },
  "verification": {
    "action": "escalate",
    "summary": { "verified": 2, "contradicted": 1, "unsupported": 0, "needs_review": 1 },
    "results": [
      { "claim": "The empty-input parser test passed.", "verdict": "verified", "confidence": 1, "action": "auto" },
      { "claim": "The full test suite passes with no failures.", "verdict": "contradicted", "confidence": 1, "action": "escalate" }
    ]
  }
}
```

</details>

More patterns in [examples/](examples/): gate harness tool calls with hooks, classify a feed with Exa search, or use the [OpenCode hooks plugin](examples/opencode-gate/) to inject an early `secondjudge_decide` reminder and enforce the Backlog.md completion gate. Codex users can install the [Codex completion gate plugin](plugins/secondjudge/) from this repository's marketplace (`codex plugin marketplace add xenstar/second-judge`, then `codex plugin add secondjudge@second-judge`) to get the skill and completion hooks without registering another MCP server.

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 📊 Performance and proof

- **25/25 controlled release checks** across all 13 tools with no API key, plus measured ~8–9 ms local overhead and 188.1 HTTP calls/s at concurrency 16 with a synthetic 30 ms provider delay; see [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for the recorded run, conditions, and limits.
- **Verified model profiles** and fail-closed handling for malformed or low-confidence answers.
- **Node.js 22+**, stdio or stateless HTTP; `npm test` runs without an API key.
- **MIT licensed**.

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## ⚙️ Configuration

Set `SECONDJUDGE_PROVIDER` and `SECONDJUDGE_MCP_MODEL` to pick your route and model. The default package model is `jev-1.16.0` (pinned Jev 1.16 LTSafe; OpenRouter maps it to `typesafe/jev-1.16`). `secondjudge_trajectory` is optional and separate: it uses `langchain/raven-1` through OpenRouter's Decisions API and requires `OPENROUTER_API_KEY`. Full provider notes: [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

<details>
<summary><strong>Show environment variables and provider options</strong></summary>

| Variable | Default | Purpose |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | none | TypeSafe direct; the default provider when set. Get one at [console.typesafe.ai/settings/keys](https://console.typesafe.ai/settings/keys). |
| `OPENROUTER_API_KEY` | none | OpenRouter; used when `TYPESAFE_API_KEY` is absent. Also enables multimodal media inputs, any OpenRouter Decisions model slug, and the required `secondjudge_trajectory` raven-1 route. |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | none | Cloudflare Workers AI. |
| `AI_GATEWAY_API_KEY` | none | Vercel AI Gateway. |
| `SECONDJUDGE_PROVIDER` | `auto` | Force `typesafe`, `openrouter`, `cloudflare`, `vercel`, `openai-decisions`, or `compatible`. |
| `SECONDJUDGE_MCP_MODEL` | `jev-1.16.0` | Model for the 12 general judgment tools, resolved once at startup. Accepts Jev aliases, provider-qualified OpenRouter Decisions slugs, or Cloudflare Clef aliases. |
| `SECONDJUDGE_TRAJECTORY_MODEL` | `langchain/raven-1` | Trajectory model for `secondjudge_trajectory` only, resolved once at startup. Sent to OpenRouter `POST /api/v1/decisions` (override the base root with `SECONDJUDGE_TRAJECTORY_BASE_URL` or `SECONDJUDGE_OPENROUTER_BASE_URL`). |
| `SECONDJUDGE_API_BASE_URL` + `SECONDJUDGE_API_KEY` | none | Custom `compatible` (full System One/Jev endpoint) or `openai-decisions` endpoint with your own key and model. |

**Provider routes:**

- **TypeSafe direct**: default when `TYPESAFE_API_KEY` is set.
- **OpenRouter**: any provider-qualified Decisions model slug via `SECONDJUDGE_MCP_MODEL`, including `jev-1.16.0` (default), `jev-latest`, `google/gemini-decision-*`, `perplexity/pplx-decider-*`, `cloudflare/clef-*`, `liquid/d1.*`, and free-tier slugs.
- **Cloudflare Workers AI**: `clef-flash` or `clef`.
- **Vercel AI Gateway**: `AI_GATEWAY_API_KEY`.
- **OpenAI-format Decisions endpoints**: any endpoint speaking the OpenAI Decisions API (OpenAI or compatible marketplaces), with `SECONDJUDGE_PROVIDER=openai-decisions`, base URL, key, and model.
- **Jev/System One-compatible endpoints**: your own endpoint, key, and model with `SECONDJUDGE_PROVIDER=compatible`.

**Trajectory evaluation (optional):** `secondjudge_trajectory` calls LangChain's raven-1 Trajectory Model (beta; free until 2027-01-01 00:00 UTC) through OpenRouter `POST /api/v1/decisions`. Set `OPENROUTER_API_KEY`; the model defaults to `langchain/raven-1`. Send a trajectory (LangSmith, OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, or ATIF; up to 5M tokens / 40 MB) and 1-10 typed `noul`, `choice`, or `score` questions. Each answer includes optional probabilities, confidence, legend, and evidence spans; malformed answers or refusals fail closed. See [docs/TOOLS.md#secondjudge_trajectory](docs/TOOLS.md#secondjudge_trajectory) for the request shape.

**Trajectory guard and offline reports:** send `preset: "guard"` instead of `questions` for a built-in four-question check (safe to continue, failure mode, groundedness, recovery quality) and a `guard` block with `action` (`continue` / `retry` / `review` / `stop`), `reason`, normalized `policy`, and `signals`. Anything malformed, refused, low-confidence, or contradictory is `review`. Tune thresholds and mode lists with `guard_policy`. For saved runs, aggregate the same preset into a JSON report with baseline deltas:

```sh
secondjudge-mcp trajectory-eval --input runs.jsonl --output report.json --label prompt-v2
secondjudge-mcp trajectory-eval --input runs.jsonl --output report.json --baseline baseline.json
```

Each JSONL line (or JSON-array entry) is `{"id": "optional", "label": "optional", "trajectory": ...}`. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md#trajectory-evaluation-raven-1) and [docs/TOOLS.md#secondjudge_trajectory](docs/TOOLS.md#secondjudge_trajectory).

**Post-run trajectory hook (opt-in):** set `OPENROUTER_API_KEY` and `SECONDJUDGE_TRAJECTORY_HOOK=1`, then wire `npx -y secondjudge-mcp trajectory-hook` into your harness. It is harness-neutral: Claude Code and Codex `Stop` hooks work directly (auto-detecting their transcripts), an OpenCode V2 plugin can listen to `session.idle`, and generic adapters/wrappers/CI jobs can send an inline raven-1 trajectory or a transcript file. At the end of each request it evaluates the completed trajectory with the guard preset, shows a compact mini report (action, failure mode, scores, what to fix, evidence), and appends the full evidence result to `~/.secondjudge/trajectory-evaluations.jsonl`. The hook is advisory-only by default; `SECONDJUDGE_TRAJECTORY_GUARD=1` enables guard actions (retry returns a Stop-hook block decision unless `stop_hook_active`, while stop/review stay user warnings). Aggregate saved runs with:

```sh
secondjudge-mcp trajectory-report --input ~/.secondjudge/trajectory-evaluations.jsonl --output report.json --baseline baseline.json
```

See [examples/trajectory-hook.md](examples/trajectory-hook.md) for Claude Code, Codex, and OpenCode setup, the generic adapter contract, guard behavior, privacy, and costs.

Keys and model IDs keep their upstream names. Results report `model_status` as `verified`, `available`, or `unverified`. Thresholds are tuned to Jev defaults, so re-tune them when switching models.

</details>

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## ❓ FAQ

**Why not just ask my agent to review its own work?**
It will, using the same model, context, and blind spots. Second Judge adds a separate decision model with typed, fail-closed judgments.

**Is this "another LLM review"?**
No. It returns typed structures: probability distributions, verdicts, scores, action labels, and confidence. Your code applies the thresholds and policy.

**Does my data go anywhere?**
The text and media you send go to your configured decision-model provider. Second Judge stores nothing itself.

**Which harnesses does it work with?**
Any MCP client. See the [harness guides](#-install-by-harness) for the ones with copy-paste configs.

**Can I use it for free / with my own model?**
Yes. The server is MIT-licensed; you pay only your provider for usage. Bring your own key and model, or pick any Decisions model OpenRouter offers.

**Does it support images, PDFs, audio, and video?**
Yes, as optional `media` attachments through OpenRouter or compatible endpoints when the model supports that modality. Providers without support return a clear error. Screen media before trusting it, and verify high-consequence facts against the original source.

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🔒 Security and limits

- **The tools advise; your code enforces.** Set your own thresholds before you block or allow actions.
- **Treat judged content as untrusted data.** A `pass` on `secondjudge_screen` is a signal, not a guarantee. Honor `block` and `review` in your harness.
- **MCP tools never run tests or apply patches.** `secondjudge_review` and `secondjudge_gate` evaluate the diff and evidence you supply.
- **Verify material facts separately when consequences are high.**

Report vulnerabilities per [SECURITY.md](SECURITY.md).

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

### Private evidence and local review

**Enhanced Verification** is an opt-in CLI for keeping completion evidence in a private folder outside your repository. It runs your checks, signs a receipt, and verifies it offline. It is disabled by default and adds no filesystem or execution tools to the MCP server. Enable it with `SECONDJUDGE_ENHANCED_VERIFICATION=true`.

<details>
<summary><strong>See the commands, policy, and limits</strong></summary>

Use `secondjudge-mcp evidence` in a trusted Git working tree. Existing MCP calls still use your configured provider.

1. From the repository root, before editing, run `secondjudge-mcp evidence init /absolute/private/T-1 T-1`. Choose a new directory under a protected parent outside the checkout (on Windows, for example, `C:\Private\T-1`). Keep one directory per task. Restrict access with OS permissions. The command creates a signing key, verification key and `policy.json` with the repository, task, base commit and `target`. For work already committed, pin the full starting commit ID.
2. In the generated policy, keep those fields and fill in the remaining values. Example fields:

```json
{
  "target": "commit",
  "request": "Reject blank parser input",
  "claims": ["The parser test covers blank input"],
  "checks": [["/usr/bin/node", "--test", "test/parser.test.mjs"]],
  "files": []
}
```

`"target": "working-tree"` (the default) reviews tracked, staged and non-ignored new files in the working tree. For completion or merge approval, use `"target": "commit"`: it reviews the staged index and requires a clean working tree with no unstaged changes and no non-ignored untracked files. A file used by a check but left untracked is rejected in commit mode instead of silently passing the working-tree check. After committing that exact tree, rerun `run` and `verify`; the receipt is bound to the candidate HEAD and tree.

3. Use the absolute executable path for each trusted command; arguments are separate strings. To compare an installed copy, add `{"root":"/absolute/installed/skill","file":"SKILL.md","matches":"skills/demo/SKILL.md"}` to `files`. The optional `matches` path is relative to the repo. A mismatch stops the run.
4. Run `secondjudge-mcp evidence run /absolute/private/T-1 T-1`. For a completion hook, **require exit 0 from `secondjudge-mcp evidence verify /absolute/private/T-1 T-1`** immediately before accepting the task. Verification repeats the snapshot and checks the signed receipt offline. Exit 2 means local checks passed with claims awaiting review. Exit 1 requires investigation. Only a successful checks run plus an approved model review yields exit 0 from run/verify. `init` is setup only. The CLI does not install a hook or change Backlog status. Cloud receipts bind the provider, requested model, ZDR requirement and enforcement, and endpoint route; changing any of those makes an older cloud approval fail verification, so rerun the checks.

**Review choices.**

- **Local only (default).** Add `"local":{"port":8123,"model":"your-model"}` to the policy for local claim and patch review. Without a local model and cloud permission, the CLI issues a checks-only receipt (exit 2).
- **Cloud, explicitly permitted.** Set `SECONDJUDGE_EVIDENCE_SHARING=cloud` to let the evidence CLI use your configured MCP provider when no policy `local` model is set. Collected diff, check output and selected files may leave the machine after the CLI's secret/path filters. Use a provider approved for your code. To require zero-data-retention routing, set `SECONDJUDGE_REQUIRE_ZDR=true`: OpenRouter receives `provider.zdr: true`; Vercel additionally needs `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true`; unsupported providers are refused before transfer. ZDR limits routine storage, not processing; OpenRouter account privacy settings still govern its documented retention exceptions.

Separately, to route ordinary MCP text judgments locally, launch the server with `SECONDJUDGE_PROVIDER=local`, `SECONDJUDGE_LOCAL_PORT=8123` and `SECONDJUDGE_MCP_MODEL=your-model`. Both local routes need a trusted local service implementing `POST http://127.0.0.1:8123/decisions` with `{model,state,questions}` in and `{answers}` out, using the Jev-compatible Decisions format. A generic chat endpoint needs an adapter. The client sends no provider key, rejects redirects and has no cloud fallback in local mode. Check the service's own logging and network policy. Local MCP mode rejects attachments. The evidence policy controls the CLI independently of server settings.

**Retention and cleanup.** Keep one protected directory per task and remove expired task directories explicitly. From outside the repository, preview with `secondjudge-mcp evidence clean /absolute/private --older-than 7d --dry-run` (default 7 days), then omit `--dry-run` to delete only recognized private task directories whose newest file is older than the threshold. Recent directories, directories marked `busy`, unknown files and unrelated entries are kept. The receipt expires after 15 minutes; cleanup is a separate maintenance action.

**Scope and limits.** The CLI checks changes since the pinned base (including non-ignored new files in working-tree mode and the staged index in commit mode), the index fingerprint, selected files, and actual check exits and output. It rejects common sensitive paths and secret patterns, binary changes, unsafe paths, excessive input and some zero-test summaries. Detection is heuristic. Review output can include source, paths, arguments and logs, so keep secrets out of commands and files. The receipt retains hashes, check exits, snapshot metadata, time and outcome; raw logs stay out of it. Reconcile files with both staged and unstaged edits first; commit mode additionally refuses any unstaged or non-ignored untracked file. Limits include 64 changed files, 12 extra files, 8 checks, 120 seconds per check and 50,000 characters per patch or review item. Split larger changes for review. With Enhanced Verification off, no collection work runs. Offline `verify` stays local and makes no model call; enabling evidence collection adds snapshot, hashing and check time (a small Windows one-file test added about 2.5 seconds for run plus verify over a direct check). Accuracy gains have not been benchmarked; compare both modes on your own tasks before relying on auto-approval.

Use only trusted projects, Git configuration, checks, policies and local services. Checks run with your account privileges and may use the network. A process with access to the signing key or verifier can undermine the receipt. Use an isolated runner and protected state for stronger assurance. Changes outside the snapshot (ignored outputs, remote services, database state and deployments) need their own checks. Passing checks cannot establish test coverage or model accuracy.

</details>

## 💬 Community and support

Second Judge is free and open source under the MIT license — there is no paid tier. Join the [Telegram community][telegram-link] to share harness configs, hooks, and catches, or leave an optional tip on [Ko-fi][kofi-link] to support maintenance, docs, benchmarks, and provider testing.

- 💬 [Telegram community][telegram-link] — ask questions, share configs, and show what Second Judge caught.
- ☕ [Ko-fi support][kofi-link] — optional tip jar; the server stays free for everyone, with no exclusive perks.

For bugs and feature requests, please use [GitHub Issues](https://github.com/xenstar/second-judge/issues) and [SUPPORT.md](SUPPORT.md).

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🤝 Contributing

Contributions are welcome: bug reports, harness configs, docs fixes, or a recipe showing Second Judge catching a bad "done" claim. Check [Issues](https://github.com/xenstar/second-judge/issues) and [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm install
npm run build
npm test            # unit tests, no API key needed
npm run test:e2e    # live API tests; requires TYPESAFE_API_KEY
```

<p align="center">
  <a href="https://github.com/xenstar/second-judge/pulls"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square" alt="PRs welcome" /></a>&nbsp;
  <a href="https://github.com/xenstar/second-judge/graphs/contributors"><img src="https://img.shields.io/github/contributors/xenstar/second-judge?style=flat-square&amp;color=black" alt="Contributors" /></a>
</p>

<div align="right"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></div>

## 🔗 Links, credits and license

**Upstream credit:** Second Judge is a fork of [Jev MCP](https://github.com/jkudish/jev-mcp) by Joey Kudish, used under the MIT license. Its question design follows that upstream work and the TypeSafe cookbooks cited in the docs.

**Docs:** [Install guides](docs/install/README.md) · [Tools](docs/TOOLS.md) · [Configuration](docs/CONFIGURATION.md) · [Benchmarks](docs/BENCHMARKS.md) · [Examples](examples/) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

**License:** [MIT](LICENSE) © 2026 Second Judge contributors

---

<p align="center"><a href="#second-judge"><img src="https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square" alt="Back to top" /></a></p>

<!-- Reference-style community links -->
[telegram-shield]: https://img.shields.io/badge/Telegram-community-26A5E4?logo=telegram&logoColor=white&style=flat-square
[telegram-link]: https://t.me/secondjudge
[kofi-shield]: https://img.shields.io/badge/Ko--fi-support-ff5f5f?logo=kofi&style=flat-square
[kofi-link]: https://ko-fi.com/hishadman
