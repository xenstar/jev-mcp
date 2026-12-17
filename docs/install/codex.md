# OpenAI Codex

## Config location

`~/.codex/config.toml` (user-wide). On Windows this is `C:\Users\<you>\.codex\config.toml`.

Codex supports `env_vars` on stdio MCP servers to forward named variables from the Codex process environment without storing the secret in `config.toml`.

## Keep one server only

Before installing, run `codex mcp list`. Keep exactly one Second Judge-related
entry named `secondjudge`. If an older `jev` entry or another Second Judge alias
is present, remove that alias instead of registering a second server. The bundled
skill intentionally does not declare `mcpServers`; the Codex MCP entry is the
single registration.

## Windows shared HTTP option

Use this option when several Codex windows or other local clients should share
one long-running server:

```powershell
npm install -g secondjudge-mcp
.\scripts\windows\install-http-autostart.ps1 -StartNow
codex mcp add secondjudge --url http://127.0.0.1:8080/mcp
```

The installer registers one per-user logon task that supervises the loopback
server. The server reads `OPENROUTER_API_KEY` from the user environment at
runtime, so the secret is not stored in the task, script, or Codex config. If an
older Second Judge alias such as `jev` exists, remove it with
`codex mcp remove jev`. Confirm `codex mcp list` shows one `secondjudge` entry.

## Completion gate plugin (optional)

The [Codex completion gate plugin](../../plugins/secondjudge/) ports the
OpenCode completion gate to Codex hooks. It bundles the Second Judge skill and
hooks only, with **no MCP server**, so it keeps the single `secondjudge`
registration above unchanged.

```powershell
codex plugin marketplace add xenstar/second-judge
codex plugin add secondjudge@second-judge
```

For a local checkout, pass the checkout root instead:
`codex plugin marketplace add E:\AI Projects\OpenCode\JevMCP`. Restart Codex,
then review and trust the four hooks in `/hooks`. Codex requires trust for new
or changed hooks.

The plugin blocks `backlog task edit <ID> -s Done` without an accepted
`secondjudge_gate` receipt, injects the Definition of Done gate item after
`backlog init`, reminds the agent when edits are unjudged, writes
`~/.codex/secondjudge-audit.jsonl`, and shows an advisory Stop reminder by
default. Set `SECONDJUDGE_GATE_STRICT=1` in the environment that launches Codex
to turn the Stop reminder into a blocking decision (still skipped when
`stop_hook_active` prevents loops). See
[plugins/secondjudge/README.md](../../plugins/secondjudge/README.md) for
behavior, verification, and limits.

## Let your agent install it

Paste this into Codex:

```text
Install the Second Judge MCP server in ~/.codex/config.toml.

First run `codex mcp list`. Reuse an existing `secondjudge` HTTP entry if it
points to `http://127.0.0.1:8080/mcp`. Remove any earlier Second Judge alias such
as `jev` so only one registration remains. Do not add `mcpServers` to the skill
or let an extension install a competing entry.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `[mcp_servers.secondjudge]` with command `npx`, args `["-y", "secondjudge-mcp"]`,
and env `SECONDJUDGE_PROVIDER=openrouter` and `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, plus `OPENROUTER_API_KEY`.
On Windows with the repository checkout, prefer the shared HTTP option above
when it is already available.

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
