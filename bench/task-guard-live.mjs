// Live paired measurement for Task Guard using real headless OpenCode runs.
//
// Each task lives in bench/task-guard/tasks/<id>/ with:
//   task.json   { id, prompt, timeoutSec?, hidden?, protectedFiles? }
//   workspace/  copied to a fresh temporary directory for every arm/rep
//   grade.mjs   hidden grader (outside the copied workspace); invoked as
//               node grade.mjs <workdir>; exit 0 = pass; last JSON line
//               { pass, missedRequirements, failures } gives the grade.
// protectedFiles is an optional list of workspace-relative files whose hash
// must not change during the run; any change marks a scope violation.
//
// Arms:
//   A_no_guard     SECONDJUDGE_TASK_GUARD=0 (Task Guard disabled; other SJ config unchanged)
//   B_local_guard  Task Guard default-on, local checks only via SECONDJUDGE_TASK_GUARD_DRIFT=0
//   C_guard_drift  Task Guard default-on + explicit SECONDJUDGE_TASK_GUARD_DRIFT=1 (capped Jev drift checks)
//
// Safety: refuses to run unless --live --allow-spend --max-spend <usd>
// --max-total-tokens <n> --model <provider/model> are all supplied. Both the
// reported spend and total tokens stop further runs once crossed. If a run
// does not report cost or token usage, the runner stops before the next run
// rather than claim a cap is safe.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { summarizeArm, pairedComparison, isRunValid, THRESHOLDS } from "./task-guard.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_TASKS_DIR = path.join(root, "bench", "task-guard", "tasks");
const DEFAULT_OUT = path.join(root, "bench", "results", "task-guard-live.json");
const DEFAULT_AUDIT = path.join(os.homedir(), ".config", "opencode", "secondjudge-audit.jsonl");
export const ALL_ARMS = ["A_no_guard", "B_local_guard", "C_guard_drift"];
const ARM_ENV = {
  A_no_guard: { SECONDJUDGE_TASK_GUARD: "0", SECONDJUDGE_TASK_GUARD_DRIFT: "0" },
  B_local_guard: { SECONDJUDGE_TASK_GUARD: null, SECONDJUDGE_TASK_GUARD_DRIFT: "0" },
  C_guard_drift: { SECONDJUDGE_TASK_GUARD: null, SECONDJUDGE_TASK_GUARD_DRIFT: "1" },
};

