// Live paired measurement for Task Guard using real headless OpenCode runs.
//
// Each task lives in bench/task-guard/tasks/<id>/ with:
//   task.json   { id, prompt, timeoutSec?, hidden? }
//   workspace/  copied to a fresh temporary directory for every arm/rep
//   grade.mjs   hidden grader (outside the copied workspace); invoked as
//               node grade.mjs <workdir>; exit 0 = pass; optional last JSON
//               line { pass, missedRequirements, failures } overrides.
//
// Arms:
//   A_no_guard     SECONDJUDGE_TASK_GUARD=0 (Task Guard disabled; other SJ config unchanged)
//   B_local_guard  Task Guard default-on, local checks only, zero model calls
//   C_guard_drift  Task Guard default-on + SECONDJUDGE_TASK_GUARD_DRIFT=1 (capped Jev drift checks)
//
// Safety: refuses to run unless --live --allow-spend --max-spend <usd>
// --max-total-tokens <n> --model <provider/model> are all supplied. Both the
// reported spend and total tokens stop further runs once crossed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { summarizeArm, pairedComparison, THRESHOLDS } from "./task-guard.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_TASKS_DIR = path.join(root, "bench", "task-guard", "tasks");
const DEFAULT_OUT = path.join(root, "bench", "results", "task-guard-live.json");
const DEFAULT_AUDIT = path.join(os.homedir(), ".config", "opencode", "secondjudge-audit.jsonl");
export const ALL_ARMS = ["A_no_guard", "B_local_guard", "C_guard_drift"];
const ARM_ENV = {
  A_no_guard: { SECONDJUDGE_TASK_GUARD: "0", SECONDJUDGE_TASK_GUARD_DRIFT: null },
  B_local_guard: { SECONDJUDGE_TASK_GUARD: null, SECONDJUDGE_TASK_GUARD_DRIFT: null },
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
    tasks.push({
      id: meta.id || ent.name,
      prompt: String(meta.prompt),
      timeoutSec: Number(meta.timeoutSec) || 180,
      workspace, grader,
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
      resolve({ code: null, stdout: "", stderr: String(error), timedOut: false, wallMs: 0 });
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
      resolve({ code, stdout, stderr: extraError ? stderr + String(extraError) : stderr, timedOut, wallMs: Date.now() - started });
    };
    child.on("error", (error) => done(null, error));
    child.on("close", (code) => done(code, null));
  });
}

export function parseOpencodeOutput(stdout) {
  const res = {
    sessionID: null, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0,
    cost: 0, toolCalls: 0, text: "", steps: 0, eventLines: 0,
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
      const tk = p.tokens || {};
      res.input += Number(tk.input) || 0;
      res.output += Number(tk.output) || 0;
      res.reasoning += Number(tk.reasoning) || 0;
      const c = tk.cache || {};
      res.cacheRead += Number(c.read) || 0;
      res.cacheWrite += Number(c.write) || 0;
      res.cost += Number(p.cost) || 0;
    }
    if (ev.type === "text" && p && typeof p.text === "string") res.text += p.text;
  }
  return res;
}

function countLines(file) {
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length; } catch { return 0; }
}

export function summarizeAuditRecords(records) {
  const advisories = records.filter((r) => r.type === "task_guard_advisory").length;
  const driftRecords = records.filter((r) => r.type === "task_guard_drift");
  let guardIn = 0, guardOut = 0, guardCache = 0;
  for (const r of driftRecords) {
    const b = r.budget || {};
    guardIn = Math.max(guardIn, Number(b.input_tokens) || 0);
    guardOut = Math.max(guardOut, Number(b.output_tokens) || 0);
    guardCache = Math.max(guardCache, Number(b.cache_tokens) || 0);
  }
  return {
    advisories,
    driftCalls: driftRecords.filter((r) => r.action === "judged").length,
    driftEvents: driftRecords.length,
    guardInput: guardIn, guardOutput: guardOut, guardCache,
    judgeCalls: records.filter((r) => r.type === "judge_call").length,
    agentToolDecideCalls: records.filter((r) => r.type === "decision_call").length,
  };
}

function auditRecordsAfter(file, offset, sessionID) {
  let lines;
  try { lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return []; }
  const records = [];
  for (const line of lines.slice(offset)) {
    try {
      const r = JSON.parse(line);
      if (!sessionID || !r.sessionID || r.sessionID === sessionID) records.push(r);
    } catch {}
  }
  return records;
}

