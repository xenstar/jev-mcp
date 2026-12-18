// Task Guard pilot runner: offline dry-run metering + paired report.
// Synthetic dry-run results validate calculations and must never be cited as
// evidence of uplift. Live runs require an external OpenCode adapter to produce
// run records, passed with --input <runs.json>; --max-spend is enforced there.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARMS, MODEL_IDS, SCENARIOS, gradeWorkspace, simulateRun } from "./task-guard/scenarios.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const THRESHOLDS = Object.freeze({
  baselineCommit: "00b33de",
  minSuccessGainPp: 15,
  maxMissedRequirementIncrease: 0,
  maxCostPerSuccessRatio: 1.10,
  maxFalseAlarmsPerTask: 2,
  maxGuardRequestsPerTask: 4,
  maxGuardTokensPerTask: 4000,
  maxGuardLatencyMsPerTask: 1500,
  maxSolverCallsPerTask: 40,
  proposedSmokeSpendUsd: 3,
  proposedFullSpendUsd: 15,
});

export function parseArgs(argv) {
  const args = { dryRun: false, live: false, allowSpend: false, out: null, input: null, reps: 6, maxSpend: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--live") args.live = true;
    else if (a === "--allow-spend") args.allowSpend = true;
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--input") args.input = argv[++i];
    else if (a === "--reps") args.reps = Math.max(1, Math.min(100, Number(argv[++i]) || 6));
    else if (a === "--max-spend") args.maxSpend = Number(argv[++i]) || 0;
  }
  return args;
}

function sum(rows, pick) {
  return rows.reduce((n, r) => n + (Number(pick(r)) || 0), 0);
}

function wilsonInterval(successes, n, z = 1.959964) {
  if (!n) return null;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function signTestP(wins, losses) {
  const n = wins + losses;
  if (!n) return 1;
  const k = Math.min(wins, losses);
  let tail = 0;
  let comb = 1;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) comb = (comb * (n - i + 1)) / i;
    tail += comb * Math.pow(0.5, n);
  }
  return Math.min(1, 2 * tail);
}

export function summarizeArm(arm, runs) {
  const attempts = runs.length;
  const passes = runs.filter((r) => r.pass).length;
  const spend = sum(runs, (r) => r.spend);
  const tokens = {
    solver_input: sum(runs, (r) => r.tokens?.solver_input),
    solver_output: sum(runs, (r) => r.tokens?.solver_output),
    solver_cache: sum(runs, (r) => r.tokens?.solver_cache),
    guard_input: sum(runs, (r) => r.tokens?.guard_input),
    guard_output: sum(runs, (r) => r.tokens?.guard_output),
    guard_cache: sum(runs, (r) => r.tokens?.guard_cache),
  };
  return {
    arm,
    attempts,
    passes,
    failures: runs.filter((r) => !r.pass).length,
    timeouts: sum(runs, (r) => (r.timeout ? 1 : 0)),
    passRate: attempts ? passes / attempts : null,
    passRateCi95: wilsonInterval(passes, attempts),
    missedRequirements: sum(runs, (r) => r.missedRequirements),
    falseAlarms: sum(runs, (r) => r.falseAlarms),
    falseAlarmRatePerTask: attempts ? sum(runs, (r) => r.falseAlarms) / attempts : null,
    humanInterventions: sum(runs, (r) => r.humanInterventions),
    retries: sum(runs, (r) => r.retries),
    solverCalls: sum(runs, (r) => r.solverCalls),
    decisionCalls: sum(runs, (r) => r.decisionCalls),
    guardAdvisories: sum(runs, (r) => r.guardAdvisories),
    tokens,
    totalTokens: Object.values(tokens).reduce((a, b) => a + b, 0),
    tokensPerSuccess: passes > 0 ? Object.values(tokens).reduce((a, b) => a + b, 0) / passes : null,
    spend,
    costPerSuccess: passes > 0 ? spend / passes : null,
    costPerSuccessStatus: passes > 0 ? "computed (failed attempts included in spend)" : "N/A (zero successes)",
    latencyMsTotal: sum(runs, (r) => r.latencyMs),
    latencyMsMean: attempts ? sum(runs, (r) => r.latencyMs) / attempts : null,
    peakRssMb: runs.length ? Math.max(...runs.map((r) => Number(r.peakRssMb) || 0)) : null,
    models: [...new Set(runs.map((r) => r.model || (r.arm === "E_local_plus_jev" ? MODEL_IDS.guard : null)).filter(Boolean))],
  };
}

function pairKey(r) {
  return r.scenario + "#" + r.rep;
}

