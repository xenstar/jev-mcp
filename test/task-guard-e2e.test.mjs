// End-to-end offline validation for Task Guard measurement (JM-89.13).
// Replays sanitized sessions through the real plugin hooks and report library,
// then runs the mock paired live adapter. No network, providers, or paid calls.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "bench", "task-guard-live.mjs");
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "sj-task-guard-e2e-"));
process.env.USERPROFILE = tmpHome;
process.env.HOME = tmpHome;
delete process.env.SECONDJUDGE_TASK_GUARD;
delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
delete process.env.OPENROUTER_API_KEY;

const require = createRequire(import.meta.url);
const plugin = require("../examples/opencode-gate/secondjudge-gate.js");
const reportLib = require("../examples/opencode-gate/task-guard-report.js");
const AUDIT_FILE = path.join(tmpHome, ".config", "opencode", "secondjudge-audit.jsonl");

function makeProject(name) {
  const dir = path.join(tmpHome, "projects", name);
  fs.mkdirSync(path.join(dir, "backlog", "tasks"), { recursive: true });
  fs.writeFileSync(path.join(dir, "backlog", "config.yml"), "project_name: demo\nstatuses: [To Do, Done]\n", "utf8");
  return dir;
}
const prompt = (id, text) => [{ id, role: "user", content: [{ type: "text", text }] }];

test("JM-89.13 replay covers recovery, persistent loop, legitimate retry, clean control and redirection with hand-counted summary", async () => {
  const rootDir = makeProject("replay");
  const hooks = await plugin.server({ directory: rootDir });
  const start = async (sid, id, text) => hooks["experimental.chat.system.transform"]({ sessionID: sid, messages: prompt(id, text) }, { system: [] });
  const deliver = async (sid) => {
    const out = { system: [] };
    await hooks["experimental.chat.system.transform"]({ sessionID: sid }, out);
    return out.system;
  };
  const runTool = (sid, tool, output) => hooks["tool.execute.after"]({ tool, sessionID: sid }, output);
  const failTest = (sid) => runTool(sid, "bash", { args: { command: "npm test" }, ok: false, output: "Error: fail" });

  // 1. Recovery: changed approach (edit) then successful relevant retry (same test).
  await start("rec", "rec-u1", "Fix the failing test");
  for (let i = 0; i < 3; i += 1) await failTest("rec");
  let system = await deliver("rec");
  assert.equal(system.filter((x) => /Task Guard/.test(x)).length, 1);
  await runTool("rec", "edit", { args: { filePath: "app.js" } });
  await runTool("rec", "bash", { args: { command: "npm test" } });
  await runTool("rec", "secondjudge_gate", { args: {}, output: JSON.stringify({ tool: "secondjudge_gate", action: "auto" }) });

  // 2. Persistent loop: repeated warned anomaly without changed approach.
  await start("loop", "loop-u1", "Fix the loop");
  for (let i = 0; i < 3; i += 1) await failTest("loop");
  await deliver("loop");
  await failTest("loop");
  await failTest("loop");

  // 3. Legitimate retry: failures alternate with relevant edits, then pass; no warning.
  await start("retry", "retry-u1", "Fix with legitimate retries");
  await failTest("retry");
  await runTool("retry", "edit", { args: { filePath: "one.js" } });
  await failTest("retry");
  await runTool("retry", "edit", { args: { filePath: "two.js" } });
  await runTool("retry", "bash", { args: { command: "npm test" } });
  system = await deliver("retry");
  assert.equal(system.filter((x) => /Task Guard/.test(x)).length, 0);

  // 4. Clean control: distinct successful actions, no warnings.
  await start("clean", "clean-u1", "Fix cleanly");
  for (const cmd of ["node --version", "npm --version", "node test.js"]) {
    await runTool("clean", "bash", { args: { command: cmd } });
  }
  system = await deliver("clean");
  assert.equal(system.filter((x) => /Task Guard/.test(x)).length, 0);

  // 5. Redirection: a substantive new user prompt closes the delivered warning as unknown/inconclusive.
  await start("redir", "redir-u1", "Fix shutdown");
  for (let i = 0; i < 3; i += 1) await failTest("redir");
  await deliver("redir");
  await hooks["experimental.chat.system.transform"]({
    sessionID: "redir",
    messages: [
      { id: "redir-u1", role: "user", content: [{ type: "text", text: "Fix shutdown" }] },
      { id: "redir-a1", role: "assistant", content: [{ type: "text", text: "Working" }] },
      { id: "redir-u2", role: "user", content: [{ type: "text", text: "Now fix the updater instead" }] },
    ],
  }, { system: [] });

  const audit = reportLib.readJsonLines(AUDIT_FILE);
  const report = reportLib.buildTaskGuardReport({ records: audit.records, malformedLines: audit.malformedLines, reviews: [] });
  const w = report.warnings;
  assert.equal(w.detected, 3, "rec, loop, redir each detect once; retry and clean do not warn");
  assert.equal(w.delivered, 3);
  assert.equal(w.recovered, 1);
  assert.equal(w.ignored, 1);
  assert.equal(w.unknown, 1);
  assert.equal(w.repeated, 0);
  assert.equal(w.outcomeStatusCounts.recovered, 1);
  assert.equal(w.outcomeStatusCounts.continued_loop, 1);
  assert.equal(w.outcomeStatusCounts.inconclusive, 1);
  assert.equal(w.rates.recoveredPerDelivered, 1 / 3);
  assert.equal(w.rates.ignoredPerDelivered, 1 / 3);
  assert.equal(w.rates.unknownPerDetected, 1 / 3);
  const fp = report.falsePositiveReview;
  assert.equal(fp.status, "unknown_no_reviews");
  assert.equal(fp.reviewed, 0);
  assert.equal(fp.unlabeled, 3);
  assert.equal(fp.falsePositiveRate, null, "no reviews must not imply zero false positives");
  assert.equal(report.completionVerdicts.judgeResults, 1);
  assert.equal(report.completionVerdicts.accepted, 1);
  assert.equal(report.completionVerdicts.verificationAfterWarning.events, 1);
  assert.equal(report.completionVerdicts.verificationAfterWarning.accepted, 1);
  assert.equal(report.guardOverhead.driftEvents, 0);
  assert.equal(report.guardOverhead.driftTokens.total, 0);
  assert.ok(report.guardOverhead.auditEvents >= 15);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("Fix the failing test"), false);
  assert.equal(serialized.includes("npm test"), false);
  assert.equal(serialized.includes("Now fix the updater"), false);
});

function writeMockFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-taskguard-e2e-live-"));
  const tasksDir = path.join(dir, "tasks");
  const taskIds = ["win-task", "regress-task", "invalid-task"];
  for (const id of taskIds) {
    const taskDir = path.join(tasksDir, id);
    fs.mkdirSync(path.join(taskDir, "workspace"), { recursive: true });
    fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({ id, prompt: "Solve " + id, timeoutSec: 60, hidden: "grade.cjs" }), "utf8");
    fs.writeFileSync(path.join(taskDir, "grade.cjs"), [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'const workdir = process.argv[2];',
      'const ok = fs.existsSync(path.join(workdir, "result.txt")) && fs.readFileSync(path.join(workdir, "result.txt"), "utf8").trim() === "pass";',
      'console.log(JSON.stringify({ pass: ok, missedRequirements: ok ? 0 : 1, failures: ok ? [] : ["mock-result-fail"] }));',
      'process.exit(ok ? 0 : 1);',
    ].join("\n"), "utf8");
  }
  const mock = path.join(dir, "mock-opencode.mjs");
  const mockBody = [
    'import fs from "node:fs";',
    'const argv = process.argv.slice(2);',
    'const ti = argv.indexOf("--title");',
    'const title = ti >= 0 ? String(argv[ti + 1] || "") : "";',
    'const m = title.match(/Task Guard live (\\S+) (\\S+) r(\\d+)/);',
    'const task = m ? m[1] : "win-task";',
    'const arm = m ? m[2] : "A_no_guard";',
    'const guardOff = process.env.SECONDJUDGE_TASK_GUARD === "0";',
    'let result = "pass";',
    'if (task === "win-task") result = guardOff ? "fail" : "pass";',
    'else if (task === "regress-task") result = guardOff ? "pass" : "fail";',
    'fs.writeFileSync("result.txt", result);',
    'const sid = "ses_" + task.replace(/[^a-z0-9]/gi, "") + "_" + arm.replace(/[^a-z0-9]/gi, "") + "_r" + (m ? m[3] : "0");',
    'const audit = process.env.SECONDJUDGE_AUDIT_FILE;',
    'const rec = (o) => { if (audit) fs.appendFileSync(audit, JSON.stringify({ ts: new Date().toISOString(), sessionID: sid, ...o }) + "\\n"); };',
    'if (!guardOff && task !== "invalid-task") {',
    '  rec({ type: "task_guard_started", objective: "mock task" });',
    '  rec({ type: "task_guard_advisory", source: "local", warningId: sid + ":w1", warningType: "repeated_failure", text: "mock advisory" });',
    '  rec({ type: "task_guard_warning_delivered", warningId: sid + ":w1", warningType: "repeated_failure", source: "local" });',
    '}',
    'console.log(JSON.stringify({ type: "tool_use", sessionID: sid, part: { type: "tool", tool: "shell" } }));',
    'console.log(JSON.stringify({ type: "step_finish", sessionID: sid, part: { type: "step-finish", reason: "stop", cost: 0.002, tokens: { input: 1000, output: 50, reasoning: 10, cache: { read: 200, write: 0 } } } }));',
    'console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: "done" } }));',
  ].join("\n");
  fs.writeFileSync(mock, mockBody, "utf8");
  const auditFile = path.join(dir, "audit.jsonl");
  fs.writeFileSync(auditFile, "", "utf8");
  return { dir, tasksDir, mock, auditFile };
}

