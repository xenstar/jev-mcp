import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { compareVersions, isUpdateAvailable, runCommand, runUpdateCli } from "../dist/update.js";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const POWERSHELL = process.platform === "win32" ? "powershell.exe" : "pwsh";
const WINDOWS_NPM = "npm.cmd";
const WINDOWS_POWERSHELL = "powershell.exe";

function capture() {
  const stdout = [];
  const stderr = [];
  return {
    stdout,
    stderr,
    writeStdout: (text) => stdout.push(text),
    writeStderr: (text) => stderr.push(text),
    out: () => stdout.join(""),
    err: () => stderr.join(""),
  };
}

function tempDir(prefix = "sj-update-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function writeSkill(root, skillText = "old skill", toolsText = "old tools") {
  writeJson(join(root, "package.json"), { version: "0.18.0" });
  const skillRoot = join(root, "skills", "secondjudge");
  mkdirSync(join(skillRoot, "reference"), { recursive: true });
  writeFileSync(join(skillRoot, "SKILL.md"), skillText);
  writeFileSync(join(skillRoot, "reference", "tools.md"), toolsText);
}

test("compareVersions follows semver ordering and handles prereleases", () => {
  assert.equal(compareVersions("0.18.0", "0.18.0"), 0);
  assert.equal(compareVersions("0.18.0", "0.19.0"), -1);
  assert.equal(compareVersions("0.19.0", "0.18.0"), 1);
  assert.equal(compareVersions("v1.0.0", "0.99.99"), 1);
  assert.equal(compareVersions("0.18.0-beta.1", "0.18.0"), -1);
  assert.equal(compareVersions("0.18.0-beta.2", "0.18.0-beta.10"), -1);
  assert.equal(compareVersions("0.18.0+build.1", "0.18.0"), 0);
  assert.throws(() => compareVersions("not-a-version", "0.18.0"), /Invalid version string/);
  assert.equal(isUpdateAvailable("0.18.0", "0.19.0"), true);
  assert.equal(isUpdateAvailable("0.18.0", "0.18.0"), false);
  assert.equal(isUpdateAvailable("0.19.0", "0.18.0"), false);
});

