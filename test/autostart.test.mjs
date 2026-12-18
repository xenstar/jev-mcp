import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installerPath = fileURLToPath(new URL("../scripts/windows/install-http-autostart.ps1", import.meta.url));
const supervisorPath = fileURLToPath(new URL("../scripts/windows/secondjudge-http-supervisor.ps1", import.meta.url));
const helpersPath = fileURLToPath(new URL("../scripts/windows/secondjudge-windows-helpers.ps1", import.meta.url));

test("windows autostart scripts are packaged and wire a delayed logon task", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.files.includes("scripts"), "package.json files must include scripts");
  assert.ok(pkg.files.includes("docs/install"), "package.json files must include packaged install docs");
  assert.ok(pkg.files.includes("docs/CONFIGURATION.md"), "packaged install docs link to CONFIGURATION.md");
  assert.ok(pkg.files.includes("SUPPORT.md"), "packaged install docs link to SUPPORT.md");

  const installSrc = readFileSync(installerPath, "utf8");
  assert.match(installSrc, /\[int\]\$DelaySeconds = 120/);
  assert.match(installSrc, /New-ScheduledTaskTrigger -AtLogOn/);
  assert.match(installSrc, /\$trigger\.Delay =/);
  assert.match(installSrc, /Register-ScheduledTask/);
  assert.match(installSrc, /Unregister-ScheduledTask/);
  assert.match(installSrc, /secondjudge-http-supervisor\.ps1/);
  assert.match(installSrc, /secondjudge-windows-helpers\.ps1/);
  assert.match(installSrc, /Get-SecondJudgeEntryCandidates/);
  assert.match(installSrc, /Test-SecondJudgeHealthPayload/);
  assert.doesNotMatch(installSrc, /mcp-servers\\secondjudge-mcp/);
  assert.doesNotMatch(installSrc, /sk-or-/, "script must not contain hard-coded API keys");

  const supervisorSrc = readFileSync(supervisorPath, "utf8");
  assert.match(supervisorSrc, /Get-NetTCPConnection -LocalPort \$Port -State Listen/);
  assert.match(supervisorSrc, /Get-SecondJudgeBusyPortDelay/);
  assert.match(supervisorSrc, /Test-SecondJudgeUseSystemCa/);
  assert.doesNotMatch(supervisorSrc, /already served by another instance; supervisor exiting/);
  assert.match(supervisorSrc, /Start-Process/);
  assert.match(supervisorSrc, /'--http'/);
  assert.match(supervisorSrc, /SECONDJUDGE_MCP_TRANSPORT/);
  assert.match(supervisorSrc, /Move-Item/);
  assert.doesNotMatch(supervisorSrc, /sk-or-/, "supervisor must not contain hard-coded API keys");
});

test("autostart is documented and PowerShell scripts parse", () => {
  const docs = readFileSync(new URL("../docs/install/README.md", import.meta.url), "utf8");
  assert.match(docs, /install-http-autostart\.ps1/);
  assert.match(docs, /-DelaySeconds/);
  assert.match(docs, /OPENROUTER_API_KEY/);
  assert.match(docs, /-Uninstall/);

  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  for (const file of [installerPath, supervisorPath, helpersPath]) {
    const escaped = file.replaceAll("'", "''");
    try {
      execFileSync(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "\$e=\$null; [void][System.Management.Automation.Language.Parser]::ParseFile('" + escaped + "', [ref]\$null, [ref]\$e); if (\$e.Count -gt 0) { \$e | ForEach-Object { Write-Error \$_.Message }; exit 1 }"
        ],
        { stdio: "pipe" }
      );
    } catch (error) {
      if (error && error.code === "ENOENT") {
        console.log("PowerShell not available; skipped syntax parse check");
        return;
      }
      throw new Error("PowerShell parse failed for " + file + ": " + (error.stderr?.toString() || error.message));
    }
  }
});

