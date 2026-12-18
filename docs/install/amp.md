# Amp

## Config location

- **User:** `~/.config/amp/settings.json`
- **Workspace:** `.amp/settings.json`

Amp stores local MCP servers under the top-level `amp.mcpServers` key and expands `${VAR_NAME}` environment references.

## Let your agent install it

Paste this into Amp:

```text
Install the Second Judge MCP server in my user Amp settings at `~/.config/amp/settings.json`.

Before installing, check `node --version`. If Node.js is missing or older than 22, install Node.js 22+ (for example `winget install OpenJS.NodeJS.LTS` on Windows, `brew install node@22` on macOS, or nvm/fnm) or show me the exact command, then verify the version before continuing. Do not say Node.js was installed automatically.

Confirm whether the config path above exists and whether it should be user-scope or project-scope; if it is ambiguous or missing, ask me before creating a new file.

Default to Jev 1.16 on OpenRouter: `amp.mcpServers.secondjudge` with command `npx`, args `["-y", "secondjudge-mcp@latest"]`,
and env `SECONDJUDGE_PROVIDER=openrouter`, `SECONDJUDGE_MCP_MODEL=jev-1.16.0`, and
`OPENROUTER_API_KEY=${OPENROUTER_API_KEY}`.

Merge into my existing settings without removing other keys. First check whether OPENROUTER_API_KEY is
already available; if not, ask whether I want the default or another provider/model. For the default,
ask me to copy an OpenRouter API key from https://openrouter.ai/settings/keys to my clipboard. Read the
clipboard locally without echoing it, store it in my user environment, and clear the clipboard afterward.
Never ask me to paste the key into chat or commit it. If I choose another provider/model, follow
https://github.com/xenstar/second-judge/blob/main/docs/install/README.md step by step.

Reload configuration or restart Amp, then verify the secondjudge_* tools load and run one smoke test
with secondjudge_probability, showing model, model_status, provider, and usage.
Also add the Second Judge agent rule block from https://github.com/xenstar/second-judge/blob/main/docs/install/README.md#default-agent-rule-to-make-second-judge-get-called to AGENT.md / AGENTS.md (workspace or user config), wrapped in `<!-- secondjudge:rule:start -->` and `<!-- secondjudge:rule:end -->` markers. If the markers already exist, update the rule between them instead of adding a duplicate. Copy the skills/secondjudge folder (SKILL.md, reference/tools.md, and reference/agent-policy.md) into the harness's skills directory if supported, replacing any older copy rather than duplicating it; if no writable instruction file or skills directory is available, show me the exact rule and path to add manually.
```

## Manual install

Set `OPENROUTER_API_KEY` in the environment Amp launches from, then merge this into `~/.config/amp/settings.json`:

```json
{
  "amp.mcpServers": {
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

`amp mcp add secondjudge -- npx -y secondjudge-mcp@latest` creates the basic entry, but you still need the environment variables above in the settings file or inherited environment.

## Verify

Reload configuration or restart Amp. Ask Amp to call `secondjudge_probability`; confirm `provider: "openrouter"`, `model`, `model_status`, and usage. If the tools are absent, check that `amp.mcpServers` is at the top level and that Amp was restarted after setting the environment variable.

## Change later

Follow [Changing provider, model, or key later](README.md#changing-provider-model-or-key-later), reload Amp’s configuration, and rerun the smoke test.