test("runCommand executes npm root -g through the Windows shim or direct binary", () => {
  const result = runCommand(NPM, ["root", "-g"], { timeoutMs: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.ok(result.stdout.trim().length > 0);
});

test("update --check prints status and supports --json without running commands", async () => {
  let runnerCalls = 0;
  const seen = [];
  const fetchLatest = async (timeoutMs, currentVersion) => {
    seen.push({ timeoutMs, currentVersion });
    return "0.19.0";
  };
  const runner = () => {
    runnerCalls++;
    return { status: 1, stdout: "", stderr: "should not run" };
  };

  const human = capture();
  const humanCode = await runUpdateCli(["--check"], {
    packageVersion: "0.18.0",
    fetchLatest,
    runner,
    timeoutMs: 1234,
    writeStdout: human.writeStdout,
    writeStderr: human.writeStderr,
  });
  assert.equal(humanCode, 0);
  assert.match(human.out(), /secondjudge-mcp 0\.18\.0/);
  assert.match(human.out(), /Latest: 0\.19\.0/);
  assert.match(human.out(), /Update available/);
  assert.match(human.out(), /npx -y secondjudge-mcp@latest/);
  assert.equal(human.err(), "");
  assert.deepEqual(seen, [{ timeoutMs: 1234, currentVersion: "0.18.0" }]);
  assert.equal(runnerCalls, 0);

  const json = capture();
  const jsonCode = await runUpdateCli(["--check", "--json"], {
    packageVersion: "0.18.0",
    fetchLatest: async () => "0.18.0",
    runner,
    writeStdout: json.writeStdout,
    writeStderr: json.writeStderr,
  });
  assert.equal(jsonCode, 0);
  assert.deepEqual(JSON.parse(json.out()), {
    ok: true,
    package: "secondjudge-mcp",
    currentVersion: "0.18.0",
    latestVersion: "0.18.0",
    updateAvailable: false,
  });
  assert.equal(json.err(), "");
});

test("update --check reports offline or malformed registry responses as errors", async () => {
  const human = capture();
  const timeout = new Error("timed out");
  timeout.name = "TimeoutError";
  const code = await runUpdateCli(["--check"], {
    packageVersion: "0.18.0",
    fetchLatest: async () => {
      throw timeout;
    },
    timeoutMs: 2500,
    writeStdout: human.writeStdout,
    writeStderr: human.writeStderr,
  });
  assert.equal(code, 1);
  assert.equal(human.out(), "");
  assert.match(human.err(), /Could not check for updates: timed out after 2500 ms/);

  const json = capture();
  const invalid = await runUpdateCli(["--check", "--json"], {
    packageVersion: "0.18.0",
    fetchLatest: async () => "not-a-version",
    writeStdout: json.writeStdout,
    writeStderr: json.writeStderr,
  });
  assert.equal(invalid, 1);
  const payload = JSON.parse(json.out());
  assert.equal(payload.ok, false);
  assert.match(payload.error, /Could not check for updates: Invalid version string/);

  const unknown = capture();
  const badArg = await runUpdateCli(["--wat"], {
    packageVersion: "0.18.0",
    fetchLatest: async () => "0.19.0",
    writeStdout: unknown.writeStdout,
    writeStderr: unknown.writeStderr,
  });
  assert.equal(badArg, 1);
  assert.match(unknown.err(), /Unknown update option: --wat/);

  const help = capture();
  const helpCode = await runUpdateCli(["--help"], {
    packageVersion: "0.18.0",
    fetchLatest: async () => "0.19.0",
    writeStdout: help.writeStdout,
    writeStderr: help.writeStderr,
  });
  assert.equal(helpCode, 0);
  assert.match(help.out(), /secondjudge-mcp update \[--check\] \[--json\]/);
});

test("update refuses an npx cache and a local checkout without installing", async () => {
  const root = tempDir();
  try {
    const globalRoot = join(root, "npm-global");
    const npxRoot = join(root, "npm-cache", "_npx", "abc123", "node_modules", "secondjudge-mcp");
    writeJson(join(npxRoot, "package.json"), { version: "0.18.0" });
    const calls = [];
    const runner = (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: globalRoot + "\n", stderr: "" };
    };
    const npx = capture();
    const npxCode = await runUpdateCli([], {
      packageRoot: npxRoot,
      platform: "win32",
      homeDir: join(root, "home"),
      fetchLatest: async () => "0.19.0",
      runner,
      writeStdout: npx.writeStdout,
      writeStderr: npx.writeStderr,
    });
    assert.equal(npxCode, 1);
    assert.match(npx.err(), /ephemeral npx cache/);
    assert.match(npx.err(), /npx -y secondjudge-mcp@latest/);
    assert.deepEqual(calls.map((call) => call.args), [["root", "-g"]]);

    const localRoot = join(root, "repo");
    writeJson(join(localRoot, "package.json"), { version: "0.18.0" });
    const localCalls = [];
    const localRunner = (command, args) => {
      localCalls.push({ command, args });
      return { status: 0, stdout: globalRoot + "\n", stderr: "" };
    };
    const local = capture();
    const localCode = await runUpdateCli([], {
      packageRoot: localRoot,
      platform: "win32",
      homeDir: join(root, "home"),
      fetchLatest: async () => "0.19.0",
      runner: localRunner,
      writeStdout: local.writeStdout,
      writeStderr: local.writeStderr,
    });
    assert.equal(localCode, 1);
    assert.match(local.err(), /local checkout or project install/);
    assert.match(local.err(), /Update the checkout with git/);
    assert.deepEqual(localCalls.map((call) => call.args), [["root", "-g"]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("update upgrades a global install, restarts a running Windows task, and refreshes copied skills", async () => {
  const root = tempDir();
  try {
    const globalRoot = join(root, "npm-global");
    const packageRoot = join(globalRoot, "secondjudge-mcp");
    const homeDir = join(root, "home");
    writeSkill(packageRoot);
    for (const parts of [
      [".agents", "skills", "secondjudge"],
      [".codex", "skills", "secondjudge"],
      [".config", "opencode", "skills", "secondjudge"],
    ]) {
      const destination = join(homeDir, ...parts);
      mkdirSync(destination, { recursive: true });
      writeFileSync(join(destination, "SKILL.md"), "old skill");
      writeFileSync(join(destination, "stale.txt"), "stale");
    }
    const calls = [];
    const runner = (command, args) => {
      calls.push({ command, args });
      if (command === WINDOWS_NPM && args[0] === "root") return { status: 0, stdout: globalRoot + "\n", stderr: "" };
      if (command === WINDOWS_NPM && args[0] === "install") {
        assert.deepEqual(args, ["install", "-g", "secondjudge-mcp@latest"]);
        writeJson(join(packageRoot, "package.json"), { version: "0.19.0" });
        writeFileSync(join(packageRoot, "skills", "secondjudge", "SKILL.md"), "new skill");
        writeFileSync(join(packageRoot, "skills", "secondjudge", "reference", "tools.md"), "new tools");
        return { status: 0, stdout: "added 1 package", stderr: "" };
      }
      if (command === WINDOWS_POWERSHELL) {
        const script = args.at(-1);
        if (script.includes("Get-ScheduledTask")) return { status: 0, stdout: "running\n", stderr: "" };
        if (script.includes("Stop-ScheduledTask")) return { status: 0, stdout: "", stderr: "" };
        if (script.includes("Start-ScheduledTask")) return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 127, stdout: "", stderr: "unexpected command" };
    };
    const output = capture();
    const code = await runUpdateCli(["--json"], {
      packageRoot,
      platform: "win32",
      homeDir,
      fetchLatest: async () => "0.19.0",
      runner,
      writeStdout: output.writeStdout,
      writeStderr: output.writeStderr,
    });
    assert.equal(code, 0);
    const result = JSON.parse(output.out());
    assert.equal(result.ok, true);
    assert.equal(result.currentVersion, "0.18.0");
    assert.equal(result.installedVersion, "0.19.0");
    assert.equal(result.updated, true);
    assert.equal(result.installMode, "global");
    assert.equal(result.serviceStatus, "restarted");
    assert.equal(result.serviceRefreshed, true);
    assert.equal(result.skillsRefreshed.length, 3);
    assert.deepEqual(result.warnings, []);
    assert.equal(output.err(), "");

    for (const parts of [
      [".agents", "skills", "secondjudge"],
      [".codex", "skills", "secondjudge"],
      [".config", "opencode", "skills", "secondjudge"],
    ]) {
      const destination = join(homeDir, ...parts);
      assert.equal(readFileSync(join(destination, "SKILL.md"), "utf8"), "new skill");
      assert.equal(readFileSync(join(destination, "reference", "tools.md"), "utf8"), "new tools");
      assert.equal(existsSync(join(destination, "stale.txt")), false);
    }
    assert.equal(existsSync(join(homeDir, ".claude", "skills", "secondjudge")), false);
    const commands = calls.map((call) => `${call.command} ${call.args[0]}`);
    assert.deepEqual(commands, [
      `${WINDOWS_NPM} root`,
      `${WINDOWS_POWERSHELL} -NoProfile`,
      `${WINDOWS_POWERSHELL} -NoProfile`,
      `${WINDOWS_NPM} install`,
      `${WINDOWS_POWERSHELL} -NoProfile`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("update restores a stopped Windows task after a failed npm install and leaves skills untouched", async () => {
  const root = tempDir();
  try {
    const globalRoot = join(root, "npm-global");
    const packageRoot = join(globalRoot, "secondjudge-mcp");
    const homeDir = join(root, "home");
    writeSkill(packageRoot);
    const destination = join(homeDir, ".agents", "skills", "secondjudge");
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, "SKILL.md"), "old skill");
    const calls = [];
    const runner = (command, args) => {
      calls.push({ command, args });
      if (command === WINDOWS_NPM && args[0] === "root") return { status: 0, stdout: globalRoot + "\n", stderr: "" };
      if (command === WINDOWS_NPM && args[0] === "install") return { status: 1, stdout: "", stderr: "EACCES: permission denied" };
      if (command === WINDOWS_POWERSHELL) {
        const script = args.at(-1);
        if (script.includes("Get-ScheduledTask")) return { status: 0, stdout: "running\n", stderr: "" };
        if (script.includes("Stop-ScheduledTask")) return { status: 0, stdout: "", stderr: "" };
        if (script.includes("Start-ScheduledTask")) return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 127, stdout: "", stderr: "unexpected command" };
    };
    const output = capture();
    const code = await runUpdateCli([], {
      packageRoot,
      platform: "win32",
      homeDir,
      fetchLatest: async () => "0.19.0",
      runner,
      writeStdout: output.writeStdout,
      writeStderr: output.writeStderr,
    });
    assert.equal(code, 1);
    assert.match(output.err(), /npm install -g secondjudge-mcp@latest failed: EACCES: permission denied/);
    assert.match(output.err(), /Restarted Windows scheduled task 'SecondJudge-HttpMCP' under the previous installation/);
    assert.equal(readFileSync(join(destination, "SKILL.md"), "utf8"), "old skill");
    assert.equal(JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).version, "0.18.0");
    const actions = calls.filter((call) => call.command === WINDOWS_POWERSHELL).map((call) => call.args.at(-1));
    assert.match(actions[1], /Stop-ScheduledTask/);
    assert.match(actions[2], /Start-ScheduledTask/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("update skips service restart when the default Windows task is not installed", async () => {
  const root = tempDir();
  try {
    const globalRoot = join(root, "npm-global");
    const packageRoot = join(globalRoot, "secondjudge-mcp");
    writeJson(join(packageRoot, "package.json"), { version: "0.18.0" });
    const runner = (command, args) => {
      if (command === WINDOWS_NPM && args[0] === "root") return { status: 0, stdout: globalRoot + "\n", stderr: "" };
      if (command === WINDOWS_NPM && args[0] === "install") {
        writeJson(join(packageRoot, "package.json"), { version: "0.19.0" });
        return { status: 0, stdout: "added 1 package", stderr: "" };
      }
      if (command === WINDOWS_POWERSHELL) return { status: 0, stdout: "absent\n", stderr: "" };
      return { status: 127, stdout: "", stderr: "unexpected command" };
    };
    const output = capture();
    const code = await runUpdateCli([], {
      packageRoot,
      platform: "win32",
      homeDir: join(root, "home"),
      fetchLatest: async () => "0.19.0",
      runner,
      writeStdout: output.writeStdout,
      writeStderr: output.writeStderr,
    });
    assert.equal(code, 0);
    assert.match(output.out(), /Updated secondjudge-mcp: 0\.18\.0 -> 0\.19\.0\./);
    assert.match(output.out(), /No default Windows HTTP task was found/);
    assert.equal(output.err(), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});