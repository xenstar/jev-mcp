// Package self-update for the secondjudge-mcp CLI.
// `update --check` is read-only: it compares the installed version with the
// latest npm release. `update` upgrades a global npm install, refreshes any
// copied Second Judge skill folders, and restarts the default managed Windows
// HTTP task when it is running. npx caches and local checkouts are refused with
// guidance instead of being modified.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "secondjudge-mcp";
const DEFAULT_REGISTRY_URL = "https://registry.npmjs.org/secondjudge-mcp/latest";
const DEFAULT_TIMEOUT_MS = 5000;
const INSTALL_TIMEOUT_MS = 120000;
const WINDOWS_TASK_NAME = "SecondJudge-HttpMCP";
const SKILL_PATHS = [
  [".agents", "skills", "secondjudge"],
  [".codex", "skills", "secondjudge"],
  [".claude", "skills", "secondjudge"],
  [".cursor", "skills", "secondjudge"],
  [".opencode", "skills", "secondjudge"],
  [".config", "opencode", "skills", "secondjudge"],
] as const;

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export type CommandRunner = (command: string, args: string[], options?: RunOptions) => CommandResult;
export type LatestVersionFetcher = (timeoutMs: number, currentVersion: string) => Promise<string>;

export interface UpdateCliOptions {
  packageVersion?: string;
  packageRoot?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  runner?: CommandRunner;
  fetchLatest?: LatestVersionFetcher;
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
  timeoutMs?: number;
}

type InstallMode = "npx" | "global" | "local";

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const UPDATE_HELP = `secondjudge-mcp update [--check] [--json]

Check for and install the latest Second Judge release.

  --check   Read-only: show installed and latest versions, then exit
  --json    Print machine-readable JSON

\`update\` upgrades a global npm install. It does not modify npx caches or
local checkouts; use \`npx -y secondjudge-mcp@latest\` for npx launches or update
the checkout with git. When a global upgrade changes files, existing copied
skill folders and a running default Windows HTTP task (SecondJudge-HttpMCP)
are refreshed.
`;

function quoteCmdArgument(value: string): string {
  return /^[A-Za-z0-9_@./:=+-]+$/.test(value) ? value : `"${value.replaceAll('"', '""')}"`;
}

