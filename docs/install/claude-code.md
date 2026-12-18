# Claude Code

## Config location

- **User scope (recommended for all projects):** managed by `claude mcp add --scope user`, stored in `~/.claude.json`.
- **Project scope:** `.mcp.json` at the repo root. Commit only environment-variable references, never a literal key.
- Claude Code expands `${VAR}` references in server configuration.

## Let your agent install it

Paste this into Claude Code:

```text
Install the Second Judge MCP server for Claude Code using user scope.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm the user-scope Claude Code config can be written; if it is missing or you cannot write it, ask me before falling back to a project-scope file.

Default to Jev 1.16 on OpenRouter: server name `secondjudge`, command `npx -y secondjudge-mcp@latest`,
env `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and `OPENROUTER_API_KEY`.

First check whether OPENROUTER_API_KEY is already available; if it is, reuse it without printing it.
Otherwise ask me whether I want the default or another provider/model. For the default, ask me to copy
an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard. Read the clipboard
locally without echoing it, store it safely (prefer my user environment / `${OPENROUTER_API_KEY}`
reference), and clear the clipboard afterward. Never ask me to paste the key into chat or write it
to a committed file. If I choose another provider/model, walk me through the options in
https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

After updating the config, tell me to restart Claude Code, then verify the `secondjudge_*` tools load,
run one smoke test with `secondjudge_probability`, and show me model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to ~/.claude/CLAUDE.md (or project CLAUDE.md), wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Set `OPENROUTER_API_KEY` in your user environment first so the reference resolves, then add the server:

```bash
claude mcp add --scope user --transport stdio --env OPENROUTER_API_KEY='${OPENROUTER_API_KEY}' --env SECONDJUDGE_PROVIDER=openrouter --env SECONDJUDGE_MCP_MODEL=jev-1.16.0 secondjudge -- npx -y secondjudge-mcp@latest
```

Or add this to a user-scoped Claude config, or to `.mcp.json` if you want the server registered per project:

```json
{
  "mcpServers": {
    "secondjudge": {
      "type": "stdio",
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

If environment references are not propagated by your launcher, replace only the key value with the literal key in your user-scoped config (never commit that file’s secret).

## Verify

Restart Claude Code or open a new session, then run `claude mcp list` or `/mcp`. Ask Claude to call `secondjudge_probability` with a simple proposition; the result should include `provider: "openrouter"`, a `model`, a `model_status`, and token usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later), then restart Claude Code and rerun the smoke test.