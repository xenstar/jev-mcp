// Thin setup for Codex MCP registration. The default is stdio with absolute
// package paths, so Codex owns the server and no background service is needed.
// HTTP sharing is explicit and delegates to the Windows autostart installer.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_NAME = "secondjudge";
const LEGACY_NAMES = new Set(["jev", "second-judge", "second_judge", "secondjudge-mcp", "second-judge-mcp"]);
const DEFAULT_PROVIDER = "openrouter";
const DEFAULT_MODEL = "jev-1.16.0";
const DEFAULT_HTTP_URL = "http://127.0.0.1:8080/mcp";

const HELP = `secondjudge-mcp connect codex

Register one canonical Second Judge MCP entry in Codex.

Usage:
  secondjudge-mcp connect codex [--transport stdio|http] [--provider NAME] [--model ID] [--start]

Options:
  --transport stdio   Use an absolute Node + package path (default; no service)
  --transport http    Windows only: install/start the shared HTTP logon task,
                      then register ${DEFAULT_HTTP_URL}
  --provider NAME     Provider for a new/replaced stdio entry (default openrouter)
  --model ID          Model for a new/replaced stdio entry (default jev-1.16.0)
  --start             With --transport http, start the task now
  --help              Show this help

The command uses the official \`codex mcp\` commands. It reuses a matching
\`secondjudge\` entry, replaces a stale Second Judge entry, and removes only
legacy aliases proven to belong to Second Judge. An unrecognized entry named
\`secondjudge\` is never overwritten.
`;

export type CommandResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv },
) => CommandResult;

type CodexServer = {
  name: string;
  transport?: {
    type?: string;
    command?: string | null;
    args?: string[] | null;
    url?: string | null;
    env?: Record<string, string> | null;
    env_vars?: string[] | null;
  };
};

export type ConnectCodexOptions = {
  transport?: "stdio" | "http";
  provider?: string;
  model?: string;
  start?: boolean;
  codexHome?: string;
  configPath?: string;
  nodePath?: string;
  entryPath?: string;
  packageRoot?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
};

