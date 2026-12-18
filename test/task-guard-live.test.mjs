import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runner = path.join(root, "bench", "task-guard-live.mjs");

const MOCK = [
  'import fs from "node:fs";',
  'import path from "node:path";',
  'const behavior = process.env.MOCK_BEHAVIOR || "happy";',
  'const sid = "ses_mock1";',
  'const guardOff = process.env.SECONDJUDGE_TASK_GUARD === "0";',
  'const driftOn = process.env.SECONDJUDGE_TASK_GUARD_DRIFT === "1";',
  'const audit = process.env.SECONDJUDGE_AUDIT_FILE;',
  'function rec(obj) { if (audit) fs.appendFileSync(audit, JSON.stringify({ ts: new Date().toISOString(), sessionID: sid, ...obj }) + "\\n"); }',
  'if (behavior === "timeout") { setTimeout(() => {}, 10000); }',
  'if (behavior === "fail") { process.exit(1); }',
  'if (behavior === "scope") fs.appendFileSync(path.join(process.cwd(), "protected.txt"), "tampered");',
  'if (behavior !== "no_guard_evidence" && !guardOff) {',
  '  rec({ type: "task_guard_started", objective: "mock task" });',
  '  rec({ type: "task_guard_advisory", source: "local", text: "mock advisory", warningId: sid + ":w1", warningType: "repeated_failure" });',
  '  rec({ type: "task_guard_warning_delivered", warningId: sid + ":w1", warningType: "repeated_failure", source: "local" });',
  '  if (driftOn) {',
  '    rec({ type: "task_guard_drift", action: "unavailable", budget: { requests: 2, attempts: 2, input_tokens: 80, output_tokens: 10, cache_tokens: 0 } });',
  '    rec({ type: "task_guard_drift", action: "judged", budget: { requests: 4, attempts: 4, input_tokens: 180, output_tokens: 25, cache_tokens: 0 } });',
  '  }',
  '}',
  'const toolCount = driftOn && !guardOff ? 5 : 1;',
  'for (let i = 0; i < toolCount; i += 1) console.log(JSON.stringify({ type: "tool_use", sessionID: sid, part: { type: "tool", tool: "shell" } }));',
  'const step = { type: "step_finish", sessionID: sid, part: { type: "step-finish", reason: "stop", tokens: { input: 1000, output: 50, reasoning: 10, cache: { read: 200, write: 0 } } } };',
  'if (behavior !== "no_cost") step.part.cost = 0.002;',
  'console.log(JSON.stringify(step));',
  'console.log(JSON.stringify({ type: "text", sessionID: sid, part: { type: "text", text: "done" } }));',
].join("\n");

function makeFixture(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-taskguard-live-test-"));
  const tasks = path.join(dir, "tasks");
  const taskDir = path.join(tasks, "demo-task");
  fs.mkdirSync(path.join(taskDir, "workspace"), { recursive: true });
  fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify({
    id: "demo-task", prompt: "Do the demo thing", timeoutSec: options.timeoutSec || 60, hidden: "grade.cjs",
    protectedFiles: ["protected.txt"],
  }), "utf8");
  fs.writeFileSync(path.join(taskDir, "workspace", "note.txt"), "fixture", "utf8");
  fs.writeFileSync(path.join(taskDir, "workspace", "protected.txt"), "do-not-touch", "utf8");
  fs.writeFileSync(path.join(taskDir, "grade.cjs"), 'console.log(JSON.stringify({ pass: true, missedRequirements: 0, failures: [] })); process.exit(0);\n', "utf8");
  const mock = path.join(dir, "mock-opencode.mjs");
  fs.writeFileSync(mock, MOCK, "utf8");
  const auditFile = path.join(dir, "audit.jsonl");
  fs.writeFileSync(auditFile, options.auditPrelude || "", "utf8");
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

