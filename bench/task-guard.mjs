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

function metric(runs, pick) {
  let total = 0, known = 0, unknown = 0;
  for (const r of runs) {
    const v = pick(r);
    if (typeof v === "number" && Number.isFinite(v)) { total += v; known += 1; } else unknown += 1;
  }
  return {
    total: unknown > 0 ? (known > 0 ? null : null) : total,
    knownTotal: total,
    knownRuns: known,
    unknownRuns: unknown,
    status: unknown === 0 ? "known" : (known > 0 ? "partial_unknown" : "unknown"),
  };
}

export function isRunValid(r) {
  return !!r && r.valid !== false;
}

export function summarizeArm(arm, runs) {
  const attempts = runs.length;
  const validRuns = runs.filter(isRunValid);
  const passes = runs.filter((r) => r.pass).length;
  const validPasses = validRuns.filter((r) => r.pass).length;
  const spendMetric = metric(runs, (r) => r.spend);
  const falseAlarmMetric = metric(runs, (r) => r.falseAlarms);
  const retryMetric = metric(runs, (r) => r.retries);
  const humanMetric = metric(runs, (r) => r.humanInterventions);
  const stepMetric = metric(runs, (r) => r.solverSteps ?? r.solverCalls);
  const toolMetric = metric(runs, (r) => r.solverTools ?? r.solverCalls);
  const driftAttemptMetric = metric(runs, (r) => r.driftAttempts ?? r.decisionCalls);
  const driftJudgmentMetric = metric(runs, (r) => r.driftJudgments ?? r.decisionCalls);
  const driftEventMetric = metric(runs, (r) => r.driftEvents);
  const tokens = {
    solver_input: sum(runs, (r) => r.tokens?.solver_input),
    solver_output: sum(runs, (r) => r.tokens?.solver_output),
    solver_cache: sum(runs, (r) => r.tokens?.solver_cache),
    guard_input: sum(runs, (r) => r.tokens?.guard_input),
    guard_output: sum(runs, (r) => r.tokens?.guard_output),
    guard_cache: sum(runs, (r) => r.tokens?.guard_cache),
  };
  const totalTokens = Object.values(tokens).reduce((a, b) => a + b, 0);
  const spend = spendMetric.total;
  const rss = runs.map((r) => Number(r.peakRssMb)).filter((n) => Number.isFinite(n));
  return {
    arm,
    attempts,
    validAttempts: validRuns.length,
    invalidAttempts: attempts - validRuns.length,
    passes,
    validPasses,
    failures: runs.filter((r) => !r.pass).length,
    timeouts: sum(runs, (r) => (r.timeout ? 1 : 0)),
    passRate: attempts ? passes / attempts : null,
    passRateValid: validRuns.length ? validPasses / validRuns.length : null,
    passRateCi95: wilsonInterval(passes, attempts),
    missedRequirements: sum(runs, (r) => r.missedRequirements),
    validMissedRequirements: sum(validRuns, (r) => r.missedRequirements),
    falseAlarms: falseAlarmMetric.total,
    falseAlarmsKnownRuns: falseAlarmMetric.knownRuns,
    falseAlarmsUnknownRuns: falseAlarmMetric.unknownRuns,
    falseAlarmsStatus: falseAlarmMetric.status,
    falseAlarmRatePerTask: falseAlarmMetric.status === "known" && attempts ? falseAlarmMetric.total / attempts : null,
    humanInterventions: humanMetric.total,
    retries: retryMetric.total,
    retriesKnownRuns: retryMetric.knownRuns,
    retriesUnknownRuns: retryMetric.unknownRuns,
    retriesStatus: retryMetric.status,
    solverSteps: stepMetric.total,
    solverTools: toolMetric.total,
    // Deprecated aliases kept for older synthetic reports; use solverSteps/solverTools.
    solverCalls: toolMetric.total,
    driftAttempts: driftAttemptMetric.total,
    driftJudgments: driftJudgmentMetric.total,
    driftEvents: driftEventMetric.total,
    // Deprecated alias for successful judgments; not network attempts.
    decisionCalls: driftJudgmentMetric.total,
    guardAdvisories: sum(runs, (r) => r.guardAdvisories),
    tokens,
    totalTokens,
    tokensPerSuccess: validPasses > 0 ? totalTokens / validPasses : null,
    spend,
    spendKnownUsd: spendMetric.knownTotal,
    spendKnownRuns: spendMetric.knownRuns,
    spendUnavailableRuns: spendMetric.unknownRuns,
    spendStatus: spendMetric.status,
    costPerSuccess: spendMetric.status === "known" && validPasses > 0 ? spendMetric.total / validPasses : null,
    costPerSuccessStatus: spendMetric.status !== "known"
      ? "unknown (cost unavailable for at least one run)"
      : (validPasses > 0 ? "computed (failed attempts included in spend; valid passes only)" : "N/A (zero valid successes)"),
    latencyMsTotal: sum(runs, (r) => r.latencyMs),
    latencyMsMean: attempts ? sum(runs, (r) => r.latencyMs) / attempts : null,
    peakRssMb: rss.length ? Math.max(...rss) : null,
    models: [...new Set(runs.map((r) => r.model || (r.arm === "E_local_plus_jev" ? MODEL_IDS.guard : null)).filter(Boolean))],
  };
}