function defaultRunner(command: string, args: string[], options?: { env?: NodeJS.ProcessEnv }): CommandResult {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: options?.env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const left = normalize(a).replace(/[\\/]+$/, "");
  const right = normalize(b).replace(/[\\/]+$/, "");
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isSecondJudgeTransport(server: CodexServer): boolean {
  const transport = server.transport;
  if (!transport) return false;
  const launch = [transport.command ?? "", ...(transport.args ?? [])].join(" ").toLowerCase().replaceAll("\\", "/");
  if (/(secondjudge-mcp|second-judge|secondjudge\/|jev-agent-tools|jev-mcp)/.test(launch)) return true;
  const envNames = [...Object.keys(transport.env ?? {}), ...(transport.env_vars ?? [])].map((name) => name.toUpperCase());
  if (envNames.some((name) => name.startsWith("SECONDJUDGE_") || name.startsWith("JEV_"))) return true;
  const url = transport.url?.toLowerCase().replace(/\/$/, "");
  if (url === DEFAULT_HTTP_URL && [SERVER_NAME, ...LEGACY_NAMES].includes(server.name.toLowerCase())) return true;
  if (server.name.toLowerCase() === SERVER_NAME && url) {
    try {
      const parsed = new URL(url);
      return (
        parsed.pathname === "/mcp" &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
      );
    } catch {}
  }
  return false;
}

function credentialEnvNames(provider: string): string[] {
  switch (provider) {
    case "typesafe":
      return ["TYPESAFE_API_KEY"];
    case "cloudflare":
      return ["SECONDJUDGE_CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
    case "vercel":
      return ["AI_GATEWAY_API_KEY"];
    case "openai-decisions":
    case "compatible":
      return ["SECONDJUDGE_API_KEY", "SECONDJUDGE_API_BASE_URL"];
    case "local":
      return ["SECONDJUDGE_LOCAL_PORT"];
    default:
      return ["OPENROUTER_API_KEY"];
  }
}

function parseEnvVarsArray(line: string): string[] | null {
  const match = line.match(/^\s*env_vars\s*=\s*\[(.*)\]\s*(?:#.*)?$/i);
  return match ? Array.from(match[1].matchAll(/"([^"]+)"/g), (item) => item[1]) : null;
}

/**
 * Codex's CLI cannot add `env_vars` forwarding. After the official add command,
 * add only the required names to the generated `[mcp_servers.secondjudge]`
 * table, preserving every other config line. Unsupported layouts fail closed.
 */
export function addCodexEnvVars(
  configText: string,
  requiredNames: string[],
): { ok: true; text: string; changed: boolean } | { ok: false; error: string } {
  const eol = configText.includes("\r\n") ? "\r\n" : "\n";
  const ended = configText.endsWith("\n");
  const lines = configText.split(/\r?\n/);
  if (ended) lines.pop();
  const header = lines.findIndex((line) => /^\s*\[mcp_servers\.secondjudge\]\s*(?:#.*)?$/.test(line));
  if (header < 0) {
    return {
      ok: false,
      error: "Codex did not generate a canonical [mcp_servers.secondjudge] table. Add env_vars there manually.",
    };
  }
  let end = lines.length;
  for (let index = header + 1; index < lines.length; index++) {
    if (/^\s*\[/.test(lines[index])) {
      end = index;
      break;
    }
  }
  let envLine = -1;
  let existing: string[] = [];
  for (let index = header + 1; index < end; index++) {
    if (/^\s*env_vars\s*=/.test(lines[index])) {
      if (envLine >= 0) return { ok: false, error: "Multiple env_vars assignments for secondjudge; merge them manually." };
      const parsed = parseEnvVarsArray(lines[index]);
      if (parsed === null) {
        return { ok: false, error: "secondjudge env_vars is multi-line or unsupported; add the required names manually." };
      }
      envLine = index;
      existing = parsed;
    }
  }
  const merged = [...existing];
  for (const name of requiredNames) if (!merged.includes(name)) merged.push(name);
  const changed = envLine < 0 || merged.length !== existing.length || merged.some((name, index) => name !== existing[index]);
  if (!changed) return { ok: true, text: configText, changed: false };
  const rendered = `env_vars = [${merged.map((name) => JSON.stringify(name)).join(", ")}]`;
  if (envLine >= 0) lines[envLine] = rendered;
  else lines.splice(header + 1, 0, rendered);
  return { ok: true, text: lines.join(eol) + (ended ? eol : ""), changed: true };
}

function commandFailure(prefix: string, result: CommandResult): string {
  if (result.error) return `${prefix}: ${result.error.message}`;
  const detail = (result.stderr || result.stdout).trim().split(/\r?\n/).at(-1);
  return `${prefix} (exit ${result.status ?? "unknown"})${detail ? `: ${detail}` : ""}`;
}

function isCanonicalStdio(
  server: CodexServer | undefined,
  nodePath: string,
  entryPath: string,
  platform: NodeJS.Platform,
): boolean {
  const transport = server?.transport;
  if (!transport || transport.type !== "stdio" || !transport.command) return false;
  if (!samePath(transport.command, nodePath, platform)) return false;
  const args = transport.args ?? [];
  if (args.length !== 2 || !samePath(args[0], entryPath, platform) || args[1].toLowerCase() !== "stdio") return false;
  return true;
}

function isCanonicalHttp(server: CodexServer | undefined, url: string): boolean {
  const transport = server?.transport;
  return transport?.type === "streamable_http" && (transport.url ?? "").replace(/\/$/, "") === url.replace(/\/$/, "");
}

export async function runConnectCodex(options: ConnectCodexOptions = {}): Promise<number> {
  const transportKind = options.transport ?? "stdio";
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const run = options.runner ?? defaultRunner;
  const out = options.writeStdout ?? ((text: string) => process.stdout.write(text));
  const err = options.writeStderr ?? ((text: string) => process.stderr.write(text));
  if (transportKind === "http" && platform !== "win32") {
    err("HTTP autostart is currently available on Windows only. Use --transport stdio on this platform.\n");
    return 1;
  }
  if (transportKind === "stdio" && options.start) {
    err("--start applies only to --transport http. Stdio is started by Codex on demand.\n");
    return 1;
  }

  const nodePath = options.nodePath ?? process.execPath;
  const packageRoot = options.packageRoot ?? fileURLToPath(new URL("..", import.meta.url));
  const entryPath = options.entryPath ?? fileURLToPath(new URL("./index.js", import.meta.url));
  if (transportKind === "stdio" && /(^|[\\/])_npx([\\/]|$)/i.test(entryPath)) {
    err("This command is running from an ephemeral npx cache. Run `npm install -g secondjudge-mcp@latest`, then run `secondjudge-mcp connect codex`.\n");
    return 1;
  }

  const listed = run("codex", ["mcp", "list", "--json"], { env });
  if (listed.status !== 0) {
    err(`${commandFailure("Could not inspect Codex MCP configuration", listed)}\n`);
    return 1;
  }
  let servers: CodexServer[];
  try {
    const parsed: unknown = JSON.parse(listed.stdout);
    if (!Array.isArray(parsed)) throw new Error("expected an array");
    servers = parsed as CodexServer[];
  } catch (error) {
    err(`Could not parse \`codex mcp list --json\`: ${(error as Error).message}\n`);
    return 1;
  }

  const configPath = options.configPath ?? join(options.codexHome ?? env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
  const originalConfig = existsSync(configPath) ? readFileSync(configPath, "utf8") : null;
  const restoreConfig = () => {
    try {
      if (originalConfig === null) {
        if (existsSync(configPath)) unlinkSync(configPath);
      } else {
        writeFileSync(configPath, originalConfig, "utf8");
      }
    } catch {}
  };

  const current = servers.find((server) => server.name === SERVER_NAME);
  if (current && !isSecondJudgeTransport(current)) {
    err(`Codex already has an unrecognized MCP entry named \`${SERVER_NAME}\`. It was not changed. Inspect it with \`codex mcp get ${SERVER_NAME}\`.\n`);
    return 1;
  }
  const storedProvider = current?.transport?.env?.SECONDJUDGE_PROVIDER?.trim() || "";
  const storedModel = current?.transport?.env?.SECONDJUDGE_MCP_MODEL?.trim() || "";
  const currentProvider = options.provider ?? (storedProvider || DEFAULT_PROVIDER);
  const currentModel = options.model ?? (storedModel || DEFAULT_MODEL);
  if (!/^[a-z0-9-]+$/i.test(currentProvider) || !/^[A-Za-z0-9._:/-]+$/.test(currentModel)) {
    err("Provider or model contains unsupported characters.\n");
    return 1;
  }
  const credentialNames = credentialEnvNames(currentProvider.toLowerCase());
  const providerChanged =
    options.provider !== undefined &&
    options.provider.toLowerCase() !== (storedProvider || DEFAULT_PROVIDER).toLowerCase();
  const modelChanged = options.model !== undefined && options.model !== (storedModel || DEFAULT_MODEL);
  const canonical =
    !providerChanged &&
    !modelChanged &&
    (transportKind === "stdio"
      ? isCanonicalStdio(current, nodePath, entryPath, platform)
      : isCanonicalHttp(current, DEFAULT_HTTP_URL));

  const removals = servers
    .filter((server) => LEGACY_NAMES.has(server.name.toLowerCase()) && isSecondJudgeTransport(server))
    .map((server) => server.name);
  const changes: string[] = [];

  try {
    if (transportKind === "http") {
      const installer = join(packageRoot, "scripts", "windows", "install-http-autostart.ps1");
      if (!existsSync(installer)) throw new Error(`Windows autostart installer not found: ${installer}`);
      const installArgs = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        installer,
        "-Provider",
        currentProvider,
        "-Model",
        currentModel,
      ];
      if (options.start) installArgs.push("-StartNow");
      const installed = run(platform === "win32" ? "powershell.exe" : "pwsh", installArgs, { env });
      if (installed.status !== 0) throw new Error(commandFailure("Could not install the shared HTTP service", installed));
      changes.push("installed shared HTTP logon task");
    }

    if (current && !canonical) {
      const removed = run("codex", ["mcp", "remove", SERVER_NAME], { env });
      if (removed.status !== 0) throw new Error(commandFailure(`Could not replace ${SERVER_NAME}`, removed));
      changes.push(`replaced ${SERVER_NAME}`);
    }

    if (!canonical) {
      const added =
        transportKind === "stdio"
          ? run(
              "codex",
              [
                "mcp",
                "add",
                SERVER_NAME,
                "--env",
                `SECONDJUDGE_PROVIDER=${currentProvider}`,
                "--env",
                `SECONDJUDGE_MCP_MODEL=${currentModel}`,
                "--",
                nodePath,
                entryPath,
                "stdio",
              ],
              { env },
            )
          : run("codex", ["mcp", "add", SERVER_NAME, "--url", DEFAULT_HTTP_URL], { env });
      if (added.status !== 0) throw new Error(commandFailure("Could not add the canonical Codex MCP entry", added));
      changes.push(`added ${SERVER_NAME} (${transportKind})`);
    }

    if (transportKind === "stdio") {
      if (!existsSync(configPath)) throw new Error(`Codex did not create ${configPath}; no env_vars were changed.`);
      const updated = addCodexEnvVars(readFileSync(configPath, "utf8"), credentialNames);
      if (!updated.ok) throw new Error(updated.error);
      if (updated.changed) {
        writeFileSync(configPath, updated.text, "utf8");
        changes.push(`forwarded ${credentialNames.join(", ")} through env_vars`);
      }
    }

    for (const alias of removals) {
      const removed = run("codex", ["mcp", "remove", alias], { env });
      if (removed.status !== 0) throw new Error(commandFailure(`Could not remove legacy alias ${alias}`, removed));
      changes.push(`removed legacy alias ${alias}`);
    }
  } catch (error) {
    restoreConfig();
    err(`${(error as Error).message}\nCodex configuration was restored to its previous state.\n`);
    return 1;
  }

  const target = transportKind === "stdio" ? `${nodePath} ${entryPath} stdio` : DEFAULT_HTTP_URL;
  out(`${changes.length ? "Connected" : "Already connected"}: Codex -> ${SERVER_NAME} (${transportKind})\n`);
  out(`  target: ${target}\n`);
  if (changes.length) out(`  changes: ${changes.join("; ")}\n`);
  else out("  changes: none\n");
  if (transportKind === "stdio") {
    out(`  provider/model: ${currentProvider} / ${currentModel}\n`);
    if (credentialNames.every((name) => !env[name])) {
      out(`  next: set ${credentialNames[0]} in the environment Codex launches from, then fully restart Codex.\n`);
    } else {
      out("  next: fully restart Codex so it reloads MCP entries and environment variables.\n");
    }
  } else {
    out("  next: fully restart Codex, then verify the secondjudge_* tools.\n");
  }
  return 0;
}

export async function runConnectCli(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  const harness = args[0]?.toLowerCase();
  if (harness !== "codex") {
    process.stderr.write("Usage: secondjudge-mcp connect codex [--transport stdio|http] [--provider NAME] [--model ID] [--start]\n");
    return 1;
  }
  let transport: "stdio" | "http" = "stdio";
  let provider;
  let model;
  let start = false;
  for (let index = 1; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--transport") {
      const value = args[++index]?.toLowerCase();
      if (value !== "stdio" && value !== "http") {
        process.stderr.write("--transport must be stdio or http.\n");
        return 1;
      }
      transport = value;
    } else if (arg === "--provider") {
      provider = args[++index];
      if (!provider) {
        process.stderr.write("--provider requires a value.\n");
        return 1;
      }
    } else if (arg === "--model") {
      model = args[++index];
      if (!model) {
        process.stderr.write("--model requires a value.\n");
        return 1;
      }
    } else if (arg === "--start") {
      start = true;
    } else {
      process.stderr.write(`Unknown connect option: ${arg}\n`);
      return 1;
    }
  }
  return runConnectCodex({ transport, start, provider, model });
}
