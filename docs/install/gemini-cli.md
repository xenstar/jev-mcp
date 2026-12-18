# Gemini CLI

## Config location

- **User:** `~/.gemini/settings.json`
- **Project:** `.gemini/settings.json`

Gemini CLI uses `mcpServers` and expands `${VAR_NAME}` (or `$VAR_NAME`) in the `env` block on all platforms.

## Let your agent install it

Paste this into Gemini CLI:

```text
Install the Second Judge MCP server in my user Gemini CLI settings at `~/.gemini/settings.json`.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `mcpServers.secondjudge` with command `npx`, args `["-y", "secondjudge-mcp@latest"]`,
and env `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and
`OPENROUTER_API_KEY=${OPENROUTER_API_KEY}`.

Merge into my existing `mcpServers` object without removing other servers. First check whether
OPENROUTER_API_KEY is already available; if not, ask whether I want the default or another provider/model.
For the default, ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my
clipboard. Read the clipboard locally without echoing it, store it in my user environment, and clear the
clipboard afterward. Never ask me to paste the key into chat or commit it. If I choose another
provider/model, follow https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Restart Gemini CLI, then verify the secondjudge_* tools load and run one smoke test with
secondjudge_probability, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to GEMINI.md or ~/.gemini/GEMINI.md, wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Set `OPENROUTER_API_KEY` in the environment Gemini CLI launches from, then merge this into `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "secondjudge": {
      "command": "npx",
      "args": ["-y", "secondjudge-mcp@latest"],
      "env": {
        "OPENROUTER_API_KEY": "${OPENROUTER_API_KEY}",
        "SECONDJUDGE_PROVIDER": "openrouter",
        "SECONDJUDGE_MCP_MODEL": "jev-1.16.0"
      }
    }
  }
}
```

On Windows, `%OPENROUTER_API_KEY%` is also accepted in the env block, or use the literal key in the user-scoped settings file only. Try `npx.cmd` if `npx` cannot be resolved.

## Verify

Start a new Gemini CLI session and inspect the MCP server/tool list. Ask Gemini to call `secondjudge_probability`; confirm `provider: "openrouter"`, `model`, `model_status`, and usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later), start a new Gemini CLI session, and rerun the smoke test.