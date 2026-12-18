import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATASET,
  Budget,
  BudgetExceededError,
  bootstrapPaired,
  buildCandidateDiff,
  compactJudgeResult,
  estimateSolverCost,
  extractPythonCode,
  gradeCandidate,
  loadDataset,
  mcnemarExact,
  parseArgs,
  renderReport,
  selectTasks,
  summarize,
  wilsonInterval,
} from "../bench/outcome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("pinned HumanEval dataset has the expected hash and 164 complete tasks", () => {
  const dataset = loadDataset(path.join(root, DATASET.file));
  assert.equal(dataset.sha256, DATASET.sha256);
  assert.equal(dataset.rows.length, 164);
  assert.equal(dataset.rows[0].task_id, "HumanEval/0");
  assert.equal(dataset.rows[163].task_id, "HumanEval/163");
  assert.match(dataset.rows[0].test, /def check\(candidate\)/);
});

test("pilot selection is deterministic, distinct, and spread across the dataset", () => {
  const { rows } = loadDataset(path.join(root, DATASET.file));
  const pilot = selectTasks(rows, { pilot: 16 });
  assert.equal(pilot.length, 16);
  assert.equal(new Set(pilot.map((task) => task.task_id)).size, 16);
  assert.equal(pilot[0].task_id, "HumanEval/0");
  assert.equal(pilot.at(-1).task_id, "HumanEval/153");
});

test("extracts the final complete fenced Python block and rejects prose-only output", () => {
  const reply = "draft\n```python\ndef f():\n    return 1\n```\nfix\n```py\ndef f():\n    return 2\n```";
  assert.equal(extractPythonCode(reply), "def f():\n    return 2");
  assert.equal(extractPythonCode("No code here."), null);
  assert.equal(extractPythonCode("```text\nhello\n```"), null);
});

test("candidate diff is a valid new-file shape containing every code line", () => {
  const diff = buildCandidateDiff("def f():\n    return 2");
  assert.match(diff, /^diff --git a\/solution\.py b\/solution\.py\nnew file mode 100644/);
  assert.match(diff, /@@ -0,0 \+1,2 @@\n\+def f\(\):\n\+    return 2$/);
});

test("cost fallback uses provider rates when usage.cost is absent", () => {
  assert.equal(estimateSolverCost({ cost: 0.123 }), 0.123);
  const cost = estimateSolverCost({
    prompt_tokens: 1000,
    completion_tokens: 1000,
    prompt_tokens_details: { cached_tokens: 200 },
  });
  assert.ok(Math.abs(cost - (800 * 0.034 + 200 * 0.009 + 1000 * 0.46) / 1_000_000) < 1e-12);
});

test("budget fails closed when either hard cap is reached", () => {
  const budget = new Budget({ maxTokens: 100, maxUsd: 1 });
  budget.add(50, 0.25);
  budget.assertAvailable();
  budget.add(50, 0);
  assert.throws(() => budget.assertAvailable(), BudgetExceededError);
  const usd = new Budget({ maxTokens: 1000, maxUsd: 0.01 });
  usd.add(1, 0.02);
  assert.throws(() => usd.assertAvailable(), BudgetExceededError);
});

test("compiled independent hidden-test grader passes the official canonical solution", async () => {
  const { rows } = loadDataset(path.join(root, DATASET.file));
  const task = rows[0];
  const passing = task.prompt + task.canonical_solution;
  const pass = await gradeCandidate(task, passing);
  assert.equal(pass.passed, true, pass.stderr);
  const broken = "from typing import List\n\ndef has_close_elements(numbers: List[float], threshold: float) -> bool:\n    return False\n";
  const fail = await gradeCandidate(task, broken);
  assert.equal(fail.passed, false);
  assert.match(fail.stderr, /AssertionError/);
});

test("Wilson interval and exact McNemar calculations are deterministic", () => {
  const interval = wilsonInterval(40, 50);
  assert.ok(interval.lower > 0.66 && interval.lower < 0.68);
  assert.ok(interval.upper > 0.88 && interval.upper < 0.89);
  assert.equal(mcnemarExact(0, 0), 1);
  assert.ok(Math.abs(mcnemarExact(0, 5) - 0.0625) < 1e-12);
  assert.ok(Math.abs(mcnemarExact(1, 5) - 0.21875) < 1e-12);
});

test("judge compaction keeps actionable scores and drops bulky provider noise", () => {
  const compact = compactJudgeResult({
    action: "review",
    composite: 1.35,
    safe_to_apply: 0.61,
    reason_codes: ["composite_below_floor"],
    limiting_rubrics: ["correctness"],
    scores: {
      correctness: { score: 1, confidence: 0.9, probabilities: { "0": 0.05, "1": 0.9, "2": 0.05 } },
      spec_match: { score: 1.5, confidence: 0.8 },
      test_gap: { score: 2, confidence: 0.7 },
      blast_radius: { score: 0, confidence: 0.99 },
    },
    usage: { input_tokens: 1234, output_tokens: 0 },
    provider: "OpenRouter",
  });
  assert.equal(compact.action, "review");
  assert.equal(compact.scores.correctness.score, 1);
  assert.equal(compact.scores.correctness.probabilities, undefined);
  assert.equal(compact.usage, undefined);
});

