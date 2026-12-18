import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "bench", "task-guard-live.mjs");

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-taskguard-live-test-"));
  const tasks = path.join(dir, "tasks");
  const taskDir = path.join(tasks, "demo-task");
  fs.mkdirSync(path.join(taskDir, "workspace"), { recursive: true });
  fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({ id: "demo-task", prompt: "Do the demo thing", timeoutSec: 60, hidden: "grade.cjs" }), "utf8");
  fs.writeFileSync(path.join(taskDir, "workspace", "note.txt"), "fixture", "utf8");
  fs.writeFileSync(path.join(taskDir, "grade.cjs"), 'console.log(JSON.stringify({ pass: true, missedRequirements: 0, failures: [] })); process.exit(0);\n', "utf8");
  const mock = path.join(dir, "mock-opencode.mjs");
  const mockBody = [
    'import fs from "node:fs";',
    'const guardOff = process.env.SECONDJUDGE_TASK_GUARD === "0";',
    'const audit = process.env.SECONDJUDGE_AUDIT_FILE;',
    'if (!guardOff && audit) fs.appendFileSync(audit, JSON.stringify({ ts: new Date().toISOString(), type: "task_guard_advisory", sessionID: "ses_mock1", source: "local", text: "mock advisory" }) + "\\n");',
    'console.log(JSON.stringify({ type: "tool_use", sessionID: "ses_mock1", part: { type: "tool", tool: "shell" } }));',
    'console.log(JSON.stringify({ type: "step_finish", sessionID: "ses_mock1", part: { type: "step-finish", reason: "stop", cost: 0.002, tokens: { input: 1000, output: 50, reasoning: 10, cache: { read: 200, write: 0 } } } }));',
    'console.log(JSON.stringify({ type: "text", sessionID: "ses_mock1", part: { type: "text", text: "done" } }));',
  ].join("\n");
  fs.writeFileSync(mock, mockBody, "utf8");
  const auditFile = path.join(dir, "audit.jsonl");
  fs.writeFileSync(auditFile, "", "utf8");
  return { dir, tasks, mock, auditFile };
}

function runRunner(args, envExtra = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
    timeout: 60000,
  });
}

test("live runner refuses to run without explicit spend and token caps", () => {
  const noLive = runRunner([]);
  assert.equal(noLive.status, 2);
  assert.match(noLive.stderr, /Refusing to run/);
  const noCaps = runRunner(["--live", "--allow-spend", "--model", "mock/model"]);
  assert.equal(noCaps.status, 2);
  assert.match(noCaps.stderr, /max-total-tokens/);
});

test("live runner executes paired arms with a mock OpenCode, caps, audit and grading", () => {
  const fx = makeFixture();
  try {
    const out = path.join(fx.dir, "report.json");
    const result = runRunner([
      "--live", "--allow-spend", "--max-spend", "1", "--max-total-tokens", "100000",
      "--model", "mock/model", "--reps", "1", "--tasks-dir", fx.tasks, "--out", out,
      "--audit-file", fx.auditFile,
    ], { OPENCODE_BIN: fx.mock, SECONDJUDGE_AUDIT_FILE: fx.auditFile });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    const report = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(report.schema, "secondjudge.task-guard-live-report.v1");
    assert.equal(report.synthetic, false);
    assert.equal(report.model, "mock/model");
    assert.equal(report.totals.runs, 2);
    assert.equal(report.totals.spendUsdReported, 0.004);
    assert.equal(report.arms.A_no_guard.passes, 1);
    assert.equal(report.arms.B_local_guard.passes, 1);
    assert.equal(report.arms.A_no_guard.guardAdvisories, 0);
    assert.equal(report.arms.B_local_guard.guardAdvisories, 1);
    assert.equal(report.arms.A_no_guard.decisionCalls, 0);
    assert.equal(report.comparisons.B_local_guard.vsControl.pairs, 1);
    assert.equal(report.measurement.verdict, "smoke_only_not_conclusive");
    const records = fs.readFileSync(out.replace(/\.json$/i, "") + ".runs.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(records.length, 2);
    for (const r of records) {
      assert.equal(r.synthetic, false);
      assert.equal(r.pass, true);
      assert.equal(r.tokens.solver_input, 1000);
      assert.equal(r.tokens.solver_output, 60);
      assert.equal(r.tokens.solver_cache, 200);
      assert.equal(r.totalTokens, 1260);
      assert.equal(r.spend, 0.002);
    }
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