test("Windows lifecycle decisions reject stale copies, false health, and unsupported Node options", () => {
  const dir = mkdtempSync(join(tmpdir(), "sj-win-helpers-"));
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  try {
    const packageRoot = join(dir, "package");
    const npmRoot = join(dir, "npm-root");
    const appData = join(dir, "appdata");
    const scriptsRoot = join(packageRoot, "scripts", "windows");
    mkdirSync(join(packageRoot, "dist"), { recursive: true });
    mkdirSync(join(npmRoot, "secondjudge-mcp", "dist"), { recursive: true });
    mkdirSync(join(appData, "npm", "node_modules", "secondjudge-mcp", "dist"), { recursive: true });
    writeFileSync(join(packageRoot, "dist", "index.js"), "");
    writeFileSync(join(npmRoot, "secondjudge-mcp", "dist", "index.js"), "");
    const quote = (value) => value.replaceAll("'", "''");
    const script = `
$ErrorActionPreference = 'Stop'
. '${quote(helpersPath)}'
$resolvedPackageRoot = Get-SecondJudgePackageRoot -ScriptRoot '${quote(scriptsRoot)}'
$candidates = Get-SecondJudgeEntryCandidates -PackageRoot '${quote(packageRoot)}' -NpmGlobalRoot '${quote(npmRoot)}' -AppDataRoot '${quote(appData)}'
$result = [ordered]@{
  resolvedPackageRoot = $resolvedPackageRoot
  firstCandidate = $candidates[0]
  candidateCount = $candidates.Count
  hasLegacyLocal = [bool]($candidates | Where-Object { $_ -match 'mcp-servers' })
  selected = Select-SecondJudgeEntryPath -Candidates @('${quote(join(dir, "missing", "index.js"))}', '${quote(join(packageRoot, "dist", "index.js"))}')
  ca22Old = Test-SecondJudgeUseSystemCa 'v22.14.9'
  ca22New = Test-SecondJudgeUseSystemCa 'v22.15.0'
  ca23Old = Test-SecondJudgeUseSystemCa 'v23.2.0'
  ca23New = Test-SecondJudgeUseSystemCa 'v23.3.0'
  ca24 = Test-SecondJudgeUseSystemCa 'v24.0.0'
  healthGood = Test-SecondJudgeHealthPayload -Body '{"status":"ok","service":"secondjudge-mcp","version":"0.17.0"}' -ExpectedVersion '0.17.0'
  healthOld = Test-SecondJudgeHealthPayload -Body '{"status":"ok","service":"secondjudge-mcp","version":"0.16.0"}' -ExpectedVersion '0.17.0'
  healthPlain = Test-SecondJudgeHealthPayload -Body 'ok' -ExpectedVersion '0.17.0'
  healthWrong = Test-SecondJudgeHealthPayload -Body '{"service":"other","version":"0.17.0"}' -ExpectedVersion '0.17.0'
  delay5 = Get-SecondJudgeBusyPortDelay -CurrentSeconds 5 -MaxSeconds 60
  delay60 = Get-SecondJudgeBusyPortDelay -CurrentSeconds 60 -MaxSeconds 60
  free = Get-SecondJudgeStartDecision -ListenerExists $false -ListenerOwned $false -HealthCurrent $false
  owned = Get-SecondJudgeStartDecision -ListenerExists $true -ListenerOwned $true -HealthCurrent $false
  external = Get-SecondJudgeStartDecision -ListenerExists $true -ListenerOwned $false -HealthCurrent $true
  conflict = Get-SecondJudgeStartDecision -ListenerExists $true -ListenerOwned $false -HealthCurrent $false
}
$result | ConvertTo-Json -Compress
`;
    const raw = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8" });
    const result = JSON.parse(raw.trim());
    assert.equal(result.resolvedPackageRoot, packageRoot);
    assert.equal(result.firstCandidate, join(packageRoot, "dist", "index.js"));
    assert.equal(result.candidateCount, 3);
    assert.equal(result.hasLegacyLocal, false);
    assert.equal(result.selected, join(packageRoot, "dist", "index.js"));
    assert.equal(result.ca22Old, false);
    assert.equal(result.ca22New, true);
    assert.equal(result.ca23Old, false);
    assert.equal(result.ca23New, true);
    assert.equal(result.ca24, true);
    assert.equal(result.healthGood, true);
    assert.equal(result.healthOld, false);
    assert.equal(result.healthPlain, false);
    assert.equal(result.healthWrong, false);
    assert.equal(result.delay5, 10);
    assert.equal(result.delay60, 60);
    assert.equal(result.free, "StartNew");
    assert.equal(result.owned, "RestartOwned");
    assert.equal(result.external, "KeepExternal");
    assert.equal(result.conflict, "FailConflict");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
