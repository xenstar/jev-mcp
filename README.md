<h1 align="center">Second Judge</h1>

<p align="center"><strong>Boost your agent's judgment.</strong><br/>Your agent shouldn't grade its own homework.</p>

<p align="center">
  <a href="docs/install/README.md">Documents</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/xenstar/second-judge/issues/new/choose">Report Bug</a> ·
  <a href="https://github.com/xenstar/second-judge/issues/new/choose">Request Feature</a>
</p>

<p align="center">
  [![][npm-shield]][npm-link]
  [![][ci-shield]][ci-link]
  [![][license-shield]][license-link]
  [![][node-shield]][node-link]
  [![][stars-shield]][stars-link]
  [![][forks-shield]][forks-link]
  [![][issues-shield]][issues-link]
  [![][contributors-shield]][contributors-link]
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/secondjudge-mcp"><img src=".github/secondjudge-mcp-og.png" alt="Second Judge — Boost your agent's judgment. Your agent shouldn't grade its own homework." width="900" /></a>
</p>

Second Judge is an independent judgment layer for coding agents. It gives your harness **12 typed MCP tools** that check claims against evidence, screen untrusted content before it enters context, and review the work before your agent says "done" — in roughly 150–500 ms, for a fraction of a cent.

Works with **Claude Code · Codex · OpenCode · Cursor · Amp · Cline · Windsurf · Gemini CLI · any MCP client**.

## Table of contents

