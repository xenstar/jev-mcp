import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLASS_EVAL,
  EXCLUDED_TASKS,
  VALID_TASK_COUNT,
  gradeCandidate,
  loadDataset,
  parseArgs,
  renderReport,
  resolveBaselineReference,
  selectTasks,
  summarize,
  userTaskPrompt,
} from "../bench/outcome-classeval.mjs";
import { extractPythonCode } from "../bench/outcome.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const datasetPath = path.join(root, CLASS_EVAL.file);

test("pinned ClassEval dataset has the expected hash, 100 tasks, and 97 valid tasks", () => {
  const dataset = loadDataset(datasetPath);
  assert.equal(dataset.sha256, CLASS_EVAL.sha256);
  assert.equal(dataset.rows.length, 100);
  assert.equal(dataset.rows[0].task_id, "ClassEval_0");
  assert.equal(dataset.rows[0].class_name, "AccessGatewayFilter");
  assert.equal(VALID_TASK_COUNT, 97);
  assert.equal(Object.keys(EXCLUDED_TASKS).length, 3);
  const selected = selectTasks(dataset.rows);
  assert.equal(selected.length, 97);
  for (const id of Object.keys(EXCLUDED_TASKS)) {
    assert.equal(selected.some((task) => task.task_id === id), false);
  }
});

test("ClassEval pilot selection is deterministic and distinct across valid tasks", () => {
  const { rows } = loadDataset(datasetPath);
  const pilot = selectTasks(rows, { pilot: 16 });
  assert.equal(pilot.length, 16);
  assert.equal(new Set(pilot.map((task) => task.task_id)).size, 16);
  assert.equal(pilot[0].task_id, "ClassEval_0");
});

test("class prompt includes the class name, skeleton, and complete-implementation instruction", () => {
  const { rows } = loadDataset(datasetPath);
  const task = rows[0];
  const prompt = userTaskPrompt(task);
  assert.match(prompt, /Please complete the class AccessGatewayFilter/);
  assert.match(prompt, /def filter\(self, request\):/);
  assert.match(prompt, /Return the complete class implementation/);
});

test("extracts the final complete fenced class implementation", () => {
  const reply = "draft\n```python\nclass A:\n    def f(self):\n        return 1\n```\nfix\n```py\nclass A:\n    def f(self):\n        return 2\n```";
  assert.match(extractPythonCode(reply), /return 2/);
  assert.equal(extractPythonCode("No code here."), null);
});

test("isolated ClassEval grader passes the official reference solution and rejects a broken class", async () => {
  const { rows } = loadDataset(datasetPath);
  const task = rows[0];
  const pass = await gradeCandidate(task, task.solution_code);
  assert.equal(pass.passed, true, JSON.stringify(pass).slice(0, 600));
  assert.ok(pass.tests_run > 0);
  const broken = `class ${task.class_name}:\n    def __init__(self):\n        pass\n`;
  const fail = await gradeCandidate(task, broken);
  assert.equal(fail.passed, false);
});

test("parseArgs defaults to single-arm treatment and rejects the old dual-arm value", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.arm, "treatment");
  assert.equal(defaults.baseline, null);
  assert.equal(defaults.baselinePasses, null);
  assert.throws(() => parseArgs(["--arm", "both"]), /baseline or treatment/);
  const parsed = parseArgs(["--arm", "baseline", "--baseline", "ref.json", "--pilot", "8"]);
  assert.equal(parsed.arm, "baseline");
  assert.match(parsed.baseline, /ref\.json$/);
  assert.equal(parsed.pilot, 8);
  const supplied = parseArgs([
    "--baseline-passes",
    "40",
    "--baseline-n",
    "100",
    "--baseline-source",
    "published score",
  ]);
  assert.equal(supplied.baselinePasses, 40);
  assert.equal(supplied.baselineN, 100);
  assert.equal(supplied.baselineSource, "published score");
});

test("resolves a known baseline score without a paired run", () => {
  const supplied = resolveBaselineReference({ passes: 40, n: 100, source: "published score" });
  assert.equal(supplied.passes, 40);
  assert.equal(supplied.n, 100);
  assert.equal(supplied.pass_rate, 0.4);
  assert.equal(supplied.source, "published score");
  assert.throws(() => resolveBaselineReference({ passes: 40 }), /Both --baseline-passes and --baseline-n/);
  assert.throws(() => resolveBaselineReference({ passes: 101, n: 100 }), /between 0 and --baseline-n/);
  assert.throws(
    () => resolveBaselineReference({ baseline: "summary.json", passes: 40, n: 100 }),
    /not both/,
  );
});

test("summary compares treatment against a fixed baseline reference without a paired run", () => {
  const traces = [0, 1].map((index) => ({
    task_id: `ClassEval_${index + 1}`,
    status: "completed",
    result: {
      pass: true,
      false_completion: false,
      judge_auto_false_pass: false,
      duration_ms: 1000 + index * 100,
      final_review: { action: "review" },
      usage: {
        total_tokens: 500,
        estimated_total_cost_usd: 0.001,
        solver: { calls: 2, prompt_tokens: 300, completion_tokens: 100, total_tokens: 400, cost_usd: 0.0009, duration_ms: 900 },
        judge: { calls: 1, input_tokens: 80, output_tokens: 20, total_tokens: 100, estimated_cost_usd: 0.00005, duration_ms: 100 },
        grading: { calls: 2, duration_ms: 50 },
      },
    },
  }));
  const summary = summarize({
    traces,
    plannedTasks: 2,
    config: { arm: "treatment", graded_set_size: 2, model: "deepseek/deepseek-v4.1-flash-1214", judge_model: "jev-1.16.0", max_tokens_per_call: 8192, max_solver_calls: 2, temperature: 0, outDir: "x" },
    baselineRef: { n: 2, passes: 0, pass_rate: 0, source: "baseline.json" },
  });
  assert.equal(summary.status, "complete");
  assert.equal(summary.outcome.pass_rate, 1);
  assert.equal(summary.outcome.reference.pass_rate, 0);
  assert.equal(summary.outcome.comparison.absolute_pass_rate_difference, 1);
  assert.equal(summary.budget.counted_total_tokens, 1000);
  assert.equal(summary.outcome.judge_actions.review, 2);
  assert.equal(summary.coverage.excluded_tasks, EXCLUDED_TASKS);
  const report = renderReport({
    ...summary,
    latency_ms: { mean: 38342.47, median: 32700.38, p95: 82681.18 },
  });
  assert.match(report, /Difference \(run − baseline\)/);
  assert.match(report, /Mean \/ median \/ p95 task time: 38\.34 s \/ 32\.70 s \/ 82\.68 s/);
});
