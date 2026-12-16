# Second Judge — Product Identity

Decided: 2026-12-16
Renamed from Judgment MCP (previously Jev MCP): 2026-12-16

## Name

- **Product / display name:** Second Judge
- **npm package / bin:** `secondjudge-mcp`
- **MCP server name:** `secondjudge-mcp`
- **Default log prefix:** `[secondjudge-mcp]`
- **Skill name / folder:** `secondjudge` at `skills/secondjudge/`
- **Repository target:** `xenstar/second-judge`
- **Core vocabulary:** plain, provider-neutral "judgment" / "decision" language.

A call asks a configured decision model for a typed judgment; `model_status` continues to describe whether the model is `verified`, `available`, or `unverified`.

Availability checked 2026-12-16:

- `secondjudge-mcp` is unregistered on the public npm registry.
- No repository at `github.com/xenstar/second-judge` was reachable via `git ls-remote`.

## Tool names

The 12 tools keep their contracts; only the product prefix changes. The Judgment MCP names were an intermediate rename from the original Jev MCP names.

| Jev MCP | Judgment MCP | Second Judge |
| --- | --- | --- |
| `jev_verify` | `judgment_verify` | `secondjudge_verify` |
| `jev_screen` | `judgment_screen` | `secondjudge_screen` |
| `jev_noul` | `judgment_probability` | `secondjudge_probability` |
| `jev_find` | `judgment_find` | `secondjudge_find` |
| `jev_rerank` | `judgment_rerank` | `secondjudge_rerank` |
| `jev_classify` | `judgment_classify` | `secondjudge_classify` |
| `jev_decide` | `judgment_decide` | `secondjudge_decide` |
| `jev_compare` | `judgment_compare` | `secondjudge_compare` |
| `jev_extract` | `judgment_extract` | `secondjudge_extract` |
| `jev_audit` | `judgment_audit` | `secondjudge_audit` |
| `jev_review` | `judgment_review` | `secondjudge_review` |
| `jev_gate` | `judgment_gate` | `secondjudge_gate` |

## Environment variables

Product-owned environment variables move from `JUDGMENT_*` (previously `JEV_*`) to `SECONDJUDGE_*`:

| Jev MCP | Judgment MCP | Second Judge |
| --- | --- | --- |
| `JEV_PROVIDER` | `JUDGMENT_PROVIDER` | `SECONDJUDGE_PROVIDER` |
| `JEV_MCP_MODEL` | `JUDGMENT_MCP_MODEL` | `SECONDJUDGE_MCP_MODEL` |
| `JEV_API_BASE_URL` | `JUDGMENT_API_BASE_URL` | `SECONDJUDGE_API_BASE_URL` |
| `JEV_API_KEY` | `JUDGMENT_API_KEY` | `SECONDJUDGE_API_KEY` |
| `JEV_OPENROUTER_BASE_URL` | `JUDGMENT_OPENROUTER_BASE_URL` | `SECONDJUDGE_OPENROUTER_BASE_URL` |
| `JEV_CLOUDFLARE_API_TOKEN` | `JUDGMENT_CLOUDFLARE_API_TOKEN` | `SECONDJUDGE_CLOUDFLARE_API_TOKEN` |
| `JEV_CLOUDFLARE_BASE_URL` | `JUDGMENT_CLOUDFLARE_BASE_URL` | `SECONDJUDGE_CLOUDFLARE_BASE_URL` |
| `JEV_VERCEL_ZERO_DATA_RETENTION` | `JUDGMENT_VERCEL_ZERO_DATA_RETENTION` | `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION` |
| `JEV_MCP_TRANSPORT` | `JUDGMENT_MCP_TRANSPORT` | `SECONDJUDGE_MCP_TRANSPORT` |
| `JEV_MCP_AUTH_TOKEN` | `JUDGMENT_MCP_AUTH_TOKEN` | `SECONDJUDGE_MCP_AUTH_TOKEN` |
| `JEV_MCP_PATH_TOKEN` | `JUDGMENT_MCP_PATH_TOKEN` | `SECONDJUDGE_MCP_PATH_TOKEN` |
| `JEV_MCP_MAX_CONCURRENCY` | `JUDGMENT_MCP_MAX_CONCURRENCY` | `SECONDJUDGE_MCP_MAX_CONCURRENCY` |
| `JEV_MCP_REQUEST_TIMEOUT_MS` | `JUDGMENT_MCP_REQUEST_TIMEOUT_MS` | `SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS` |
| `JEV_MCP_MAX_ATTEMPTS` | `JUDGMENT_MCP_MAX_ATTEMPTS` | `SECONDJUDGE_MCP_MAX_ATTEMPTS` |

Provider-owned variables stay factual: `TYPESAFE_API_KEY`, `OPENROUTER_API_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `AI_GATEWAY_API_KEY`.

Provider model IDs such as `typesafe/jev-*`, `jev-latest`, and Jev/OpenAI dialect references remain where they identify an upstream protocol or model.

## Compatibility policy

**Hard rename, no old-name shims.**

- New tools are registered only under `secondjudge_*`; `judgment_*` and `jev_*` names are not registered as aliases.
- New configuration reads only `SECONDJUDGE_*`; `JUDGMENT_*` and `JEV_*` env vars are not fallback aliases.
- Provider-owned identifiers are unchanged.

## Migration path for an old setup

1. Replace the MCP server entry name `judgment` (or original `jev`) with `secondjudge`, and the command/package `judgment-mcp` (or original `@jkudish/jev-mcp`) with `secondjudge-mcp`.
2. Rename `JUDGMENT_*` environment variables to `SECONDJUDGE_*` using the table above (and `JEV_*` variables the same way).
3. Rename tool calls, hooks, prompts, and `includeTools` entries using the tool table (`judgment_*` → `secondjudge_*`; original `jev_noul` → `secondjudge_probability`).
4. Replace the skill folder `skills/judgment/` (or original `skills/jev/`) with `skills/secondjudge/`; update frontmatter `mcpServers` and `includeTools`.
5. Keep provider model slugs and API keys unchanged (for example `google/gemini-decision-2`, `typesafe/jev-*`, `OPENROUTER_API_KEY`).