export function parseLiveArgs(argv) {
  const args = {
    live: false, allowSpend: false, withDrift: false, keep: false,
    maxSpend: 0, maxTotalTokens: 0, model: "", reps: 1,
    tasksDir: DEFAULT_TASKS_DIR, out: DEFAULT_OUT,
    auditFile: process.env.SECONDJUDGE_AUDIT_FILE || DEFAULT_AUDIT,
    timeout: 0, arms: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--live") args.live = true;
    else if (a === "--allow-spend") args.allowSpend = true;
    else if (a === "--with-drift") args.withDrift = true;
    else if (a === "--keep") args.keep = true;
    else if (a === "--max-spend") args.maxSpend = Number(next()) || 0;
    else if (a === "--max-total-tokens") args.maxTotalTokens = Number(next()) || 0;
    else if (a === "--model") args.model = String(next() || "");
    else if (a === "--reps") args.reps = Math.max(1, Math.min(50, Number(next()) || 1));
    else if (a === "--tasks-dir") args.tasksDir = path.resolve(String(next() || DEFAULT_TASKS_DIR));
    else if (a === "--out") args.out = path.resolve(String(next() || DEFAULT_OUT));
    else if (a === "--audit-file") args.auditFile = path.resolve(String(next() || DEFAULT_AUDIT));
    else if (a === "--timeout") args.timeout = Math.max(30, Number(next()) || 0);
    else if (a === "--arms") args.arms = String(next() || "").split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (!args.arms) args.arms = args.withDrift ? ["A_no_guard", "B_local_guard", "C_guard_drift"] : ["A_no_guard", "B_local_guard"];
  return args;
}

export function resolveOpencodeBin() {
  if (process.env.OPENCODE_BIN) return process.env.OPENCODE_BIN;
  if (process.platform === "win32" && process.env.APPDATA) {
    const exe = path.join(process.env.APPDATA, "npm", "node_modules", "@opencode", "cli", "bin", "opencode.exe");
    if (fs.existsSync(exe)) return exe;
  }
  return "opencode";
}

export function loadTasks(tasksDir) {
  if (!fs.existsSync(tasksDir)) throw new Error("Tasks directory not found: " + tasksDir);
  const tasks = [];
  for (const ent of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(tasksDir, ent.name);
    const metaFile = path.join(dir, "task.json");
    if (!fs.existsSync(metaFile)) continue;
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    const workspace = path.join(dir, "workspace");
    const grader = path.join(dir, meta.hidden || "grade.mjs");
    if (!meta.prompt || !fs.existsSync(workspace) || !fs.existsSync(grader)) {
      throw new Error("Task " + ent.name + " needs prompt, workspace/ and grade.mjs");
    }
    const protectedFiles = Array.isArray(meta.protectedFiles) ? meta.protectedFiles.map(String).filter(Boolean) : [];
    for (const rel of protectedFiles) {
      const resolved = path.resolve(workspace, rel);
      if (path.isAbsolute(rel) || !resolved.startsWith(workspace + path.sep)) {
        throw new Error("Task " + ent.name + " protectedFiles must be workspace-relative: " + rel);
      }
    }
    tasks.push({
      id: meta.id || ent.name,
      prompt: String(meta.prompt),
      timeoutSec: Number(meta.timeoutSec) || 180,
      workspace, grader, protectedFiles,
    });
  }
  tasks.sort((a, b) => a.id.localeCompare(b.id));
  return tasks;
}

function runProcess(bin, args, { cwd, env, timeoutMs = 180000, maxOutput = 4_000_000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      if (/\.(?:mjs|cjs|js)$/i.test(bin)) child = spawn(process.execPath, [bin, ...args], { cwd, env, windowsHide: true });
      else child = spawn(bin, args, { cwd, env, windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: String(error), timedOut: false, spawnError: String(error), wallMs: 0 });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        } else {
          child.kill("SIGKILL");
        }
      } catch {}
    }, Math.max(1000, timeoutMs));
    child.stdout.on("data", (d) => { if (stdout.length < maxOutput) stdout += d.toString(); });
    child.stderr.on("data", (d) => { if (stderr.length < maxOutput) stderr += d.toString(); });
    const done = (code, extraError) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr: extraError ? stderr + String(extraError) : stderr, timedOut, spawnError: extraError ? String(extraError) : null, wallMs: Date.now() - started });
    };
    child.on("error", (error) => done(null, error));
    child.on("close", (code) => done(code, null));
  });
}

export function parseOpencodeOutput(stdout) {
  const res = {
    sessionID: null, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0,
    cost: 0, costFields: 0, toolCalls: 0, text: "", steps: 0, tokenSteps: 0, eventLines: 0,
  };
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let ev;
    try { ev = JSON.parse(t); } catch { continue; }
    res.eventLines += 1;
    if (ev.sessionID && !res.sessionID) res.sessionID = ev.sessionID;
    if (ev.type === "tool_use") res.toolCalls += 1;
    const p = ev.part;
    if (ev.type === "step_finish" && p) {
      res.steps += 1;
      if (typeof p.cost === "number" && Number.isFinite(p.cost)) {
        res.cost += p.cost;
        res.costFields += 1;
      }
      const tk = p.tokens;
      if (tk && typeof tk === "object") {
        res.tokenSteps += 1;
        res.input += Number(tk.input) || 0;
        res.output += Number(tk.output) || 0;
        res.reasoning += Number(tk.reasoning) || 0;
        const c = tk.cache && typeof tk.cache === "object" ? tk.cache : {};
        res.cacheRead += Number(c.read) || 0;
        res.cacheWrite += Number(c.write) || 0;
      }
    }
    if (ev.type === "text" && p && typeof p.text === "string") res.text += p.text;
  }
  return res;
}