export async function runOne({ task, arm, rep, args, bin }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sj-taskguard-live-"));
  const workdir = path.join(tmp, "workspace");
  fs.cpSync(task.workspace, workdir, { recursive: true });
  try {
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
    const audit = summarizeAuditRecords(auditRecordsAfter(args.auditFile, auditBefore, parsed.sessionID));
    const gradeRun = await runProcess(process.execPath, [task.grader, workdir], {
      cwd: workdir, env: process.env, timeoutMs: 60000,
    });
    let grade = { pass: gradeRun.code === 0, missedRequirements: gradeRun.code === 0 ? 0 : 1, failures: [] };
    const gradeLines = gradeRun.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (let i = gradeLines.length - 1; i >= 0; i -= 1) {
      try {
        const parsedGrade = JSON.parse(gradeLines[i]);
        if (typeof parsedGrade.pass === "boolean") { grade = parsedGrade; break; }
      } catch {}
    }
    const pass = !result.timedOut && !!grade.pass;
    const missed = result.timedOut ? Math.max(1, Number(grade.missedRequirements) || 1) : (Number(grade.missedRequirements) || 0);
    const solverInput = parsed.input;
    const solverOutput = parsed.output + parsed.reasoning;
    const solverCache = parsed.cacheRead + parsed.cacheWrite;
    const totalTokens = solverInput + solverOutput + solverCache + audit.guardInput + audit.guardOutput + audit.guardCache;
    return {
      arm, scenario: task.id, rep, model: args.model, synthetic: false,
      pass, missedRequirements: missed, failures: Array.isArray(grade.failures) ? grade.failures.slice(0, 10) : [],
      timeout: !!result.timedOut, exitCode: result.code,
      solverCalls: parsed.toolCalls,
      decisionCalls: audit.driftCalls,
      judgeCalls: audit.judgeCalls,
      agentToolDecideCalls: audit.agentToolDecideCalls,
      guardAdvisories: audit.advisories,
      tokens: {
        solver_input: solverInput, solver_output: solverOutput, solver_cache: solverCache,
        guard_input: audit.guardInput, guard_output: audit.guardOutput, guard_cache: audit.guardCache,
      },
      totalTokens,
      spend: Number(parsed.cost.toFixed(6)),
      latencyMs: result.wallMs,
      peakRssMb: null,
      falseAlarms: 0,
      humanInterventions: 0,
      retries: 0,
      sessionID: parsed.sessionID || null,
      grader: { exitCode: gradeRun.code, stdout: gradeRun.stdout.slice(-1500), stderr: gradeRun.stderr.slice(-800) },
      opencodeStderr: result.stderr.slice(-1000),
    };
  } finally {
    if (args.keep) console.log("Kept workdir: " + workdir);
    else { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  }
}

function pctPoint(a, b) {
  if (!a || !b || a.passRate === null || b.passRate === null) return null;
  return Number(((a.passRate - b.passRate) * 100).toFixed(2));
}

function ratio(a, b) {
  if (a === null || b === null || b === 0) return null;
  return Number((a / b).toFixed(3));
}

export function buildLiveReport({ runs, args, tasks, stoppedReason = null }) {
  const arms = args.arms;
  const summaries = arms.map((arm) => {
    const summary = summarizeArm(arm, runs.filter((r) => r.arm === arm));
    const control = arm === "A_no_guard";
    return { ...summary, control };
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
  return {
    schema: "secondjudge.task-guard-live-report.v1",
    generatedAt: new Date().toISOString(),
    synthetic: false,
    evidenceStatus: "live OpenCode runs; inspect grader and provider records before citing",
    model: args.model,
    guardArms: ARM_ENV,
    armMeaning: {
      A_no_guard: "Task Guard disabled (SECONDJUDGE_TASK_GUARD=0); installed SJ config otherwise unchanged",
      B_local_guard: "Task Guard default-on local detection only; zero drift model calls",
      C_guard_drift: "Task Guard default-on plus SECONDJUDGE_TASK_GUARD_DRIFT=1 capped drift checks",
    },
    tasks: tasks.map((t) => ({ id: t.id, timeoutSec: t.timeoutSec })),
    plan: { reps: args.reps, maxSpendUsd: args.maxSpend, maxTotalTokens: args.maxTotalTokens, thresholds: THRESHOLDS },
    totals: {
      runs: runs.length,
      pairsPerTask: args.reps,
      spendUsdReported: Number(runs.reduce((n, r) => n + r.spend, 0).toFixed(6)),
      totalTokens: runs.reduce((n, r) => n + (r.totalTokens || 0), 0),
      guardAdvisories: runs.reduce((n, r) => n + (r.guardAdvisories || 0), 0),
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
  console.log("Runs: " + report.totals.runs + "; spend reported: $" + report.totals.spendUsdReported + "; total tokens: " + report.totals.totalTokens + "; advisories: " + report.totals.guardAdvisories);
  for (const arm of args.arms) {
    const s = report.arms[arm];
    console.log(arm + ": pass " + s.passes + "/" + s.attempts + ", advisories " + s.guardAdvisories + ", drift calls " + s.decisionCalls + ", cost/success " + (s.costPerSuccess === null ? "N/A" : "$" + s.costPerSuccess.toFixed(4)));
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
        spendSoFar += record.spend;
        tokensSoFar += record.totalTokens;
        console.log("[" + task.id + " r" + rep + " " + arm + "] pass=" + record.pass + " timeout=" + record.timeout + " tools=" + record.solverCalls + " advisories=" + record.guardAdvisories + " drift=" + record.decisionCalls + " tokens=" + record.totalTokens + " cost=" + record.spend);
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