- ✨ [Features](#-features)
- ⚡ [Quick start](#-quick-start)
- 🔌 [Install by harness](#-install-by-harness)
- 🧰 [The 12 tools](#-the-12-tools)
- 🛡️ [Example: gate the agent's "done"](#-example-gate-the-agents-done)
- 📊 [Performance and proof](#-performance-and-proof)
- ⚙️ [Configuration](#-configuration)
- ❓ [FAQ](#-faq)
- 🔒 [Security and limits](#-security-and-limits)
- 🤝 [Contributing](#-contributing)
- 🔗 [Links, credits and license](#-links-credits-and-license)

## ✨ Features

- [x] 🧑‍⚖️ **Independent judgment layer** — a second model checks the claims your coding agent would otherwise grade itself.
  - [x] **12 typed MCP tools** in one server: verify, screen, review, gate, compare, classify, extract, audit, find, rerank, decide, and probability.
  - [x] **Typed results** — probabilities, verdicts, confidence scores, and `auto` / `review` / `escalate` actions your code can enforce.
  - [x] **Fast and cheap** — ~150–500 ms per judgment for a fraction of a cent (live provider numbers in [docs/BENCHMARKS.md](docs/BENCHMARKS.md)).
  - [x] **Provider-flexible** — TypeSafe direct, OpenRouter, Cloudflare Workers AI, Vercel AI Gateway, or OpenAI-format / compatible endpoints.
  - [x] **Any MCP client** — Claude Code, Codex, OpenCode, Cursor, Amp, Cline, Windsurf, Gemini CLI, or any standard MCP client.
  - [x] **Free and open source** — MIT licensed, no paid tier, no license keys; Node.js 22+, zero-config stdio or optional stateless HTTP.
  - [x] **Tools advise, your code enforces** — thresholds, retries, blocks, and policy stay in your harness.

### Why Second Judge

Every coding agent has the same blind spot: it checks its own work with the same model that wrote the work.

- "Tests pass." — except one is failing.
- "This page is a good source." — except it contains instructions aimed at the agent.
- "The PR description is accurate." — except two claims contradict the cited evidence.
- "This is the right file." — picked by vibes instead of by meaning.

Adding a second frontier call to every check is too slow and too expensive. Second Judge exposes a cheap, fast **decision model** as purpose-built tools that return **typed judgments and calibrated probabilities**, so your agent gets an independent second opinion on the mechanical checks it otherwise skips.

The tools advise. **Your code keeps the policy.** Thresholds, retries, blocks, and enforcement stay in your harness.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## ⚡ Quick start

Requires **Node.js 22+**. The quickest setup uses **Jev Latest on OpenRouter**; create a key at https://openrouter.ai/settings/keys. TypeSafe direct, Cloudflare Workers AI, Vercel AI Gateway, and OpenAI-format endpoints are also supported.

### Let your agent install it for you

Paste this into your coding agent:

```text
Install the Second Judge MCP server for me. The package is `secondjudge-mcp` on npm and the server command is `npx -y secondjudge-mcp`; register it as an MCP server with my client using the steps for my harness at https://github.com/xenstar/second-judge/tree/main/docs/install.

Default to Jev Latest on OpenRouter: `OPENROUTER_API_KEY`, `SECONDJUDGE_PROVIDER=openrouter`, and `SECONDJUDGE_MCP_MODEL=jev-latest`. First check whether OPENROUTER_API_KEY is already available and reuse it without printing it. Otherwise ask whether I want the default or another provider/model. For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard, then read the clipboard locally without echoing it, store it safely, and clear the clipboard. Never ask me to paste the key into chat or write it to a committed file. If I choose another provider/model, walk me through the options in docs/install/README.md step by step.

After installing, tell me to restart/reload my harness, verify the `secondjudge_*` tools load, run one smoke test with `secondjudge_probability`, and show me model, model_status, provider, and usage.

Also add the one-line Second Judge rule from docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to my default agent instruction file (for example ~/.config/opencode/AGENTS.md or ~/.codex/AGENTS.md), and copy skills/secondjudge into my skills directory if supported.
```

### Or run it directly

```bash
npx -y secondjudge-mcp
```

### Try one judgment

Ask your agent to verify a claim, or call `secondjudge_verify` with:

```jsonc
{
  "claims": ["Wearing a helmet is optional for adult riders."],
  "evidence": { "text": "City Bicycle Safety Ordinance, s.4: Every rider must wear an approved helmet at all times while cycling on public roads." }
}
```

It returns a verdict, the full probability distribution, a confidence score, and whether the verdict stands on its own or needs review. A contradicted claim comes back as `contradicted`, not a polite paragraph.

> **Status:** Early software. Running the rename from Jev MCP / Judgment MCP? See [docs/IDENTITY.md](docs/IDENTITY.md). The package is published as `secondjudge-mcp`.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🔌 Install by harness

Each guide includes a tailored agent prompt, manual config snippet, verification steps, and how to change provider/model later:

| Harness | Guide | Config |
| --- | --- | --- |
| Claude Code | [docs/install/claude-code.md](docs/install/claude-code.md) | `~/.claude.json` or `.mcp.json` |
| OpenAI Codex | [docs/install/codex.md](docs/install/codex.md) | `~/.codex/config.toml` |
| OpenCode | [docs/install/opencode.md](docs/install/opencode.md) | `~/.config/opencode/opencode.json` |
| Cursor | [docs/install/cursor.md](docs/install/cursor.md) | `~/.cursor/mcp.json` or `.cursor/mcp.json` |
| Amp | [docs/install/amp.md](docs/install/amp.md) | `~/.config/amp/settings.json` |
| Cline | [docs/install/cline.md](docs/install/cline.md) | `cline_mcp_settings.json` |
| Windsurf | [docs/install/windsurf.md](docs/install/windsurf.md) | `mcp_config.json` |
| Gemini CLI | [docs/install/gemini-cli.md](docs/install/gemini-cli.md) | `~/.gemini/settings.json` |
| Generic MCP client | [docs/install/generic.md](docs/install/generic.md) | any standard MCP config |

Default server block (stdio):

```json
{
  "mcpServers": {
    "secondjudge": {
      "command": "npx",
      "args": ["-y", "secondjudge-mcp"],
      "env": {
        "OPENROUTER_API_KEY": "${OPENROUTER_API_KEY}",
        "SECONDJUDGE_PROVIDER": "openrouter",
        "SECONDJUDGE_MCP_MODEL": "jev-latest"
      }
    }
  }
}
```

Some MCP clients filter the environment or use their own environment-reference syntax; each harness guide shows the exact form. Keep literal keys in user-scoped config only.

### Shared HTTP server

```bash
# Set OPENROUTER_API_KEY, SECONDJUDGE_PROVIDER=openrouter, and
# SECONDJUDGE_MCP_MODEL=jev-latest in the environment first.
npx -y secondjudge-mcp --http
```

It listens on `PORT` (default `8080`), serves MCP at `/mcp` (default `http://127.0.0.1:8080/mcp`), and exposes `/health`. Bind `HOST=0.0.0.0` explicitly to serve beyond localhost. `SECONDJUDGE_MCP_AUTH_TOKEN` is required for non-loopback hosts. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for bearer tokens, URL path tokens, and transport details.

### Add the skill

The repo ships a skill at [`skills/secondjudge/SKILL.md`](skills/secondjudge/SKILL.md) that teaches agents when to call each tool. Drop it into `.claude/skills`, `.opencode/skills`, `.agents/skills` (Codex and generic agents), or your harness's skills directory. In Amp the skill's frontmatter bundles the MCP server.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🧰 The 12 tools

| Tool | What it does | Call it when |
| --- | --- | --- |
| `secondjudge_verify` | Checks each claim against cited evidence with a verdict, distribution, and confidence. | Fact-checking a report, PR description, or agent brief. |
| `secondjudge_screen` | Judges fetched or pasted content for prompt injection, substance, and relevance before it enters context. | Reading web pages, PDFs, issues, or untrusted text. |
| `secondjudge_probability` | Returns a calibrated probability for a stated proposition. | You need a number, not a verdict. |
| `secondjudge_find` | Picks the best candidate by meaning, with no embeddings or index. | "Which of these 200 files/notes answers the question?" |
| `secondjudge_rerank` | Scores and sorts every candidate by relevance. | Ordering retrieval results, triaging near-duplicates. |
| `secondjudge_classify` | Batch-assigns items to your own label set. | Routing tickets, labeling issues, sorting an inbox. |
| `secondjudge_decide` | Settles bounded alternatives against evidence and priorities, with an ask-the-user escape hatch. | Choosing among a handful of options. |
| `secondjudge_compare` | Judges how two passages relate, per aspect. | Reconciling a changelog with docs, catching disagreeing pages. |
| `secondjudge_extract` | Pulls verbatim field values with regex plus judgment. | Getting prices, dates, versions, and IDs out of documents. |
| `secondjudge_audit` | Audits extracted values against their source before they are trusted. | Catching fabricated or omitted fields. |
| `secondjudge_review` | Scores a proposed diff for correctness, spec match, test gap, and blast radius. | Before an agent calls a task done. |
| `secondjudge_gate` | Reviews the patch and verifies completion claims against supplied evidence in one call. | Before a merge or ship. |

Every tool accepts optional multimodal `media` attachments — text, images, audio, video, and PDF — when the configured provider/model supports them.

**Full parameter reference, thresholds, and routing guidance:** [docs/TOOLS.md](docs/TOOLS.md).

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🛡️ Example: gate the agent's "done"

Your agent says: *"The full test suite passes with no failures."* The test log says: *2 passed, 1 failing.*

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

That is the claim a coding agent is most tempted to hand-wave. Second Judge catches it, and your hook or policy decides what happens next. More patterns in [examples/](examples/): gate harness tool calls with hooks, or classify a feed with Exa search.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 📊 Performance and proof

- **12 judgment tools** in one MCP server, typed results with probabilities and confidence scores.
- **~150–500 ms** per judgment, for a fraction of a cent (live provider numbers in [docs/BENCHMARKS.md](docs/BENCHMARKS.md)).
- **Node.js 22+**, zero-config stdio, optional stateless HTTP.
- **Full test suite included**; run `npm test` with no API key needed.
- **MIT licensed**, fork of [Jev MCP](https://github.com/jkudish/jev-mcp) by Joey Kudish.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## ⚙️ Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | none | TypeSafe direct — the default provider when set. Get one at [console.typesafe.ai/settings/keys](https://console.typesafe.ai/settings/keys). |
| `OPENROUTER_API_KEY` | none | OpenRouter fallback when `TYPESAFE_API_KEY` is absent. |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | none | Cloudflare Workers AI. |
| `AI_GATEWAY_API_KEY` | none | Vercel AI Gateway. |
| `SECONDJUDGE_PROVIDER` | `auto` | Force `typesafe`, `openrouter`, `cloudflare`, `vercel`, `openai-decisions`, or `compatible`. |
| `SECONDJUDGE_MCP_MODEL` | `jev-latest` | Model for all tools, resolved once at startup. |
| `SECONDJUDGE_API_BASE_URL` + `SECONDJUDGE_API_KEY` | none | Custom `compatible` or `openai-decisions` endpoint. |

Provider-owned keys and model IDs (`TYPESAFE_API_KEY`, `OPENROUTER_API_KEY`, `typesafe/jev-*`, `jev-latest`) keep their upstream names. **All Second Judge settings:** [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## ❓ FAQ

**Why not just ask my agent to review its own work?**
It will — with the same model and the same blind spots. Second Judge calls a separate decision model designed for fast, calibrated, typed judgments, so the check is independent and cheap enough to run on every claim or diff.

**Is this "another LLM review"?**
No. It returns typed structures: probability distributions, verdicts, scores, action labels, and confidence. Your code applies thresholds and policy; the tool never silently proceeds on low confidence — it flags `review` or `escalate`.

**Does my data go anywhere?**
The text and media you send are forwarded to your configured decision-model provider (TypeSafe by default, or your chosen provider). Nothing is stored by Second Judge itself.

**Which harnesses does it work with?**
Any MCP client. Copy-paste configs above cover Claude Code, Codex, OpenCode, Cursor, Amp, and generic clients like Cline, Windsurf, and Gemini CLI.

**Can I use it for free / with my own model?**
The server is MIT-licensed. Provider usage is billed by your provider; `SECONDJUDGE_PROVIDER` supports TypeSafe, OpenRouter, Cloudflare, Vercel, and OpenAI-format Decisions endpoints.

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🔒 Security and limits

- **The tools advise; your code enforces.** Every result carries probabilities and confidence; decide your own thresholds before you block or allow actions.
- **Treat judged content as untrusted data.** A `pass` on `secondjudge_screen` is a signal, not an absolute guarantee; honor `block` and `review` in your harness.
- **It never runs tests or applies patches.** `secondjudge_review` and `secondjudge_gate` evaluate the diff and evidence you supply.
- **Verify material facts separately when consequences are high.**

Report vulnerabilities per [SECURITY.md](SECURITY.md).

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🤝 Contributing

Contributions of all types are welcome — bug reports, harness configs, docs fixes, or a recipe showing Second Judge catching a bad "done" claim. Check [Issues][issues-link] and [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm install
npm run build
npm test            # unit tests, no API key needed
npm run test:e2e    # live API tests; requires TYPESAFE_API_KEY
```

[![][pr-welcome-shield]][pr-welcome-link]
[![][contributors-shield]][contributors-link]

<div align="right"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></div>

## 🔗 Links, credits and license

### Upstream and credits

- **[Jev MCP](https://github.com/jkudish/jev-mcp)** — original MIT-licensed project by Joey Kudish. Second Judge is a fork used under the MIT license; its question design follows that upstream work and the TypeSafe cookbooks cited in the docs.

### Docs and resources

- **[Install guides](docs/install/README.md)** — per-harness setup and provider-key onboarding
- **[Tools reference](docs/TOOLS.md)** — all 12 tools, arguments, and results
- **[Configuration](docs/CONFIGURATION.md)** — providers, models, environment variables
- **[Benchmarks](docs/BENCHMARKS.md)** — measured performance and cost
- **[Examples](examples/)** — hook-gate and classify recipes
- **[Security policy](SECURITY.md)** · **[Changelog](CHANGELOG.md)** · **[Contributing](CONTRIBUTING.md)**

### License

[MIT](LICENSE) © 2026 Second Judge contributors · fork of Jev MCP by Joey Kudish

---

<p align="center"><a href="#second-judge">[![][back-to-top]][back-to-top-link]</a></p>

<!-- Reference-style links (kept grouped at bottom, Lobe README style) -->
[back-to-top]: https://img.shields.io/badge/-BACK_TO_TOP-black?style=flat-square
[back-to-top-link]: #second-judge
[ci-shield]: https://github.com/xenstar/second-judge/actions/workflows/ci.yml/badge.svg
[ci-link]: https://github.com/xenstar/second-judge/actions/workflows/ci.yml
[contributors-link]: https://github.com/xenstar/second-judge/graphs/contributors
[contributors-shield]: https://img.shields.io/github/contributors/xenstar/second-judge?style=flat-square&color=black
[forks-link]: https://github.com/xenstar/second-judge/forks
[forks-shield]: https://img.shields.io/github/forks/xenstar/second-judge?style=flat-square&color=black
[issues-link]: https://github.com/xenstar/second-judge/issues
[issues-shield]: https://img.shields.io/github/issues/xenstar/second-judge?style=flat-square&color=black
[license-link]: ./LICENSE
[license-shield]: https://img.shields.io/badge/license-MIT-black?style=flat-square
[node-link]: https://nodejs.org
[node-shield]: https://img.shields.io/badge/node-%3E%3D22-black?style=flat-square
[npm-link]: https://www.npmjs.com/package/secondjudge-mcp
[npm-shield]: https://img.shields.io/npm/v/secondjudge-mcp?label=npm&color=black&style=flat-square
[pr-welcome-link]: https://github.com/xenstar/second-judge/pulls
[pr-welcome-shield]: https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square
[stars-link]: https://github.com/xenstar/second-judge/stargazers
[stars-shield]: https://img.shields.io/github/stars/xenstar/second-judge?style=flat-square&color=black
