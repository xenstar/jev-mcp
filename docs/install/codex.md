# OpenAI Codex

## Config location

`~/.codex/config.toml` (user-wide). On Windows this is `C:\Users\<you>\.codex\config.toml`.

Codex supports `env_vars` on stdio MCP servers to forward named variables from the Codex process environment without storing the secret in `config.toml`.

## Let your agent install it

Paste this into Codex:

```text
Install the Second Judge MCP server in ~/.codex/config.toml.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `[mcp_servers.secondjudge]` with command `npx`, args `["-y", "secondjudge-mcp"]`,
and env `SECONDJUDGE_PROVIDER=openrouter` and `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, plus `OPENROUTER_API_KEY`.

First check whether OPENROUTER_API_KEY is already available in my process or user environment; if so, wire it
with `env_vars = ["OPENROUTER_API_KEY"]` and never print it. Otherwise ask whether I want the default or another
provider/model. For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys
to my clipboard. Read the clipboard locally without echoing it, store it in my user environment, and add
`env_vars = ["OPENROUTER_API_KEY"]` to the server entry. If you cannot persist a user environment variable,
use the local user-only config env table and never write the key to a project file. Never ask me to paste the
key into chat. If I choose another provider/model, follow the options in
https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Tell me to restart Codex so the new environment and MCP entry load, then verify the `secondjudge_*` tools and
run one smoke test with `secondjudge_probability`, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to ~/.codex/AGENTS.md (or project AGENTS.md), wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.secondjudge]
command = "npx"
args = ["-y", "secondjudge-mcp"]
env_vars = ["OPENROUTER_API_KEY"]

[mcp_servers.secondjudge.env]
SECONDJUDGE_PROVIDER = "openrouter"
SECONDJUDGE_MCP_MODEL = "jev-1.16.0"
```

Set `OPENROUTER_API_KEY` in your user environment before starting Codex. If you cannot set an environment variable, put `OPENROUTER_API_KEY = "sk-or-..."` in the `env` table of this user-only config instead (never commit it).

The direct CLI equivalent for the entry is:

```bash
codex mcp add secondjudge --env SECONDJUDGE_PROVIDER=openrouter --env SECONDJUDGE_MCP_MODEL=jev-1.16.0 -- npx -y secondjudge-mcp
```

After using the CLI, add `env_vars = ["OPENROUTER_API_KEY"]` to the generated entry if Codex does not automatically inherit it.

## Verify

Fully restart Codex (new processes pick up new user environment variables). Confirm the server is listed with `codex mcp list` or your MCP status UI, then ask Codex to call `secondjudge_probability`; check `model`, `model_status`, `provider`, and usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later). Update the `[mcp_servers.secondjudge.env]` table and `env_vars`/credentials, restart Codex, and rerun the smoke test.