export function pairedComparison(treatmentRuns, baselineRuns) {
  const baseByKey = new Map(baselineRuns.map((r) => [pairKey(r), r]));
  let pairs = 0, wins = 0, regressions = 0, tiesBothPass = 0, tiesBothFail = 0;
  let missedDelta = 0, costDelta = 0, falseAlarmDelta = 0, retriesDelta = 0;
  for (const t of treatmentRuns) {
    const b = baseByKey.get(pairKey(t));
    if (!b) continue;
    pairs += 1;
    const tPass = !!t.pass, bPass = !!b.pass;
    if (tPass && !bPass) wins += 1;
    else if (!tPass && bPass) regressions += 1;
    else if (tPass && bPass) tiesBothPass += 1;
    else tiesBothFail += 1;
    missedDelta += (t.missedRequirements || 0) - (b.missedRequirements || 0);
    costDelta += (t.spend || 0) - (b.spend || 0);
    falseAlarmDelta += (t.falseAlarms || 0) - (b.falseAlarms || 0);
    retriesDelta += (t.retries || 0) - (b.retries || 0);
  }
  return {
    pairs, pairedWins: wins, pairedRegressions: regressions,
    winRateAmongDiscordantPairs: wins + regressions > 0 ? wins / (wins + regressions) : null,
    exactSignTestP: signTestP(wins, regressions),
    bothPass: tiesBothPass, bothFail: tiesBothFail,
    missedRequirementDelta: missedDelta,
    spendDeltaUsd: Number(costDelta.toFixed(6)),
    falseAlarmDelta, retryDelta: retriesDelta,
  };
}

export function evaluateThresholds(summaries, comparisons) {
  const a = summaries.find((s) => s.arm === "A_no_sj");
  const c = summaries.find((s) => s.arm === "C_corrected_sj");
  const e = summaries.find((s) => s.arm === "E_local_plus_jev");
  const gain = (x, y) => (x && y && x.passRate !== null && y.passRate !== null ? (x.passRate - y.passRate) * 100 : null);
  const missedRate = (s) => (s && s.attempts ? s.missedRequirements / s.attempts : null);
  const costRatio = (x, y) => (x && y && x.costPerSuccess !== null && y.costPerSuccess !== null && y.costPerSuccess > 0 ? x.costPerSuccess / y.costPerSuccess : null);
  const all = [...summaries.flatMap(() => [])];
  const maxDecisionCalls = Math.max(0, ...summaries.map((s) => (s.attempts ? s.decisionCalls / s.attempts : 0)));
  const maxFalseAlarms = Math.max(0, ...summaries.map((s) => s.falseAlarmRatePerTask || 0));
  const vsA = comparisons["E_local_plus_jev"]?.vsBaseline;
  const vsC = comparisons["E_local_plus_jev"]?.vsCorrected;
  return {
    primary: {
      successGainPpVsBaseline: gain(e, a),
      successGainPpIncrementalVsCorrected: gain(e, c),
      requiredSuccessGainPp: THRESHOLDS.minSuccessGainPp,
      missedRequirementRateDeltaVsBaseline: e && a ? missedRate(e) - missedRate(a) : null,
      costPerSuccessRatioVsBaseline: costRatio(e, a),
      costPerSuccessRatioIncrementalVsCorrected: costRatio(e, c),
      requiredMaxCostPerSuccessRatio: THRESHOLDS.maxCostPerSuccessRatio,
      meanDecisionCallsPerTaskE: e && e.attempts ? e.decisionCalls / e.attempts : null,
      maxGuardRequestsAllowedPerTask: THRESHOLDS.maxGuardRequestsPerTask,
      maxFalseAlarmsPerTaskObserved: maxFalseAlarms,
      maxFalseAlarmsAllowedPerTask: THRESHOLDS.maxFalseAlarmsPerTask,
      maxDecisionCallsPerTaskObserved: maxDecisionCalls,
      pairedWinsVsBaseline: vsA?.pairedWins ?? null,
      pairedRegressionsVsBaseline: vsA?.pairedRegressions ?? null,
      pairedWinsIncrementalVsCorrected: vsC?.pairedWins ?? null,
      pairedRegressionsIncrementalVsCorrected: vsC?.pairedRegressions ?? null,
    },
    verdict: "insufficient_evidence_until_live_powered_run",
  };
}