function fakeTrace(index, baselinePass, treatmentPass, treatmentReview = "auto") {
  const mk = (pass, arm) => ({
    arm,
    status: "completed",
    task_id: `HumanEval/${index}`,
    pass,
    submitted_code: true,
    false_completion: !pass,
    judge_auto_false_pass: arm === "treatment" && treatmentReview === "auto" && !pass,
    final_review: arm === "treatment" ? { action: treatmentReview } : null,
    attempts: [{ response: { finish_reason: "stop" }, code: "def f(): pass" }],
    usage: {
      solver: {
        calls: 2,
        prompt_tokens: 100,
        completion_tokens: 50,
        total_tokens: 150,
        cached_prompt_tokens: 0,
        reasoning_tokens: 20,
        cost_usd: 0.0001,
        duration_ms: 1000,
      },
      judge: {
        calls: arm === "treatment" ? 2 : 0,
        input_tokens: arm === "treatment" ? 2000 : 0,
        output_tokens: 0,
        total_tokens: arm === "treatment" ? 2000 : 0,
        estimated_cost_usd: arm === "treatment" ? 0.0001 : 0,
        duration_ms: arm === "treatment" ? 1000 : 0,
      },
      grading: { calls: 2, duration_ms: 10 },
      total_tokens: arm === "treatment" ? 2150 : 150,
      estimated_total_cost_usd: arm === "treatment" ? 0.0002 : 0.0001,
    },
    duration_ms: arm === "treatment" ? 3000 : 1500,
  });
  return {
    task_id: `HumanEval/${index}`,
    task_index: index,
    status: "completed",
    arms: { baseline: mk(baselinePass, "baseline"), treatment: mk(treatmentPass, "treatment", treatmentReview) },
  };
}

test("paired summary reports absolute rates, failure reduction, uncertainty, and tradeoffs", () => {
  const traces = [
    fakeTrace(0, false, true, "review"),
    fakeTrace(1, false, true, "review"),
    fakeTrace(2, false, true, "review"),
    fakeTrace(3, true, false, "review"),
    fakeTrace(4, true, true, "auto"),
  ];
  const summary = summarize({
    traces,
    plannedTasks: 5,
    config: { model: "test/model", judgeModel: "test/judge", maxSolverCalls: 2, maxTokensPerCall: 100, temperature: 0, budgetTokens: 1000, budgetUsd: 1, outDir: "out" },
    startedAt: "a",
    finishedAt: "b",
  });
  assert.equal(summary.outcome.baseline_passes, 2);
  assert.equal(summary.outcome.treatment_passes, 4);
  assert.ok(Math.abs(summary.outcome.relative_failure_reduction - 2 / 3) < 1e-12);
  assert.equal(summary.outcome.failure_count_ratio_baseline_over_treatment, 3);
  assert.deepEqual(summary.outcome.paired_table, { both_pass: 1, baseline_only_pass: 1, treatment_only_pass: 3, both_fail: 0 });
  assert.equal(summary.outcome.exact_mcnemar_two_sided_p, 0.625);
  assert.equal(summary.arms.treatment.total_tokens, 5 * 2150);
  assert.ok(summary.outcome.paired_bootstrap_95.riskDifference.lower <= 0.4);
  const report = renderReport(summary);
  assert.match(report, /40\.0%.*80\.0%/s);
  assert.match(report, /Relative failure reduction: \*\*66\.7%\*\*/);
  assert.match(report, /too small to support a release-wide multiplier claim/);
});

test("summary does not invent a multiplier when baseline has zero failures", () => {
  const summary = summarize({
    traces: [fakeTrace(0, true, true), fakeTrace(1, true, true)],
    plannedTasks: 2,
    config: { model: "m", judgeModel: "j", maxSolverCalls: 2, maxTokensPerCall: 100, temperature: 0, budgetTokens: 1000, budgetUsd: 1, outDir: "out" },
    startedAt: "a",
    finishedAt: "b",
  });
  assert.equal(summary.outcome.relative_failure_reduction, null);
  assert.equal(summary.outcome.failure_count_ratio_baseline_over_treatment, null);
  assert.match(renderReport(summary), /zero failures, so relative failure reduction and failure multipliers are unmeasurable/);
});

test("bootstrap is deterministic for the same pairs and seed", () => {
  const pairs = Array.from({ length: 20 }, (_, i) => ({ baseline: i % 4 !== 0, treatment: i % 5 !== 0 }));
  const a = bootstrapPaired(pairs, { samples: 500, seed: 123 });
  const b = bootstrapPaired(pairs, { samples: 500, seed: 123 });
  assert.deepEqual(a, b);
});

test("CLI parsing validates conflicts and accepts the documented budget flags", () => {
  const parsed = parseArgs(["--pilot", "16", "--budget-tokens", "2000000", "--budget-usd", "1.5", "--concurrency", "3"]);
  assert.equal(parsed.pilot, 16);
  assert.equal(parsed.budgetTokens, 2_000_000);
  assert.equal(parsed.budgetUsd, 1.5);
  assert.equal(parsed.concurrency, 3);
  assert.throws(() => parseArgs(["--pilot", "2", "--limit", "2"]), /either --pilot or --limit/);
  assert.throws(() => parseArgs(["--arm", "other"]), /--arm must be/);
});
