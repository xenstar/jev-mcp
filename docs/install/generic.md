# Generic MCP client

Any MCP client can launch Second Judge as a local stdio server using `npx -y secondjudge-mcp@latest`.

## Let your agent install it

Paste this into your agent:

```text
Install the Second Judge MCP server in this harness's MCP configuration.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: server name `secondjudge`, command `npx`, args `["-y", "secondjudge-mcp@latest"]`,
and env `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and `OPENROUTER_API_KEY`.

First check whether OPENROUTER_API_KEY is already available; if not, ask whether I want the default or
another provider/model. For the default, ask me to copy an OpenRouter API key from
https://openrouter.ai/settings/keys to my clipboard. Read the clipboard locally without echoing it, store
it safely, and clear the clipboard afterward. Never ask me to paste the key into chat or commit it.
If I choose another provider/model, follow
https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Reload the harness, verify the secondjudge_* tools load, and run one smoke test with
secondjudge_probability, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to AGENTS.md or the harness global rules file, wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Standard config block

Use the root key your client expects (`mcpServers` for most clients; `mcp` for OpenCode; `amp.mcpServers` for Amp):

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

Replace `${OPENROUTER_API_KEY}` with the client’s own environment-reference syntax, or set `OPENROUTER_API_KEY` in the server environment explicitly (some clients filter inherited environment variables). Keep any literal key in a user-scoped file that cannot be committed.

On Windows, if the client fails to spawn `npx`, use `npx.cmd` as the command (or run `npx` through `cmd /c`).

## Shared HTTP alternative

If your client supports Streamable HTTP and you want one shared process, run `npx -y secondjudge-mcp@latest --http` with the default environment variables above, then register `http://127.0.0.1:8080/mcp` as a remote MCP server. For a non-loopback bind, set `HOST` and `SECONDJUDGE_MCP_AUTH_TOKEN`. See [docs/CONFIGURATION.md](../CONFIGURATION.md) and the [install overview](README.md#optional-shared-http-server).

## Verify

Reload the harness so it reads the new config, confirm the `secondjudge_*` tools are exposed, and ask the agent to call `secondjudge_probability`. The result should include `provider: "openrouter"`, `model`, `model_status`, and token usage.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later), reload the MCP server, and rerun the smoke test.