import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "bench", "task-guard.mjs");

test("task-guard dry run writes a clearly synthetic paired report with cost per success", () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-task-guard-bench-"));
  const out = path.join(outDir, "report.json");
  try {
    execFileSync(process.execPath, [runner, "--dry-run", "--reps", "2", "--out", out], { cwd: root, stdio: "pipe" });
    const report = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(report.synthetic, true);
    assert.match(report.evidenceWarning, /SYNTHETIC DRY RUN ONLY/);
    assert.equal(report.totals.runs, 5 * 2 * 5);
    for (const arm of Object.values(report.arms)) {
      assert.equal(arm.attempts, 10);
      assert.equal(arm.attempts, arm.passes + arm.failures);
      assert.ok(arm.tokens.solver_input >= 0);
      assert.ok(arm.latencyMsMean > 0);
      assert.ok(arm.peakRssMb >= 0);
      if (arm.passes === 0) {
        assert.equal(arm.costPerSuccess, null);
        assert.match(arm.costPerSuccessStatus, /N\/A/);
      } else {
        assert.equal(arm.costPerSuccess, arm.spend / arm.passes);
      }
    }
    assert.equal(report.comparisons.E_local_plus_jev.vsBaseline.pairs, 10);
    assert.ok(report.comparisons.E_local_plus_jev.vsBaseline.pairedWins >= 0);
    assert.equal(report.thresholds.verdict, "insufficient_evidence_until_live_powered_run");
    assert.equal(report.dryRunValidation.networkCalls, 0);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("task-guard live mode refuses unapproved spend or missing adapter records", () => {
  assert.throws(() => execFileSync(process.execPath, [runner, "--live"], { cwd: root, stdio: "pipe" }));
  assert.throws(() => execFileSync(process.execPath, [runner, "--live", "--allow-spend", "--max-spend", "1"], { cwd: root, stdio: "pipe" }));
});
