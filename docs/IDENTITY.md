# Second Judge — Product Identity

## Name

- **Product / display name:** Second Judge
- **npm package / bin:** `secondjudge-mcp`
- **MCP server name:** `secondjudge-mcp`
- **Default log prefix:** `[secondjudge-mcp]`
- **Skill name / folder:** `secondjudge` at `skills/secondjudge/`
- **Repository:** `xenstar/second-judge`
- **Core vocabulary:** plain, provider-neutral "judgment" / "decision" language. A call asks a configured decision model for a typed judgment; `model_status` describes whether the model is `verified`, `available`, or `unverified`.

## Tool names

The thirteen tools use the `secondjudge_*` prefix: twelve general decision-model tools — `secondjudge_verify`, `secondjudge_screen`, `secondjudge_probability`, `secondjudge_find`, `secondjudge_rerank`, `secondjudge_classify`, `secondjudge_decide`, `secondjudge_compare`, `secondjudge_extract`, `secondjudge_audit`, `secondjudge_review`, and `secondjudge_gate` — plus the optional trajectory tool `secondjudge_trajectory`, which uses LangChain's raven-1 through OpenRouter and requires `OPENROUTER_API_KEY`.

## Configuration

All product-owned settings use the `SECONDJUDGE_*` prefix (for example `SECONDJUDGE_PROVIDER`, `SECONDJUDGE_MCP_MODEL`, and `SECONDJUDGE_TRAJECTORY_MODEL`). Earlier names are not registered as aliases. Provider-owned model slugs and API keys remain unchanged where they identify an upstream model or protocol.
