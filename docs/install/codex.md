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

## Recommended install

Install the package globally once, then let the package register its own stable
paths with Codex:

```powershell
npm install -g secondjudge-mcp@latest
secondjudge-mcp connect codex
```

This uses the official `codex mcp` commands and registers one `secondjudge`
stdio entry pointing at the installed Node executable and package entry. It
forwards `OPENROUTER_API_KEY` through `env_vars`, preserves a custom
provider/model on an existing canonical entry, and is safe to run again. Use
`--provider` or `--model` when choosing another route. If an older Second Judge
alias is present, `connect` removes only an entry proven to belong to Second
Judge; it refuses to overwrite an unrecognized entry named `secondjudge`.

Run it from a global install (`npm install -g secondjudge-mcp@latest`), not from an
ephemeral `npx` cache. The global package path stays stable across Codex
restarts and package upgrades. To update the global install later, run
`secondjudge-mcp update --check` and `secondjudge-mcp update`; `update`
restarts a running default Windows HTTP task (`SecondJudge-HttpMCP`) and
refreshes existing copied skill folders. For a custom HTTP task name or port,
rerun `secondjudge-mcp connect codex --transport http --start` or the packaged
installer after updating.

## Windows shared HTTP option

Use this option when several Codex windows or other local clients should share
one long-running server:

```powershell
npm install -g secondjudge-mcp@latest
secondjudge-mcp connect codex --transport http --start
```

This explicit opt-in registers one per-user logon task and then adds the
`http://127.0.0.1:8080/mcp` registration through the official CLI. The task
supervises the package-owned entry, verifies the current package version, and
restarts its own managed server when rerun with `--start`. Before reporting
success it verifies that `/health` identifies `secondjudge-mcp` at the expected
version. It does not stop an unrelated listener. The server reads
`OPENROUTER_API_KEY` when launched, so set it in your user environment and
restart the managed task after changing it; the secret is not written to the
task, script, or logs.

HTTP setup is Windows-only. On macOS/Linux, use stdio or run
`npx -y secondjudge-mcp@latest --http` under your own process manager.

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
Install Second Judge for Codex using the package's own setup command.

First check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version. Do not say Node.js was installed automatically.

Check `codex mcp list` first. Do not overwrite an unrecognized entry named `secondjudge`. Then run:

`npm install -g secondjudge-mcp@latest`

`secondjudge-mcp connect codex`

The connect command uses official `codex mcp` commands, keeps one canonical `secondjudge` registration, forwards the provider credential by name through `env_vars`, and removes only legacy aliases proven to belong to Second Judge. Do not add `mcpServers` to the skill or let an extension install a competing entry. If I explicitly ask for the Windows shared server, use `secondjudge-mcp connect codex --transport http --start` instead.

First check whether OPENROUTER_API_KEY is already available in my process or user environment; never print it. Otherwise ask whether I want the default or another provider/model. For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard, read it locally without echoing it, validate that it starts with `sk-or-`, store it in my user environment, and clear the clipboard afterward. If I choose another provider/model, rerun connect with `--provider` and `--model`; ask me only for the required credential variable names and follow the route table in the installed `docs/install/README.md`.

Tell me to fully restart Codex so the MCP entry and environment load, then verify the `secondjudge_*` tools and run one smoke test with `secondjudge_probability`, showing model, model_status, provider, and usage.

Find the installed package root with `npm root -g`. Copy its `secondjudge-mcp/skills/secondjudge` folder (including `reference/tools.md` and `reference/agent-policy.md`) to my Codex skills directory, replacing an older copy rather than duplicating it. Add the rule between `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` in `~/.codex/AGENTS.md` (or project `AGENTS.md`) from the same installed package's `docs/install/README.md`; update the marked block in place if it already exists. If a file or directory is not writable, show me the exact source path and text to add manually.
```

## Manual install

Prefer `secondjudge-mcp connect codex`; it writes the correct absolute paths
and `env_vars` entry. To register manually, add this to `~/.codex/config.toml`:

```toml
[mcp_servers.secondjudge]
command = "npx"
args = ["-y", "secondjudge-mcp@latest"]
env_vars = ["OPENROUTER_API_KEY"]

[mcp_servers.secondjudge.env]
SECONDJUDGE_PROVIDER = "openrouter"
SECONDJUDGE_MCP_MODEL = "jev-1.16.0"
```

Set `OPENROUTER_API_KEY` in your user environment before starting Codex. If you cannot set an environment variable, put `OPENROUTER_API_KEY = "sk-or-..."` in the `env` table of this user-only config instead (never commit it).

The direct CLI equivalent for the entry is:

```bash
codex mcp add secondjudge --env SECONDJUDGE_PROVIDER=openrouter --env SECONDJUDGE_MCP_MODEL=jev-1.16.0 -- npx -y secondjudge-mcp@latest
```

After using the raw CLI, add `env_vars = ["OPENROUTER_API_KEY"]` to the generated entry; `connect` performs this small update for you.

## Verify

Fully restart Codex (new processes pick up new user environment variables). Confirm the server is listed with `codex mcp list` or your MCP status UI, then ask Codex to call `secondjudge_probability`; check `model`, `model_status`, `provider`, and usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later). Update the `[mcp_servers.secondjudge.env]` table and `env_vars`/credentials, restart Codex, and rerun the smoke test.