export function runCommand(command: string, args: string[], options: RunOptions = {}): CommandResult {
  // npm is a .cmd shim on Windows; Node cannot execute .cmd files directly
  // without a shell, so route only that shim through cmd.exe with fixed args.
  const batch = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  const executable = batch ? (options.env?.ComSpec ?? process.env.ComSpec ?? "cmd.exe") : command;
  const spawnArgs = batch ? ["/d", "/s", "/c", [command, ...args].map(quoteCmdArgument).join(" ")] : args;
  const result = spawnSync(executable, spawnArgs, {
    encoding: "utf8",
    env: options.env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs ?? 30000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

function parseVersion(raw: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** Standard semver comparison, with build metadata ignored. */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`Invalid version string: ${!a ? left : right}`);
  for (const key of ["major", "minor", "patch"] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index++) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) return Number(leftPart) > Number(rightPart) ? 1 : -1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

export function isUpdateAvailable(currentVersion: string, latestVersion: string): boolean {
  return compareVersions(latestVersion, currentVersion) > 0;
}

async function fetchLatestVersionFromRegistry(
  registryUrl: string,
  timeoutMs: number,
  currentVersion: string,
): Promise<string> {
  const response = await fetch(registryUrl, {
    headers: {
      accept: "application/json",
      "user-agent": `${PACKAGE_NAME}/${currentVersion}`,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`registry responded HTTP ${response.status}`);
  const payload = (await response.json()) as { version?: unknown };
  if (typeof payload.version !== "string" || !payload.version.trim()) {
    throw new Error("registry response did not include a version");
  }
  return payload.version.trim();
}

function errorMessage(error: unknown, timeoutMs: number): string {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return `timed out after ${timeoutMs} ms`;
    return error.message;
  }
  return String(error);
}

function readPackageVersion(packageRoot: string): string | null {
  try {
    const payload = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { version?: unknown };
    return typeof payload.version === "string" && payload.version.trim() ? payload.version.trim() : null;
  } catch {
    return null;
  }
}

function comparablePath(value: string): string {
  const normalized = value.replaceAll("\\", "/").replace(/\/+$/, "");
  return /^[A-Za-z]:\//.test(value) ? normalized.toLowerCase() : normalized;
}

function npmCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? "npm.cmd" : "npm";
}

function powerShellCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? "powershell.exe" : "pwsh";
}

function commandDetail(result: CommandResult): string {
  if (result.error) return result.error.message;
  const detail = (result.stderr || result.stdout)
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  return detail ? `${detail} (exit ${result.status ?? "unknown"})` : `exit ${result.status ?? "unknown"}`;
}

function globalNpmRoot(runner: CommandRunner, npm: string, env: NodeJS.ProcessEnv): string {
  const result = runner(npm, ["root", "-g"], { env, timeoutMs: 15000 });
  if (result.error || result.status !== 0) {
    throw new Error(`Could not locate the global npm root: ${commandDetail(result)}`);
  }
  const root = result.stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  if (!root) throw new Error("Could not locate the global npm root: npm root -g returned no path");
  return root;
}

function detectInstallMode(packageRoot: string, globalRoot: string, platform: NodeJS.Platform): InstallMode {
  const normalizedRoot = comparablePath(packageRoot).replaceAll("\\", "/").toLowerCase();
  if (/(^|\/)_npx\//.test(normalizedRoot)) return "npx";
  const expectedRoot = join(globalRoot, PACKAGE_NAME);
  const left = platform === "win32" ? comparablePath(packageRoot).toLowerCase() : comparablePath(packageRoot);
  const right = platform === "win32" ? comparablePath(expectedRoot).toLowerCase() : comparablePath(expectedRoot);
  return left === right ? "global" : "local";
}

function windowsServiceQuery(
  runner: CommandRunner,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { state: "running" | "stopped" | "absent" | "unknown"; error?: string } {
  const script = `$t = Get-ScheduledTask -TaskName '${WINDOWS_TASK_NAME}' -TaskPath '\\' -ErrorAction SilentlyContinue; if (-not $t) { 'absent' } elseif ($t.State -eq 'Running') { 'running' } else { 'stopped' }`;
  const result = runner(
    powerShellCommand(platform),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { env, timeoutMs: 15000 },
  );
  if (result.error || result.status !== 0) return { state: "unknown", error: commandDetail(result) };
  const line = result.stdout
    .trim()
    .split(/\r?\n/)
    .map((part) => part.trim().toLowerCase())
    .at(-1);
  if (line === "running" || line === "stopped" || line === "absent") return { state: line };
  return { state: "unknown", error: `unexpected task state: ${line || "empty"}` };
}

function windowsServiceAction(
  action: "stop" | "start",
  runner: CommandRunner,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { ok: true } | { ok: false; error: string } {
  const verb = action === "stop" ? "Stop-ScheduledTask" : "Start-ScheduledTask";
  const script = `${verb} -TaskName '${WINDOWS_TASK_NAME}' -TaskPath '\\' -ErrorAction Stop`;
  const result = runner(
    powerShellCommand(platform),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { env, timeoutMs: 15000 },
  );
  if (result.error || result.status !== 0) return { ok: false, error: commandDetail(result) };
  return { ok: true };
}

function refreshSkillDirectories(
  packageRoot: string,
  homeDir: string,
  warnings: string[],
): string[] {
  const source = join(packageRoot, "skills", "secondjudge");
  if (!existsSync(join(source, "SKILL.md"))) return [];
  const refreshed: string[] = [];
  for (const parts of SKILL_PATHS) {
    const destination = join(homeDir, ...parts);
    if (!existsSync(join(destination, "SKILL.md"))) continue;
    if (comparablePath(source).toLowerCase() === comparablePath(destination).toLowerCase()) continue;
    const temporary = `${destination}.secondjudge-update-${process.pid}`;
    try {
      rmSync(temporary, { recursive: true, force: true });
      cpSync(source, temporary, { recursive: true });
      rmSync(destination, { recursive: true, force: true });
      try {
        renameSync(temporary, destination);
      } catch {
        cpSync(temporary, destination, { recursive: true });
        rmSync(temporary, { recursive: true, force: true });
      }
      refreshed.push(destination);
    } catch (error) {
      rmSync(temporary, { recursive: true, force: true });
      warnings.push(`Could not refresh skill directory ${destination}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return refreshed;
}

export async function runUpdateCli(argv: string[], options: UpdateCliOptions = {}): Promise<number> {
  const out = options.writeStdout ?? ((text: string) => process.stdout.write(text));
  const err = options.writeStderr ?? ((text: string) => process.stderr.write(text));
  let check = false;
  let json = false;

  for (const arg of argv) {
    const lower = arg.toLowerCase();
    if (lower === "--help" || lower === "-h") {
      out(UPDATE_HELP);
      return 0;
    }
    if (lower === "--check") check = true;
    else if (lower === "--json") json = true;
    else {
      err(`Unknown update option: ${arg}\n\n${UPDATE_HELP}`);
      return 1;
    }
  }

  const packageRoot = options.packageRoot ?? fileURLToPath(new URL("..", import.meta.url));
  const currentVersion = options.packageVersion ?? readPackageVersion(packageRoot);
  if (!currentVersion) {
    err(`Could not read the installed ${PACKAGE_NAME} version from ${join(packageRoot, "package.json")}.\n`);
    return 1;
  }
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const registryUrl = env.SECONDJUDGE_UPDATE_REGISTRY_URL?.trim() || DEFAULT_REGISTRY_URL;
  const fetchLatest: LatestVersionFetcher =
    options.fetchLatest ?? ((waitMs, version) => fetchLatestVersionFromRegistry(registryUrl, waitMs, version));

  let latestVersion: string;
  try {
    latestVersion = await fetchLatest(timeoutMs, currentVersion);
    compareVersions(latestVersion, latestVersion);
  } catch (error) {
    const message = `Could not check for updates: ${errorMessage(error, timeoutMs)}`;
    if (json) out(JSON.stringify({ ok: false, package: PACKAGE_NAME, currentVersion, error: message }, null, 2) + "\n");
    else err(`${message}\n`);
    return 1;
  }

  const updateAvailable = isUpdateAvailable(currentVersion, latestVersion);

  if (check) {
    if (json) {
      out(
        JSON.stringify(
          { ok: true, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable },
          null,
          2,
        ) + "\n",
      );
    } else {
      out(`${PACKAGE_NAME} ${currentVersion}\nLatest: ${latestVersion}\n`);
      if (updateAvailable) {
        out(
          `Update available. Run \`secondjudge-mcp update\` for a global install, or use \`npx -y ${PACKAGE_NAME}@latest\` for npx launches.\n`,
        );
      } else {
        out("You are up to date.\n");
      }
    }
    return 0;
  }

  if (!updateAvailable) {
    if (json) {
      out(
        JSON.stringify(
          {
            ok: true,
            package: PACKAGE_NAME,
            currentVersion,
            latestVersion,
            updateAvailable: false,
            updated: false,
          },
          null,
          2,
        ) + "\n",
      );
    } else {
      out(`${PACKAGE_NAME} ${currentVersion} is already up to date (latest: ${latestVersion}).\n`);
    }
    return 0;
  }

  const runner = options.runner ?? runCommand;
  const npm = npmCommand(platform);
  let globalRoot: string;
  try {
    globalRoot = globalNpmRoot(runner, npm, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) {
      out(
        JSON.stringify(
          { ok: false, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable: true, error: message },
          null,
          2,
        ) + "\n",
      );
    } else {
      err(`${message}\n`);
    }
    return 1;
  }

  const installMode = detectInstallMode(packageRoot, globalRoot, platform);
  if (installMode === "npx") {
    const message =
      "This copy is running from the ephemeral npx cache, which cannot be upgraded in place. " +
      "Use `npx -y secondjudge-mcp@latest` in your MCP config and restart the harness, or install globally with `npm install -g secondjudge-mcp@latest` and run `secondjudge-mcp update`.";
    if (json) {
      out(
        JSON.stringify(
          { ok: false, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable: true, installMode, error: message },
          null,
          2,
        ) + "\n",
      );
    } else err(`${message}\n`);
    return 1;
  }
  if (installMode === "local") {
    const message =
      `This copy is running from a local checkout or project install (${packageRoot}), not the global npm install. ` +
      "Update the checkout with git, or install the package globally with `npm install -g secondjudge-mcp@latest` and run `secondjudge-mcp update`.";
    if (json) {
      out(
        JSON.stringify(
          { ok: false, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable: true, installMode, error: message },
          null,
          2,
        ) + "\n",
      );
    } else err(`${message}\n`);
    return 1;
  }

  const warnings: string[] = [];
  let serviceStatus = platform === "win32" ? "unknown" : "not-windows";
  let stoppedForUpdate = false;
  if (platform === "win32") {
    const query = windowsServiceQuery(runner, platform, env);
    if (query.state === "running") {
      const stopped = windowsServiceAction("stop", runner, platform, env);
      if (stopped.ok) {
        stoppedForUpdate = true;
      } else {
        serviceStatus = "stop-failed";
        warnings.push(`Could not stop Windows scheduled task '${WINDOWS_TASK_NAME}': ${stopped.error}`);
      }
    } else if (query.state === "stopped") {
      serviceStatus = "not-running";
    } else if (query.state === "absent") {
      serviceStatus = "not-installed";
    } else {
      serviceStatus = "query-failed";
      warnings.push(`Could not inspect Windows scheduled task '${WINDOWS_TASK_NAME}': ${query.error ?? "unknown error"}`);
    }
  }

  const install = runner(npm, ["install", "-g", `${PACKAGE_NAME}@latest`], {
    env,
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  if (install.error || install.status !== 0) {
    if (stoppedForUpdate) {
      const restarted = windowsServiceAction("start", runner, platform, env);
      if (restarted.ok) warnings.push(`Restarted Windows scheduled task '${WINDOWS_TASK_NAME}' under the previous installation.`);
      else warnings.push(`Could not restart Windows scheduled task '${WINDOWS_TASK_NAME}' after the failed upgrade: ${restarted.error}`);
    }
    const message = `npm install -g ${PACKAGE_NAME}@latest failed: ${commandDetail(install)}`;
    if (json) {
      out(
        JSON.stringify(
          { ok: false, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable: true, installMode, error: message, warnings },
          null,
          2,
        ) + "\n",
      );
    } else {
      err(`${message}\n`);
      for (const warning of warnings) err(`Warning: ${warning}\n`);
    }
    return 1;
  }

  const installedVersion: string | null = readPackageVersion(join(globalRoot, PACKAGE_NAME));
  let verificationError: string | null = null;
  if (!installedVersion) {
    verificationError = `npm reported success, but ${join(globalRoot, PACKAGE_NAME, "package.json")} could not be read.`;
  } else {
    try {
      if (compareVersions(installedVersion, latestVersion) < 0) {
        verificationError = `npm reported success, but the installed version is ${installedVersion} (expected ${latestVersion} or newer).`;
      }
    } catch (error) {
      verificationError = `npm reported success, but the installed version ${installedVersion} is invalid: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  if (verificationError) {
    if (stoppedForUpdate) {
      const restarted = windowsServiceAction("start", runner, platform, env);
      if (restarted.ok) warnings.push(`Restarted Windows scheduled task '${WINDOWS_TASK_NAME}' under the previous installation.`);
      else warnings.push(`Could not restart Windows scheduled task '${WINDOWS_TASK_NAME}': ${restarted.error}`);
    }
    if (json) {
      out(
        JSON.stringify(
          { ok: false, package: PACKAGE_NAME, currentVersion, latestVersion, updateAvailable: true, installMode, error: verificationError, warnings },
          null,
          2,
        ) + "\n",
      );
    } else {
      err(`${verificationError}\n`);
      for (const warning of warnings) err(`Warning: ${warning}\n`);
    }
    return 1;
  }

  if (stoppedForUpdate) {
    const restarted = windowsServiceAction("start", runner, platform, env);
    if (restarted.ok) serviceStatus = "restarted";
    else {
      serviceStatus = "start-failed";
      warnings.push(`Could not restart Windows scheduled task '${WINDOWS_TASK_NAME}': ${restarted.error}`);
    }
  }

  const refreshedSkills = refreshSkillDirectories(packageRoot, options.homeDir ?? homedir(), warnings);

  if (json) {
    out(
      JSON.stringify(
        {
          ok: true,
          package: PACKAGE_NAME,
          currentVersion,
          latestVersion,
          installedVersion,
          updateAvailable: true,
          updated: true,
          installMode,
          serviceStatus,
          serviceRefreshed: serviceStatus === "restarted",
          skillsRefreshed: refreshedSkills,
          warnings,
        },
        null,
        2,
      ) + "\n",
    );
  } else {
    out(`Updated ${PACKAGE_NAME}: ${currentVersion} -> ${installedVersion}.\n`);
    if (serviceStatus === "restarted") out(`Restarted Windows scheduled task '${WINDOWS_TASK_NAME}'.\n`);
    else if (serviceStatus === "not-running") out(`Windows scheduled task '${WINDOWS_TASK_NAME}' is not running; it will load the new version on next start.\n`);
    else if (serviceStatus === "not-installed") out("No default Windows HTTP task was found; service restart skipped.\n");
    for (const skill of refreshedSkills) out(`Refreshed skill: ${skill}\n`);
    for (const warning of warnings) err(`Warning: ${warning}\n`);
  }
  return 0;
}