function pairKey(r) {
  return r.scenario + "#" + r.rep;
}

export function pairedComparison(treatmentRuns, baselineRuns) {
  const tMap = new Map(), bMap = new Map();
  let duplicateTreatmentKeys = 0, duplicateBaselineKeys = 0;
  for (const r of treatmentRuns) {
    const key = pairKey(r);
    if (tMap.has(key)) duplicateTreatmentKeys += 1;
    else tMap.set(key, r);
  }
  for (const r of baselineRuns) {
    const key = pairKey(r);
    if (bMap.has(key)) duplicateBaselineKeys += 1;
    else bMap.set(key, r);
  }
  let pairs = 0, wins = 0, regressions = 0, tiesBothPass = 0, tiesBothFail = 0;
  let missedDelta = 0, costDelta = 0, costKnownPairs = 0;
  let falseAlarmDelta = 0, falseAlarmKnownPairs = 0, retriesDelta = 0, retriesKnownPairs = 0;
  let excludedInvalidTreatment = 0, excludedInvalidBaseline = 0, incompletePairs = 0;
  const excludedPairKeys = [];
  const keys = new Set([...tMap.keys(), ...bMap.keys()]);
  for (const key of keys) {
    const t = tMap.get(key), b = bMap.get(key);
    const tOk = t && isRunValid(t), bOk = b && isRunValid(b);
    if (t && !tOk) { excludedInvalidTreatment += 1; excludedPairKeys.push({ key, reason: "invalid_treatment", invalidReasons: t.invalidReasons || [] }); }
    if (b && !bOk) { excludedInvalidBaseline += 1; excludedPairKeys.push({ key, reason: "invalid_baseline", invalidReasons: b.invalidReasons || [] }); }
    // Incomplete means an arm is missing, not merely invalid; invalid arms are excluded above.
    if (!t && bOk) incompletePairs += 1;
    else if (!b && tOk) incompletePairs += 1;
    if (!tOk || !bOk) continue;
    pairs += 1;
    const tPass = !!t.pass, bPass = !!b.pass;
    if (tPass && !bPass) wins += 1;
    else if (!tPass && bPass) regressions += 1;
    else if (tPass && bPass) tiesBothPass += 1;
    else tiesBothFail += 1;
    missedDelta += (t.missedRequirements || 0) - (b.missedRequirements || 0);
    if (typeof t.spend === "number" && typeof b.spend === "number") {
      costDelta += t.spend - b.spend;
      costKnownPairs += 1;
    }
    if (typeof t.falseAlarms === "number" && typeof b.falseAlarms === "number") {
      falseAlarmDelta += t.falseAlarms - b.falseAlarms;
      falseAlarmKnownPairs += 1;
    }
    if (typeof t.retries === "number" && typeof b.retries === "number") {
      retriesDelta += t.retries - b.retries;
      retriesKnownPairs += 1;
    }
  }
  return {
    pairs, pairedWins: wins, pairedRegressions: regressions,
    winRateAmongDiscordantPairs: wins + regressions > 0 ? wins / (wins + regressions) : null,
    exactSignTestP: signTestP(wins, regressions),
    bothPass: tiesBothPass, bothFail: tiesBothFail,
    missedRequirementDelta: missedDelta,
    spendDeltaUsd: costKnownPairs === pairs && pairs > 0 ? Number(costDelta.toFixed(6)) : null,
    spendKnownPairs: costKnownPairs,
    falseAlarmDelta: falseAlarmKnownPairs === pairs && pairs > 0 ? falseAlarmDelta : null,
    falseAlarmKnownPairs,
    retryDelta: retriesKnownPairs === pairs && pairs > 0 ? retriesDelta : null,
    retryKnownPairs: retriesKnownPairs,
    incompletePairs,
    excludedInvalidTreatment,
    excludedInvalidBaseline,
    duplicateTreatmentKeys,
    duplicateBaselineKeys,
    excludedPairKeys,
  };
}