test("JM-89.13 mock paired adapter verifies matched win, regression and invalid unknown pair", () => {
  const fx = writeMockFixture();
  try {
    const out = path.join(fx.dir, "report.json");
    const result = spawnSync(process.execPath, [
      runner, "--live", "--allow-spend", "--max-spend", "1", "--max-total-tokens", "100000",
      "--model", "mock/model", "--reps", "1", "--tasks-dir", fx.tasksDir, "--out", out,
      "--audit-file", fx.auditFile,
    ], {
      cwd: root,
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, OPENCODE_BIN: fx.mock, SECONDJUDGE_AUDIT_FILE: fx.auditFile },
    });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    const report = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(report.totals.runs, 6);
    assert.equal(report.totals.validRuns, 5);
    assert.equal(report.totals.invalidRuns, 1);
    assert.equal(report.totals.invalidReasons.missing_guard_evidence, 1);
    assert.equal(report.totals.spendUsdReported, 0.012);
    assert.equal(report.arms.A_no_guard.validAttempts, 3);
    assert.equal(report.arms.A_no_guard.validPasses, 2);
    assert.equal(report.arms.B_local_guard.validAttempts, 2);
    assert.equal(report.arms.B_local_guard.validPasses, 1);
    const cmp = report.comparisons.B_local_guard.vsControl;
    assert.equal(cmp.pairs, 2, "only valid matched pairs enter uplift");
    assert.equal(cmp.pairedWins, 1, "win-task: control fails, local guard passes");
    assert.equal(cmp.pairedRegressions, 1, "regress-task: control passes, local guard fails");
    assert.equal(cmp.excludedInvalidTreatment, 1, "invalid-task: missing guard evidence is unknown/excluded");
    assert.equal(cmp.incompletePairs, 0);
    assert.equal(cmp.excludedPairKeys.length, 1);
    assert.equal(cmp.excludedPairKeys[0].key, "invalid-task#0");
    assert.match(cmp.excludedPairKeys[0].invalidReasons.join(","), /missing_guard_evidence/);
    assert.equal(report.measurement.verdict, "smoke_only_not_conclusive");
    const records = fs.readFileSync(out.replace(/\.json$/i, "") + ".runs.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(records.length, 6);
    assert.equal(records.filter((r) => r.valid).length, 5);
    const invalid = records.find((r) => !r.valid);
    assert.equal(invalid.scenario, "invalid-task");
    assert.deepEqual(invalid.invalidReasons, ["missing_guard_evidence"]);
    assert.equal(invalid.pass, true);
    for (const r of records) {
      assert.equal(r.solverSteps, 1);
      assert.equal(r.solverTools, 1);
      assert.equal(r.driftAttempts, 0);
      assert.equal(r.driftJudgments, 0);
      assert.equal(r.totalTokens, 1260);
      assert.equal(r.tokenTotalVerified, true);
    }
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test.after(() => {
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
});