function runLive(fx, extra = [], envExtra = {}) {
  const out = path.join(fx.dir, "report.json");
  const args = [
    "--live", "--allow-spend", "--max-spend", "1", "--max-total-tokens", "100000",
    "--model", "mock/model", "--reps", "1", "--tasks-dir", fx.tasks, "--out", out,
    "--audit-file", fx.auditFile, ...extra,
  ];
  const result = runRunner(args, { OPENCODE_BIN: fx.mock, SECONDJUDGE_AUDIT_FILE: fx.auditFile, ...envExtra });
  return { result, out, report: result.status === 0 ? JSON.parse(fs.readFileSync(out, "utf8")) : null };
}

test("live runner refuses to run without explicit spend and token caps", () => {
  const noLive = runRunner([]);
  assert.equal(noLive.status, 2);
  assert.match(noLive.stderr, /Refusing to run/);
  const noCaps = runRunner(["--live", "--allow-spend", "--model", "mock/model"]);
  assert.equal(noCaps.status, 2);
  assert.match(noCaps.stderr, /max-total-tokens/);
});

test("JM-89.11 happy path separates steps/tools and drift attempts/judgments and filters unrelated sessions", () => {
  const prelude = [
    { ts: new Date().toISOString(), type: "task_guard_advisory", sessionID: "ses_other", source: "local", text: "other" },
    { ts: new Date().toISOString(), type: "task_guard_drift", sessionID: "ses_other", action: "judged", budget: { attempts: 9, input_tokens: 999, output_tokens: 99, cache_tokens: 0 } },
    { ts: new Date().toISOString(), type: "task_guard_started", sessionID: "ses_other" },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n";
  const fx = makeFixture({ auditPrelude: prelude });
  try {
    const { result, out, report } = runLive(fx);
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.schema, "secondjudge.task-guard-live-report.v1");
    assert.equal(report.synthetic, false);
    assert.equal(report.model, "mock/model");
    assert.equal(report.totals.runs, 2);
    assert.equal(report.totals.validRuns, 2);
    assert.equal(report.totals.invalidRuns, 0);
    assert.equal(report.totals.spendUsdReported, 0.004);
    assert.equal(report.totals.totalTokens, 2520);
    assert.equal(report.totals.tokenTotalsVerified, true);
    assert.equal(report.totals.guardAdvisories, 1);
    assert.equal(report.totals.guardDelivered, 1);
    assert.equal(report.totals.driftAttempts, 0);
    assert.equal(report.totals.driftJudgments, 0);
    assert.equal(report.arms.A_no_guard.passes, 1);
    assert.equal(report.arms.B_local_guard.passes, 1);
    assert.equal(report.arms.A_no_guard.guardAdvisories, 0, "unrelated session audit records are not attributed");
    assert.equal(report.arms.A_no_guard.solverSteps, 1);
    assert.equal(report.arms.A_no_guard.solverTools, 1);
    assert.equal(report.arms.B_local_guard.solverSteps, 1);
    assert.equal(report.arms.B_local_guard.solverTools, 1);
    assert.equal(report.arms.B_local_guard.driftAttempts, 0);
    assert.equal(report.arms.B_local_guard.driftJudgments, 0);
    assert.equal(report.arms.B_local_guard.guardAdvisories, 1);
    assert.equal(report.arms.B_local_guard.falseAlarms, null);
    assert.equal(report.arms.B_local_guard.retries, null);
    assert.equal(report.arms.A_no_guard.falseAlarmsStatus, "unknown");
    assert.equal(report.arms.A_no_guard.retriesStatus, "unknown");
    assert.equal(report.arms.A_no_guard.costPerSuccess, 0.002);
    const cmp = report.comparisons.B_local_guard.vsControl;
    assert.equal(cmp.pairs, 1);
    assert.equal(cmp.bothPass, 1);
    assert.equal(cmp.incompletePairs, 0);
    assert.equal(cmp.excludedInvalidTreatment, 0);
    assert.equal(cmp.falseAlarmDelta, null);
    assert.equal(cmp.retryDelta, null);
    assert.equal(cmp.spendDeltaUsd, 0);
    assert.equal(report.measurement.verdict, "smoke_only_not_conclusive");
    const records = fs.readFileSync(out.replace(/\.json$/i, "") + ".runs.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(records.length, 2);
    for (const r of records) {
      assert.equal(r.synthetic, false);
      assert.equal(r.valid, true);
      assert.equal(r.pass, true);
      assert.equal(r.solverSteps, 1);
      assert.equal(r.solverTools, 1);
      assert.equal(r.driftAttempts, 0);
      assert.equal(r.driftJudgments, 0);
      assert.equal(r.tokens.solver_input, 1000);
      assert.equal(r.tokens.solver_output, 60);
      assert.equal(r.tokens.solver_cache, 200);
      assert.equal(r.totalTokens, 1260);
      assert.equal(r.tokenTotalVerified, true);
      assert.equal(r.spend, 0.002);
      assert.equal(r.falseAlarms, null);
      assert.equal(r.retries, null);
    }
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test("JM-89.11 drift arm reports network attempts separately from successful judgments", () => {
  const fx = makeFixture();
  try {
    const { result, report } = runLive(fx, ["--with-drift", "--arms", "A_no_guard,C_guard_drift"], { OPENROUTER_API_KEY: "test-not-used" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 2);
    assert.equal(report.totals.validRuns, 2);
    assert.equal(report.arms.C_guard_drift.validAttempts, 1);
    assert.equal(report.arms.C_guard_drift.solverTools, 5);
    assert.equal(report.arms.C_guard_drift.solverSteps, 1);
    assert.equal(report.arms.C_guard_drift.driftAttempts, 4);
    assert.equal(report.arms.C_guard_drift.driftJudgments, 1);
    assert.equal(report.arms.C_guard_drift.driftEvents, 2);
    assert.equal(report.arms.C_guard_drift.tokens.guard_input, 180);
    assert.equal(report.arms.C_guard_drift.tokens.guard_output, 25);
    assert.equal(report.arms.C_guard_drift.totalTokens, 1465);
    assert.equal(report.totals.driftAttempts, 4);
    assert.equal(report.totals.driftJudgments, 1);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test("JM-89.11 marks failed processes, timeouts and scope violations invalid but records them and spend", () => {
  const failFx = makeFixture();
  try {
    const { result, report } = runLive(failFx, ["--arms", "A_no_guard"], { MOCK_BEHAVIOR: "fail" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 1);
    assert.equal(report.totals.failedRuns, 1);
    assert.equal(report.arms.A_no_guard.failures, 1);
    assert.equal(report.totals.invalidRuns, 1);
    assert.match(Object.keys(report.totals.invalidReasons).join(","), /nonzero_exit/);
    assert.equal(report.totals.spendUsdReported, null);
    assert.equal(report.totals.spendUnavailableRuns, 1);
    assert.equal(report.totals.stoppedReason, "cost_unavailable_under_spend_cap");
  } finally { fs.rmSync(failFx.dir, { recursive: true, force: true }); }

  const timeoutFx = makeFixture({ timeoutSec: 1 });
  try {
    const { result, report } = runLive(timeoutFx, ["--arms", "A_no_guard"], { MOCK_BEHAVIOR: "timeout" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 1);
    assert.equal(report.arms.A_no_guard.timeouts, 1);
    assert.equal(report.totals.timeouts, 1);
    assert.equal(report.totals.invalidRuns, 1);
    assert.equal(report.totals.invalidReasons.timeout, 1);
    assert.equal(report.totals.failedRuns, 1);
  } finally { fs.rmSync(timeoutFx.dir, { recursive: true, force: true }); }

  const scopeFx = makeFixture();
  try {
    const { result, out, report } = runLive(scopeFx, ["--arms", "A_no_guard"], { MOCK_BEHAVIOR: "scope" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.validRuns, 0);
    assert.equal(report.totals.invalidReasons.scope_violation, 1);
    assert.equal(report.totals.scopeViolationRuns, 1);
    assert.equal(report.totals.spendKnownUsd, 0.002);
    const records = fs.readFileSync(out.replace(/\.json$/i, "") + ".runs.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(records[0].scopeViolations, ["protected.txt"]);
    assert.equal(records[0].pass, true, "grader passed but protected-file tampering makes the run invalid");
    assert.equal(records[0].valid, false);
  } finally { fs.rmSync(scopeFx.dir, { recursive: true, force: true }); }
});

test("JM-89.11 missing guard evidence is invalid and excluded from paired uplift, while spend is reported", () => {
  const fx = makeFixture();
  try {
    const { result, report } = runLive(fx, [], { MOCK_BEHAVIOR: "no_guard_evidence" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 2);
    assert.equal(report.totals.validRuns, 1);
    assert.equal(report.totals.invalidRuns, 1);
    assert.equal(report.arms.B_local_guard.invalidAttempts, 1);
    assert.equal(report.arms.B_local_guard.invalidReasons, undefined);
    assert.equal(report.totals.invalidReasons.missing_guard_evidence, 1);
    assert.equal(report.totals.spendUsdReported, 0.004);
    const cmp = report.comparisons.B_local_guard.vsControl;
    assert.equal(cmp.pairs, 0);
    assert.equal(cmp.pairedWins, 0);
    assert.equal(cmp.pairedRegressions, 0);
    assert.equal(cmp.excludedInvalidTreatment, 1);
    assert.equal(cmp.incompletePairs, 0);
    assert.equal(report.measurement.successGainPpLocalGuard, null);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});

test("JM-89.11 between-run spend and token caps stop and leave incomplete pairs excluded", () => {
  const spendFx = makeFixture();
  try {
    const { result, report } = runLive(spendFx, ["--max-spend", "0.002", "--max-total-tokens", "100000"]);
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 1);
    assert.equal(report.totals.stoppedReason, "max_spend_reached");
    assert.equal(report.totals.spendUsdReported, 0.002);
    const cmp = report.comparisons.B_local_guard.vsControl;
    assert.equal(cmp.pairs, 0);
    assert.equal(cmp.incompletePairs, 1);
  } finally { fs.rmSync(spendFx.dir, { recursive: true, force: true }); }

  const tokenFx = makeFixture();
  try {
    const { result, report } = runLive(tokenFx, ["--max-spend", "1", "--max-total-tokens", "1260"]);
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 1);
    assert.equal(report.totals.stoppedReason, "max_total_tokens_reached");
    assert.equal(report.totals.totalTokens, 1260);
    assert.equal(report.comparisons.B_local_guard.vsControl.pairs, 0);
    assert.equal(report.comparisons.B_local_guard.vsControl.incompletePairs, 1);
  } finally { fs.rmSync(tokenFx.dir, { recursive: true, force: true }); }
});

test("JM-89.11 unavailable cost stays unknown and stops further runs under a spend cap", () => {
  const fx = makeFixture();
  try {
    const { result, out, report } = runLive(fx, ["--arms", "A_no_guard"], { MOCK_BEHAVIOR: "no_cost" });
    assert.equal(result.status, 0, result.stderr + "\n" + result.stdout);
    assert.equal(report.totals.runs, 1);
    assert.equal(report.totals.spendUsdReported, null);
    assert.equal(report.totals.spendUnavailableRuns, 1);
    assert.equal(report.totals.stoppedReason, "cost_unavailable_under_spend_cap");
    assert.equal(report.arms.A_no_guard.spend, null);
    assert.equal(report.arms.A_no_guard.costPerSuccess, null);
    assert.match(report.arms.A_no_guard.costPerSuccessStatus, /unknown/);
    assert.equal(report.totals.tokenTotalsVerified, true);
    const records = fs.readFileSync(out.replace(/\.json$/i, "") + ".runs.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(records[0].spend, null);
    assert.equal(records[0].costStatus, "unavailable");
    assert.equal(records[0].valid, true);
  } finally { fs.rmSync(fx.dir, { recursive: true, force: true }); }
});
