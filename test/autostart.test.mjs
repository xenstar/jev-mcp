import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const installerPath = fileURLToPath(new URL("../scripts/windows/install-http-autostart.ps1", import.meta.url));
const supervisorPath = fileURLToPath(new URL("../scripts/windows/secondjudge-http-supervisor.ps1", import.meta.url));

test("windows autostart scripts are packaged and wire a delayed logon task", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.files.includes("scripts"), "package.json files must include scripts");

  const installSrc = readFileSync(installerPath, "utf8");
  assert.match(installSrc, /\[int\]\$DelaySeconds = 120/);
  assert.match(installSrc, /New-ScheduledTaskTrigger -AtLogOn/);
  assert.match(installSrc, /\$trigger\.Delay =/);
  assert.match(installSrc, /Register-ScheduledTask/);
  assert.match(installSrc, /Unregister-ScheduledTask/);
  assert.match(installSrc, /secondjudge-http-supervisor\.ps1/);
  assert.doesNotMatch(installSrc, /sk-or-/, "script must not contain hard-coded API keys");

  const supervisorSrc = readFileSync(supervisorPath, "utf8");
  assert.match(supervisorSrc, /Get-NetTCPConnection -LocalPort \$Port -State Listen/);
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
  for (const file of [installerPath, supervisorPath]) {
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