export function buildReport({ runs, dryRun = true, reps = 6 }) {
  const byArm = {};
  for (const arm of ARMS) byArm[arm] = summarizeArm(arm, runs.filter((r) => r.arm === arm));
  const comparisons = {};
  for (const arm of ARMS) {
    const treatment = runs.filter((r) => r.arm === arm);
    comparisons[arm] = {
      vsBaseline: pairedComparison(treatment, runs.filter((r) => r.arm === "A_no_sj")),
      vsCorrected: pairedComparison(treatment, runs.filter((r) => r.arm === "C_corrected_sj")),
    };
  }
  const summaries = ARMS.map((arm) => byArm[arm]);
  return {
    schema: "secondjudge.task-guard-report.v1",
    generatedAt: new Date().toISOString(),
    synthetic: !!dryRun,
    evidenceWarning: dryRun
      ? "SYNTHETIC DRY RUN ONLY: outcomes are simulated to validate hidden-test grading and metering. Do not cite these numbers as measured Second Judge uplift."
      : "External adapter run records; verify provenance and provider usage before citing.",
    plan: { path: "bench/task-guard/PLAN.md", ...THRESHOLDS, reps },
    models: MODEL_IDS,
    usageVerification: dryRun ? "synthetic — no provider usage exists" : "verify against provider records before citing",
    arms: byArm,
    comparisons,
    thresholds: evaluateThresholds(summaries, comparisons),
    totals: {
      runs: runs.length,
      spendUsd: Number(sum(runs, (r) => r.spend).toFixed(6)),
      solverCalls: sum(runs, (r) => r.solverCalls),
      decisionCalls: sum(runs, (r) => r.decisionCalls),
      passCount: runs.filter((r) => r.pass).length,
    },
  };
}

export function validateLiveRun(r) {
  const required = ["arm", "scenario", "rep", "pass", "spend", "solverCalls", "decisionCalls", "tokens"];
  for (const key of required) if (r[key] === undefined) throw new Error("live run record missing " + key);
  if (!ARMS.includes(r.arm)) throw new Error("unknown arm " + r.arm);
  if (!SCENARIOS.some((s) => s.id === r.scenario)) throw new Error("unknown scenario " + r.scenario);
  if (typeof r.spend !== "number" || r.spend < 0) throw new Error("invalid spend");
  return r;
}

export function loadRunsFile(file) {
  const raw = fs.readFileSync(file, "utf8");
  const parsed = raw.trim().startsWith("[") ? JSON.parse(raw) : raw.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  return parsed.map(validateLiveRun);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.live) {
    if (!args.allowSpend || !(args.maxSpend > 0)) {
      console.error("Refusing live run: pass --allow-spend and a positive --max-spend (owner-approved amount).");
      process.exitCode = 2;
      return;
    }
    if (!args.input) {
      console.error("Live adapter not bundled in this pilot: supply externally collected run records with --input <runs.json> and enforce the approved spend cap in that adapter.");
      process.exitCode = 2;
      return;
    }
    const runs = loadRunsFile(args.input);
    const spend = runs.reduce((n, r) => n + r.spend, 0);
    if (spend > args.maxSpend) {
      console.error(`Refusing report: recorded spend ${spend.toFixed(4)} exceeds approved cap ${args.maxSpend.toFixed(4)}.`);
      process.exitCode = 2;
      return;
    }
    const report = buildReport({ runs, dryRun: false, reps: args.reps });
    emit(report, args);
    return;
  }
  // Default and --dry-run are synthetic offline metering only.
  const runs = [];
  for (const scenario of SCENARIOS) {
    for (let rep = 0; rep < args.reps; rep += 1) {
      for (const arm of ARMS) runs.push(simulateRun({ arm, scenario, rep, synthetic: true }));
    }
  }
  // Self-check: hidden grading rejects an empty workspace.
  for (const scenario of SCENARIOS) {
    if (gradeWorkspace(scenario, {}).pass) throw new Error("hidden grader accepted empty workspace: " + scenario.id);
  }
  const report = buildReport({ runs, dryRun: true, reps: args.reps });
  report.dryRunValidation = {
    offline: true,
    networkCalls: 0,
    hiddenGraderRejectsEmptyWorkspace: true,
    pairedRows: report.totals.runs,
    perArmPairs: args.reps * SCENARIOS.length,
  };
  emit(report, args);
}

function emit(report, args) {
  const out = args.out || path.join(root, "bench", "results", "task-guard-dry-run.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`Wrote ${out}`);
  console.log(`Runs: ${report.totals.runs}; synthetic: ${report.synthetic}; spend in synthetic model: $${report.totals.spendUsd}`);
  for (const arm of ARMS) {
    const s = report.arms[arm];
    console.log(`${arm}: pass ${s.passes}/${s.attempts}, calls(solver/decision) ${s.solverCalls}/${s.decisionCalls}, cost/success ${s.costPerSuccess === null ? "N/A" : "$" + s.costPerSuccess.toFixed(4)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
