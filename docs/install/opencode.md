# OpenCode

## Config location

- **Global:** `~/.config/opencode/opencode.json` (Windows: `C:\Users\<you>\.config\opencode\opencode.json`).
- **Project:** `opencode.json` in the project root.

OpenCode lives under the `mcp` key and expands environment references written as `{env:VAR_NAME}` inside JSON strings.

## Let your agent install it

Paste this into OpenCode:

```text
Install the Second Judge MCP server in my OpenCode config (global `~/.config/opencode/opencode.json` unless I ask for the project config).

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `mcp.secondjudge` with `"type": "local"`, command `["npx", "-y", "secondjudge-mcp@latest"]`,
and environment `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and
`OPENROUTER_API_KEY={env:OPENROUTER_API_KEY}`.

Merge into my existing `mcp` object without removing other servers. First check whether OPENROUTER_API_KEY
is already available; if not, ask whether I want the default or another provider/model. For the default,
ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard. Read it
locally without echoing it, store it in my user environment, and clear the clipboard afterward. Never ask
me to paste the key into chat or commit it. If I choose another provider/model, follow
https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Tell me to reload OpenCode / open a new session, then verify the secondjudge_* tools load and run one
smoke test with secondjudge_probability, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to ~/.config/opencode/AGENTS.md (or project AGENTS.md), wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers.
In the rule block, keep the Code Mode note: inside OpenCode's `execute` script, call Second Judge tools by the namespaced path `tools.secondjudge.<tool>` (for example `tools.secondjudge.secondjudge_gate`), not as bare names. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Merge this into your `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "secondjudge": {
      "type": "local",
      "command": ["npx", "-y", "secondjudge-mcp@latest"],
      "environment": {
        "OPENROUTER_API_KEY": "{env:OPENROUTER_API_KEY}",
        "SECONDJUDGE_PROVIDER": "openrouter",
        "SECONDJUDGE_MCP_MODEL": "jev-1.16.0"
      }
    }
  }
}
```

Set `OPENROUTER_API_KEY` in the environment OpenCode launches from. If you prefer a literal key, put it only in your user-scoped config, never in a project file.

## Verify

Reload OpenCode or start a new session. The server should appear in MCP/tool discovery with the `secondjudge_` tools. Ask the agent to call `secondjudge_probability`; confirm `provider: "openrouter"`, `model`, `model_status`, and usage. If the tools are missing, check that the entry is under `mcp` (not nested under another server) and that you restarted OpenCode after setting the key.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later). Update `mcp.secondjudge.environment` (or add a new key) and restart OpenCode or open a new session.
## Optional hooks plugin: pre-edit reminder and completion gate

To surface Second Judge earlier and enforce the Backlog.md completion gate in OpenCode, copy [`examples/opencode-gate/secondjudge-gate.js`](../../examples/opencode-gate/secondjudge-gate.js) to `~/.config/opencode/plugins/secondjudge-gate.js`, then reload OpenCode or start a new session. Before the first tool call of each user turn, the plugin injects one advisory reminder to use `secondjudge_decide` for consequential mid-task choices; routine or deterministic work is exempt. A completed `secondjudge_decide` suppresses the early reminder for that turn, and `session.idle` resets it for the next turn. Separately, the plugin still blocks `backlog task edit <ID> -s Done` until the task has an accepted `secondjudge_gate` receipt, injects the default gate item into new Backlog.md projects, and reminds about final verification after unjudged edits. It supports OpenCode 2.x (`setup(ctx)` with tool/session/event hooks) and legacy 1.x `server` hooks. See [`examples/opencode-gate/README.md`](../../examples/opencode-gate/README.md) for install commands, what the gate blocks, audit logging, and troubleshooting `PluginModule.LoadError: Missing key at ["default"]["effect"]`.

If OpenCode opens many project locations, each location may spawn its own local (stdio) MCP server process. If you want one shared process instead, run the shared HTTP server (`secondjudge-mcp --http`) once and point OpenCode at it with an entry such as `"secondjudge": { "type": "remote", "url": "http://127.0.0.1:8080/mcp" }`.