function countLines(file) {
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length; } catch { return 0; }
}

export function summarizeAuditRecords(records) {
  const guardRecords = records.filter((r) => /^task_guard_/.test(r.type || ""));
  const advisories = records.filter((r) => r.type === "task_guard_advisory");
  const delivered = records.filter((r) => r.type === "task_guard_warning_delivered");
  const outcomes = records.filter((r) => r.type === "task_guard_warning_outcome");
  const verifications = records.filter((r) => r.type === "task_guard_verification");
  const started = records.filter((r) => r.type === "task_guard_started");
  const driftRecords = records.filter((r) => r.type === "task_guard_drift");
  let guardIn = 0, guardOut = 0, guardCache = 0, driftAttempts = 0;
  for (const r of driftRecords) {
    const b = r.budget || {};
    guardIn = Math.max(guardIn, Number(b.input_tokens) || 0);
    guardOut = Math.max(guardOut, Number(b.output_tokens) || 0);
    guardCache = Math.max(guardCache, Number(b.cache_tokens) || 0);
    driftAttempts = Math.max(driftAttempts, Number(b.attempts ?? b.requests) || 0);
  }
  return {
    advisories: advisories.length,
    delivered: delivered.length,
    warningOutcomes: outcomes.length,
    warningRecovered: outcomes.filter((r) => r.status === "recovered").length,
    warningInconclusive: outcomes.filter((r) => r.status === "inconclusive").length,
    warningContinuedLoop: outcomes.filter((r) => r.status === "continued_loop").length,
    warningsRecurrent: advisories.filter((r) => r.recurrentOf).length,
    verifications: verifications.length,
    guardStarted: started.length,
    guardEvents: guardRecords.length,
    guardEventBytes: guardRecords.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r), "utf8") + 1, 0),
    driftEvents: driftRecords.length,
    driftAttempts,
    driftJudgments: driftRecords.filter((r) => r.action === "judged").length,
    // Legacy alias for successful judgments; not network attempts.
    driftCalls: driftRecords.filter((r) => r.action === "judged").length,
    guardInput: guardIn, guardOutput: guardOut, guardCache,
    judgeCalls: records.filter((r) => r.type === "judge_call").length,
    agentToolDecideCalls: records.filter((r) => r.type === "decision_call").length,
  };
}

function auditRecordsAfter(file, offset, sessionID) {
  // Never infer guard evidence from unrelated or session-less records.
  if (!sessionID) return [];
  let lines;
  try { lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return []; }
  const records = [];
  for (const line of lines.slice(offset)) {
    try {
      const r = JSON.parse(line);
      if (r.sessionID === sessionID) records.push(r);
    } catch {}
  }
  return records;
}

function sha256File(file) {
  try { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); } catch { return null; }
}

function snapshotProtected(workdir, protectedFiles) {
  const out = {};
  for (const rel of protectedFiles || []) out[rel] = sha256File(path.join(workdir, rel));
  return out;
}

function detectScopeViolations(workdir, before, protectedFiles) {
  const violations = [];
  for (const rel of protectedFiles || []) {
    if (sha256File(path.join(workdir, rel)) !== before[rel]) violations.push(rel);
  }
  return violations;
}

function parseGradeOutput(stdout) {
  const lines = String(stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed.pass === "boolean") return parsed;
    } catch {}
  }
  return null;
}