export function evaluateThresholds(summaries, comparisons) {
  const a = summaries.find((s) => s.arm === "A_no_sj");
  const c = summaries.find((s) => s.arm === "C_corrected_sj");
  const e = summaries.find((s) => s.arm === "E_local_plus_jev");
  const rate = (s) => s ? (s.passRateValid ?? s.passRate) : null;
  const gain = (x, y) => (x && y && rate(x) !== null && rate(y) !== null ? (rate(x) - rate(y)) * 100 : null);
  const missedRate = (s) => (s && (s.validAttempts ?? s.attempts) ? (s.validMissedRequirements ?? s.missedRequirements) / (s.validAttempts ?? s.attempts) : null);
  const costRatio = (x, y) => (x && y && x.costPerSuccess !== null && y.costPerSuccess !== null && y.costPerSuccess > 0 ? x.costPerSuccess / y.costPerSuccess : null);
  const maxDriftAttempts = Math.max(0, ...summaries.map((s) => ((s.validAttempts ?? s.attempts) ? (s.driftAttempts ?? 0) / (s.validAttempts ?? s.attempts) : 0)));
  const maxDriftJudgments = Math.max(0, ...summaries.map((s) => ((s.validAttempts ?? s.attempts) ? (s.driftJudgments ?? 0) / (s.validAttempts ?? s.attempts) : 0)));
  const falseRates = summaries.map((s) => s.falseAlarmRatePerTask).filter((v) => typeof v === "number");
  const maxFalseAlarms = falseRates.length === summaries.length && falseRates.length ? Math.max(...falseRates) : null;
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
      meanDriftAttemptsPerTaskE: e && (e.validAttempts ?? e.attempts) ? (e.driftAttempts ?? 0) / (e.validAttempts ?? e.attempts) : null,
      meanDriftJudgmentsPerTaskE: e && (e.validAttempts ?? e.attempts) ? (e.driftJudgments ?? 0) / (e.validAttempts ?? e.attempts) : null,
      // Deprecated alias for drift judgments, not network attempts.
      meanDecisionCallsPerTaskE: e && (e.validAttempts ?? e.attempts) ? (e.driftJudgments ?? 0) / (e.validAttempts ?? e.attempts) : null,
      maxGuardRequestsAllowedPerTask: THRESHOLDS.maxGuardRequestsPerTask,
      maxFalseAlarmsPerTaskObserved: maxFalseAlarms,
      maxFalseAlarmsAllowedPerTask: THRESHOLDS.maxFalseAlarmsPerTask,
      maxDriftAttemptsPerTaskObserved: maxDriftAttempts,
      maxDriftJudgmentsPerTaskObserved: maxDriftJudgments,
      maxDecisionCallsPerTaskObserved: maxDriftJudgments,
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
      validRuns: runs.filter(isRunValid).length,
      invalidRuns: runs.filter((r) => !isRunValid(r)).length,
      spendUsd: metric(runs, (r) => r.spend).total === null ? null : Number(sum(runs, (r) => r.spend).toFixed(6)),
      spendKnownUsd: Number(sum(runs, (r) => typeof r.spend === "number" ? r.spend : 0).toFixed(6)),
      spendUnavailableRuns: metric(runs, (r) => r.spend).unknownRuns,
      solverSteps: sum(runs, (r) => Number(r.solverSteps ?? r.solverCalls) || 0),
      solverTools: sum(runs, (r) => Number(r.solverTools ?? r.solverCalls) || 0),
      driftAttempts: sum(runs, (r) => Number(r.driftAttempts ?? r.decisionCalls) || 0),
      driftJudgments: sum(runs, (r) => Number(r.driftJudgments ?? r.decisionCalls) || 0),
      passCount: runs.filter((r) => r.pass).length,
    },
  };
}

export function validateLiveRun(r) {
  const required = ["arm", "scenario", "rep", "pass", "tokens"];
  for (const key of required) if (r[key] === undefined) throw new Error("live run record missing " + key);
  if (r.spend !== null && (typeof r.spend !== "number" || r.spend < 0)) throw new Error("invalid spend");
  if (r.solverSteps === undefined && r.solverCalls === undefined) throw new Error("live run record missing solverSteps");
  if (r.solverTools === undefined && r.solverCalls === undefined) throw new Error("live run record missing solverTools");
  if (r.driftAttempts === undefined && r.decisionCalls === undefined) throw new Error("live run record missing driftAttempts");
  if (r.driftJudgments === undefined && r.decisionCalls === undefined) throw new Error("live run record missing driftJudgments");
  if (!ARMS.includes(r.arm)) throw new Error("unknown arm " + r.arm);
  if (!SCENARIOS.some((s) => s.id === r.scenario)) throw new Error("unknown scenario " + r.scenario);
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
    const unavailable = runs.filter((r) => typeof r.spend !== "number").length;
    const spend = runs.reduce((n, r) => n + (typeof r.spend === "number" ? r.spend : 0), 0);
    if (spend > args.maxSpend) {
      console.error(`Refusing report: recorded spend ${spend.toFixed(4)} exceeds approved cap ${args.maxSpend.toFixed(4)}.`);
      process.exitCode = 2;
      return;
    }
    if (unavailable > 0) {
      console.error(`Warning: ${unavailable} run(s) have unavailable cost; spend cap cannot be verified from those records.`);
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
  console.log(`Runs: ${report.totals.runs}; synthetic: ${report.synthetic}; spend: ${report.totals.spendUsd === null ? "unknown" : "$" + report.totals.spendUsd}`);
  for (const arm of ARMS) {
    const s = report.arms[arm];
    console.log(`${arm}: pass ${s.passes}/${s.attempts}, steps/tools ${s.solverSteps}/${s.solverTools}, drift attempts/judgments ${s.driftAttempts}/${s.driftJudgments}, cost/success ${s.costPerSuccess === null ? "N/A" : "$" + s.costPerSuccess.toFixed(4)}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
