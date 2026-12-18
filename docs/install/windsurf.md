# Windsurf

## Config location

Windsurf / Cascade configuration location changed with the Devin Desktop transition:

- **Current Devin Desktop / Windsurf docs:** `~/.config/devin/mcp_config.json` (macOS/Linux) or `%APPDATA%\devin\mcp_config.json` (Windows).
- **Legacy Windsurf / Cascade path:** `~/.codeium/windsurf/mcp_config.json` (still imported by some Windsurf-branded installs).
- You can also open the active MCP config from **Settings → Tools → Windsurf Settings → Add Server / MCP config**.

The schema is the same `mcpServers` block, and `${env:VAR_NAME}` interpolation is supported in `command`, `args`, and `env`.

## Let your agent install it

Paste this into Windsurf/Cascade:

```text
Install the Second Judge MCP server in Windsurf's active MCP config. Find the config Windsurf/Cascade actually reads; prefer `~/.config/devin/mcp_config.json` (or `%APPDATA%\devin\mcp_config.json` on Windows) when present, otherwise use `~/.codeium/windsurf/mcp_config.json` if that is my active layout.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `mcpServers.secondjudge` with command `npx`, args `["-y", "secondjudge-mcp@latest"]`,
and env `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and
`OPENROUTER_API_KEY=${env:OPENROUTER_API_KEY}`.

Merge into my existing `mcpServers` object without removing other servers. First check whether
OPENROUTER_API_KEY is already available; if not, ask whether I want the default or another provider/model.
For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my
clipboard. Read the clipboard locally without echoing it, store it in my user environment, and clear the
clipboard afterward. Never ask me to paste the key into chat or commit it. If I choose another
provider/model, follow https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Refresh MCP servers or restart Windsurf, then verify the secondjudge_* tools load and run one smoke
test with secondjudge_probability, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to AGENTS.md, .windsurf/rules/*.md, or .devin/rules/*.md, wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Set `OPENROUTER_API_KEY` in the environment Windsurf launches from, then merge this into the active `mcp_config.json`:

```json
{
  "mcpServers": {
    "secondjudge": {
      "command": "npx",
      "args": ["-y", "secondjudge-mcp@latest"],
      "env": {
        "OPENROUTER_API_KEY": "${env:OPENROUTER_API_KEY}",
        "SECONDJUDGE_PROVIDER": "openrouter",
        "SECONDJUDGE_MCP_MODEL": "jev-1.16.0"
      }
    }
  }
}
```

If interpolation is unavailable, use the literal key in the user-scoped config only. On Windows, use `npx.cmd` if `npx` is not found.

## Verify

Refresh the MCP list from the Cascade/MCP panel or restart the app. Ask the agent to call `secondjudge_probability`; confirm `provider: "openrouter"`, `model`, `model_status`, and usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later), reload the MCP config, and rerun the smoke test.