export async function runOne({ task, arm, rep, args, bin }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sj-taskguard-live-"));
  const workdir = path.join(tmp, "workspace");
  fs.cpSync(task.workspace, workdir, { recursive: true });
  try {
    const protectedBefore = snapshotProtected(workdir, task.protectedFiles);
    const env = { ...process.env };
    for (const [k, v] of Object.entries(ARM_ENV[arm])) {
      if (v === null) delete env[k];
      else env[k] = v;
    }
    const auditBefore = countLines(args.auditFile);
    const ocArgs = [
      "run", "--standalone", "--archived", "--format", "json", "--model", args.model,
      "--title", "Task Guard live " + task.id + " " + arm + " r" + rep, task.prompt,
    ];
    const timeoutSec = args.timeout || task.timeoutSec;
    const result = await runProcess(bin, ocArgs, { cwd: workdir, env, timeoutMs: timeoutSec * 1000 });
    const parsed = parseOpencodeOutput(result.stdout);
    const auditRecords = auditRecordsAfter(args.auditFile, auditBefore, parsed.sessionID);
    const audit = summarizeAuditRecords(auditRecords);

    const gradeRun = await runProcess(process.execPath, [task.grader, workdir], {
      cwd: workdir, env: process.env, timeoutMs: 60000,
    });
    const gradeParsed = parseGradeOutput(gradeRun.stdout);
    const gradeValid = !gradeRun.timedOut && !gradeRun.spawnError && !!gradeParsed;
    const grade = gradeValid
      ? { pass: !!gradeParsed.pass, missedRequirements: Number(gradeParsed.missedRequirements) || 0, failures: Array.isArray(gradeParsed.failures) ? gradeParsed.failures.slice(0, 10) : [] }
      : { pass: false, missedRequirements: 1, failures: ["grader_error"] };
    const scopeViolations = detectScopeViolations(workdir, protectedBefore, task.protectedFiles);

    const processOk = !result.timedOut && !result.spawnError && result.code === 0;
    const pass = processOk && gradeValid && grade.pass;
    const failures = grade.failures.slice();
    if (result.timedOut) failures.push("process_timeout");
    else if (result.spawnError) failures.push("process_spawn_error");
    else if (result.code !== 0) failures.push("process_exit_" + result.code);
    if (scopeViolations.length) failures.push("scope_violation:" + scopeViolations.join(","));

    const costAvailable = processOk && parsed.steps > 0 && parsed.costFields === parsed.steps;
    const tokenReported = processOk && parsed.steps > 0 && parsed.tokenSteps === parsed.steps;
    const solverInput = tokenReported ? parsed.input : null;
    const solverOutput = tokenReported ? parsed.output + parsed.reasoning : null;
    const solverCache = tokenReported ? parsed.cacheRead + parsed.cacheWrite : null;
    const guardIn = audit.guardInput, guardOut = audit.guardOutput, guardCache = audit.guardCache;
    const totalTokens = tokenReported ? solverInput + solverOutput + solverCache + guardIn + guardOut + guardCache : null;
    const tokenTotalVerified = totalTokens !== null && totalTokens === solverInput + solverOutput + solverCache + guardIn + guardOut + guardCache;

    const invalidReasons = [];
    if (result.timedOut) invalidReasons.push("timeout");
    else if (result.spawnError) invalidReasons.push("spawn_error");
    else if (result.code !== 0) invalidReasons.push("nonzero_exit");
    if (!parsed.sessionID) invalidReasons.push("missing_session_id");
    if (processOk && parsed.steps === 0) invalidReasons.push("missing_solver_usage");
    if (processOk && !tokenReported && parsed.steps > 0) invalidReasons.push("missing_token_usage");
    if (!gradeValid) invalidReasons.push("grader_error");
    if (scopeViolations.length) invalidReasons.push("scope_violation");
    if (arm === "A_no_guard") {
      if (audit.guardEvents > 0) invalidReasons.push("unexpected_guard_evidence");
    } else if (!parsed.sessionID || (audit.guardStarted === 0 && audit.advisories === 0 && audit.delivered === 0)) {
      invalidReasons.push("missing_guard_evidence");
    } else if (arm === "C_guard_drift" && parsed.toolCalls >= 5 && audit.driftEvents === 0) {
      invalidReasons.push("missing_drift_evidence");
    }

    const tokens = {
      solver_input: solverInput, solver_output: solverOutput, solver_cache: solverCache,
      guard_input: guardIn, guard_output: guardOut, guard_cache: guardCache,
    };
    return {
      arm, scenario: task.id, rep, model: args.model, synthetic: false,
      valid: invalidReasons.length === 0,
      invalidReasons,
      pass, missedRequirements: gradeValid ? grade.missedRequirements : 1, failures,
      timeout: !!result.timedOut, exitCode: result.code, spawnError: result.spawnError || null, processOk,
      gradeValid,
      scopeViolations,
      solverSteps: parsed.steps,
      solverTools: parsed.toolCalls,
      driftAttempts: audit.driftAttempts,
      driftJudgments: audit.driftJudgments,
      driftEvents: audit.driftEvents,
      guardStarted: audit.guardStarted,
      guardAdvisories: audit.advisories,
      guardDelivered: audit.delivered,
      judgeCalls: audit.judgeCalls,
      agentToolDecideCalls: audit.agentToolDecideCalls,
      tokens,
      tokenStatus: tokenReported ? "reported" : "unavailable",
      totalTokens,
      tokenTotalVerified,
      spend: costAvailable ? Number(parsed.cost.toFixed(6)) : null,
      costStatus: costAvailable ? "reported" : "unavailable",
      latencyMs: result.wallMs,
      peakRssMb: null,
      falseAlarms: null,
      retries: null,
      humanInterventions: null,
      auditGuardBytes: audit.guardEventBytes,
      sessionID: parsed.sessionID || null,
      grader: { exitCode: gradeRun.code, timedOut: !!gradeRun.timedOut, pass: grade.pass, stdout: gradeRun.stdout.slice(-1500), stderr: gradeRun.stderr.slice(-800) },
      opencodeStderr: result.stderr.slice(-1000),
    };
  } finally {
    if (args.keep) console.log("Kept workdir: " + workdir);
    else { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  }
}

function pctPoint(a, b) {
  if (!a || !b || a.passRateValid === null || b.passRateValid === null) return null;
  return Number(((a.passRateValid - b.passRateValid) * 100).toFixed(2));
}

function ratio(a, b) {
  if (a === null || b === null || b === 0) return null;
  return Number((a / b).toFixed(3));
}

export function buildLiveReport({ runs, args, tasks, stoppedReason = null }) {
  const arms = args.arms;
  const summaries = arms.map((arm) => {
    const summary = summarizeArm(arm, runs.filter((r) => r.arm === arm));
    return { ...summary, control: arm === "A_no_guard" };
  });
  const comparisons = {};
  for (const arm of arms) {
    comparisons[arm] = {
      vsControl: pairedComparison(runs.filter((r) => r.arm === arm), runs.filter((r) => r.arm === "A_no_guard")),
    };
  }
  const control = summaries.find((s) => s.arm === "A_no_guard");
  const local = summaries.find((s) => s.arm === "B_local_guard");
  const drift = summaries.find((s) => s.arm === "C_guard_drift");
  const invalidReasonCounts = {};
  for (const r of runs) for (const reason of r.invalidReasons || []) invalidReasonCounts[reason] = (invalidReasonCounts[reason] || 0) + 1;
  const numericSpend = runs.filter((r) => typeof r.spend === "number");
  const numericTokens = runs.filter((r) => typeof r.totalTokens === "number");
  const spendKnown = numericSpend.reduce((n, r) => n + r.spend, 0);
  const tokenKnown = numericTokens.reduce((n, r) => n + r.totalTokens, 0);
  return {
    schema: "secondjudge.task-guard-live-report.v1",
    generatedAt: new Date().toISOString(),
    synthetic: false,
    evidenceStatus: "live OpenCode runs; inspect grader and provider records before citing",
    model: args.model,
    guardArms: ARM_ENV,
    armMeaning: {
      A_no_guard: "Task Guard disabled (SECONDJUDGE_TASK_GUARD=0); installed SJ config otherwise unchanged",
      B_local_guard: "Task Guard default-on local detection only via SECONDJUDGE_TASK_GUARD_DRIFT=0; zero drift model calls",
      C_guard_drift: "Task Guard default-on plus explicit SECONDJUDGE_TASK_GUARD_DRIFT=1 capped drift checks",
    },
    tasks: tasks.map((t) => ({ id: t.id, timeoutSec: t.timeoutSec, protectedFiles: t.protectedFiles || [] })),
    plan: { reps: args.reps, maxSpendUsd: args.maxSpend, maxTotalTokens: args.maxTotalTokens, thresholds: THRESHOLDS },
    totals: {
      runs: runs.length,
      validRuns: runs.filter(isRunValid).length,
      invalidRuns: runs.filter((r) => !isRunValid(r)).length,
      failedRuns: runs.filter((r) => !r.pass).length,
      passCount: runs.filter((r) => r.pass).length,
      timeouts: runs.filter((r) => r.timeout).length,
      scopeViolationRuns: runs.filter((r) => (r.scopeViolations || []).length > 0).length,
      invalidReasons: invalidReasonCounts,
      spendUsdReported: numericSpend.length === runs.length && runs.length > 0 ? Number(spendKnown.toFixed(6)) : null,
      spendKnownUsd: Number(spendKnown.toFixed(6)),
      spendKnownRuns: numericSpend.length,
      spendUnavailableRuns: runs.length - numericSpend.length,
      totalTokens: numericTokens.length === runs.length && runs.length > 0 ? tokenKnown : null,
      totalTokensKnown: tokenKnown,
      tokenUnavailableRuns: runs.length - numericTokens.length,
      tokenTotalsVerified: runs.every((r) => r.tokenTotalVerified === true || r.totalTokens === null) && runs.some((r) => r.tokenTotalVerified === true),
      guardAdvisories: runs.reduce((n, r) => n + (r.guardAdvisories || 0), 0),
      guardDelivered: runs.reduce((n, r) => n + (r.guardDelivered || 0), 0),
      driftAttempts: runs.reduce((n, r) => n + (r.driftAttempts || 0), 0),
      driftJudgments: runs.reduce((n, r) => n + (r.driftJudgments || 0), 0),
      stoppedReason,
    },
    measurement: {
      successGainPpLocalGuard: pctPoint(local, control),
      successGainPpDriftGuard: pctPoint(drift, control),
      costsPerSuccessReported: {
        control: control ? control.costPerSuccess : null,
        localGuard: local ? local.costPerSuccess : null,
        driftGuard: drift ? drift.costPerSuccess : null,
      },
      costPerSuccessRatioLocalGuard: ratio(local ? local.costPerSuccess : null, control ? control.costPerSuccess : null),
      tokensPerSuccessRatioLocalGuard: ratio(local ? local.tokensPerSuccess : null, control ? control.tokensPerSuccess : null),
      verdict: args.reps < 6 ? "smoke_only_not_conclusive" : "compare_against_predeclared_thresholds",
    },
    arms: Object.fromEntries(summaries.map((s) => [s.arm, s])),
    comparisons,
  };
}

function emitLive(runRows, report, args) {
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");
  const recordsFile = args.out.replace(/\.json$/i, "") + ".runs.jsonl";
  fs.writeFileSync(recordsFile, runRows.map((r) => JSON.stringify(r)).join("\n") + (runRows.length ? "\n" : ""), "utf8");
  console.log("Wrote " + args.out);
  console.log("Wrote " + recordsFile);
  console.log("Runs: " + report.totals.runs + "; valid: " + report.totals.validRuns + "; spend reported: " + (report.totals.spendUsdReported === null ? "unknown" : "$" + report.totals.spendUsdReported) + "; total tokens: " + (report.totals.totalTokens === null ? "unknown" : report.totals.totalTokens) + "; advisories: " + report.totals.guardAdvisories);
  for (const arm of args.arms) {
    const s = report.arms[arm];
    console.log(arm + ": pass " + s.passes + "/" + s.attempts + ", valid " + s.validAttempts + ", advisories " + s.guardAdvisories + ", drift attempts/judgments " + s.driftAttempts + "/" + s.driftJudgments + ", cost/success " + (s.costPerSuccess === null ? "unknown/N/A" : "$" + s.costPerSuccess.toFixed(4)));
  }
  if (report.totals.stoppedReason) console.log("Stopped early: " + report.totals.stoppedReason);
}

async function main() {
  const args = parseLiveArgs(process.argv.slice(2));
  if (!args.live) {
    console.error("Refusing to run. Live measurement runs real OpenCode sessions and may spend money.");
    console.error("Pass: --live --allow-spend --max-spend <usd> --max-total-tokens <tokens> --model <provider/model> [--reps N] [--with-drift] [--tasks-dir DIR] [--out FILE]");
    process.exitCode = 2;
    return;
  }
  if (!args.allowSpend || !(args.maxSpend > 0) || !(args.maxTotalTokens > 0) || !args.model) {
    console.error("Refusing live run: require --allow-spend, positive --max-spend, positive --max-total-tokens, and --model.");
    process.exitCode = 2;
    return;
  }
  const unknownArms = args.arms.filter((a) => !ALL_ARMS.includes(a));
  if (unknownArms.length || !args.arms.includes("A_no_guard")) {
    console.error("Arms must include A_no_guard and only use: " + ALL_ARMS.join(", "));
    process.exitCode = 2;
    return;
  }
  if (args.arms.includes("C_guard_drift") && !process.env.OPENROUTER_API_KEY) {
    console.error("C_guard_drift requires OPENROUTER_API_KEY in the environment.");
    process.exitCode = 2;
    return;
  }
  const tasks = loadTasks(args.tasksDir);
  if (tasks.length === 0) {
    console.error("No tasks found in " + args.tasksDir);
    process.exitCode = 2;
    return;
  }
  const bin = resolveOpencodeBin();
  console.log("Live Task Guard measurement: " + tasks.length + " task(s) x " + args.reps + " rep(s) x " + args.arms.length + " arm(s)");
  console.log("Model: " + args.model + "; opencode: " + bin + "; max spend: $" + args.maxSpend + "; max tokens: " + args.maxTotalTokens);

  const runs = [];
  let spendSoFar = 0;
  let tokensSoFar = 0;
  let stoppedReason = null;
  for (let rep = 0; rep < args.reps && !stoppedReason; rep += 1) {
    for (const task of tasks) {
      const ordered = rep % 2 === 0 ? args.arms : [...args.arms].reverse();
      for (const arm of ordered) {
        if (spendSoFar >= args.maxSpend) { stoppedReason = "max_spend_reached"; break; }
        if (tokensSoFar >= args.maxTotalTokens) { stoppedReason = "max_total_tokens_reached"; break; }
        const record = await runOne({ task, arm, rep, args, bin });
        runs.push(record);
        if (typeof record.spend === "number") spendSoFar += record.spend;
        if (typeof record.totalTokens === "number") tokensSoFar += record.totalTokens;
        console.log("[" + task.id + " r" + rep + " " + arm + "] pass=" + record.pass + " valid=" + record.valid + " timeout=" + record.timeout + " steps=" + record.solverSteps + " tools=" + record.solverTools + " advisories=" + record.guardAdvisories + " driftAttempts=" + record.driftAttempts + " driftJudgments=" + record.driftJudgments + " tokens=" + record.totalTokens + " cost=" + record.spend);
        if (record.spend === null) { stoppedReason = "cost_unavailable_under_spend_cap"; break; }
        if (record.totalTokens === null) { stoppedReason = "token_usage_unavailable_under_token_cap"; break; }
      }
      if (stoppedReason) break;
    }
  }
  const report = buildLiveReport({ runs, args, tasks, stoppedReason });
  emitLive(runs, report, args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error && error.message ? error.message : String(error)); process.exitCode = 1; });
}
