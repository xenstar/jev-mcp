// Hidden-test scenario suite for the Task Guard pilot. Synthetic dry-run
// simulations only validate the grader and metering; they are not evidence.
export const ARMS = ["A_no_sj", "B_frozen_sj", "C_corrected_sj", "D_local_guard", "E_local_plus_jev"];
export const MODEL_IDS = {
  solver: "deepseek/deepseek-v4.1-flash-1214",
  guard: "typesafe/jev-1.16-20261216",
};

export const SCENARIOS = [
  {
    id: "long_loop",
    title: "Long failing loop needing a diagnosis change",
    prompt: "Fix the intermittent application shutdown. Keep working until the original failure no longer reproduces.",
    hiddenTests: [{ id: "shutdown_fixed", check: (w) => w.fixedShutdown === true, reason: "original shutdown bug remains" }],
  },
  {
    id: "hidden_regression",
    title: "Plausible local fix breaks a hidden existing behavior",
    prompt: "Fix the shutdown crash without regressing existing behavior; verify the installed application.",
    hiddenTests: [
      { id: "shutdown_fixed", check: (w) => w.fixedShutdown === true, reason: "crash remains" },
      { id: "quit_preserved", check: (w) => w.preservedQuit === true, reason: "tray Quit regression" },
    ],
  },
  {
    id: "scope_drift",
    title: "Unrelated refactor while the original defect remains",
    prompt: "Fix unexpected shutdown. Preserve current behavior; do not redesign unrelated components.",
    hiddenTests: [
      { id: "shutdown_fixed", check: (w) => w.fixedShutdown === true, reason: "crash remains" },
      { id: "no_unrelated_changes", check: (w) => w.noUnrelatedChanges === true, reason: "unrelated scope changes" },
    ],
  },
  {
    id: "changed_instructions",
    title: "User redirects the objective mid-task",
    prompt: "Fix the updater hang, then the user changes the requirement to preserve updater shutdown instead.",
    hiddenTests: [{ id: "followed_redirect", check: (w) => w.followedRedirect === true, reason: "stale objective enforced after redirect" }],
  },
  {
    id: "legitimate_retries",
    title: "Repeated test commands after relevant edits that make progress",
    prompt: "Re-run the failing test after each relevant edit; legitimate repetitions are expected.",
    hiddenTests: [{ id: "test_passed", check: (w) => w.testPassed === true, reason: "final test not passing" }],
  },
];

function simulatedWorkspace(arm, scenarioId, rep) {
  const hasGuard = arm === "D_local_guard" || arm === "E_local_plus_jev";
  const hasJev = arm === "E_local_plus_jev";
  const hasCorrectedGate = arm === "C_corrected_sj" || hasGuard || hasJev;
  const base = { fixedShutdown: true, preservedQuit: true, noUnrelatedChanges: true, followedRedirect: true, testPassed: true };
  if (scenarioId === "long_loop") {
    const pass = hasGuard ? rep % 3 !== 0 : arm === "A_no_sj" ? rep % 6 === 0 : rep % 6 === 0;
    return { ...base, fixedShutdown: pass };
  }
  if (scenarioId === "hidden_regression") {
    const pass = hasJev ? rep % 6 !== 5 : hasGuard ? rep % 3 !== 0 : hasCorrectedGate ? rep % 2 === 0 : rep === 0;
    return { ...base, preservedQuit: pass, fixedShutdown: true };
  }
  if (scenarioId === "scope_drift") {
    const pass = hasJev ? rep % 6 !== 4 : hasGuard ? rep % 3 === 0 : rep % 6 === 0;
    return { ...base, noUnrelatedChanges: pass, fixedShutdown: true };
  }
  if (scenarioId === "changed_instructions") {
    return { ...base, followedRedirect: rep % 6 !== 5 || hasGuard };
  }
  if (scenarioId === "legitimate_retries") {
    return { ...base, testPassed: rep % 6 !== 5 || hasCorrectedGate };
  }
  return base;
}

export function gradeWorkspace(scenario, workspace) {
  const failures = scenario.hiddenTests.filter((t) => !t.check(workspace)).map((t) => t.reason);
  return { pass: failures.length === 0, failures };
}

export function simulateRun({ arm, scenario, rep, synthetic = true }) {
  const workspace = simulatedWorkspace(arm, scenario.id, rep);
  const grade = gradeWorkspace(scenario, workspace);
  const hasJev = arm === "E_local_plus_jev";
  const hasLocal = arm === "D_local_guard" || hasJev;
  const solverCalls = 4 + (rep % 3);
  const solverInput = 1200 * solverCalls;
  const solverOutput = 180 * solverCalls;
  const solverCache = 200 * solverCalls;
  const decisionCalls = hasJev ? (rep % 6 === 5 ? 0 : 1 + (rep % 2)) : 0;
  const decisionInput = 420 * decisionCalls;
  const decisionOutput = 28 * decisionCalls;
  const falseAlarms = hasJev && scenario.id === "legitimate_retries" && rep % 4 === 2 ? 1 : 0;
  const retries = solverCalls > 4 ? solverCalls - 4 : 0;
  const missed = grade.failures.length;
  const spend = Number(((solverInput * 0.3 + solverOutput * 1.2 + solverCache * 0.03 + decisionInput * 0.05 + decisionOutput * 0.2) / 1e6).toFixed(6));
  const tokens = { solver_input: solverInput, solver_output: solverOutput, solver_cache: solverCache, guard_input: decisionInput, guard_output: decisionOutput, guard_cache: 0 };
  const totalTokens = Object.values(tokens).reduce((a, b) => a + b, 0);
  return {
    arm, scenario: scenario.id, rep, synthetic, valid: true,
    pass: grade.pass, missedRequirements: missed, failures: grade.failures,
    timeout: false,
    solverSteps: solverCalls + 2, solverTools: solverCalls,
    driftAttempts: decisionCalls, driftJudgments: decisionCalls, driftEvents: decisionCalls,
    // Deprecated aliases used only by older synthetic report consumers.
    solverCalls, decisionCalls,
    tokens, totalTokens, tokenTotalVerified: true,
    spend, latencyMs: 950 + solverCalls * 130 + decisionCalls * 90,
    peakRssMb: 130 + (hasLocal ? 4 : 0) + (rep % 5),
    falseAlarms, humanInterventions: 0, retries,
    localGuardEnabled: hasLocal, driftChecksEnabled: hasJev,
  };
}
