// Single-arm ClassEval outcome benchmark for Second Judge.
//
// ClassEval is a public 100-task class-level Python benchmark (FudanSELab).
// Each task asks the solver to implement an entire class from its skeleton and
// docstrings, and the official unittest suites grade every method.
//
// The default mode runs only the Second Judge treatment arm. Compare it against
// a known baseline score with `--baseline-passes N --baseline-n M`, or against
// a one-time baseline summary produced with `--arm baseline` using
// `--baseline <baseline summary.json>`. No paired baseline run is required when
// the baseline score is already known.
//
// Usage:
//   npm run build
//   node --use-system-ca bench/outcome-classeval.mjs --arm baseline --out bench/results/classeval-baseline
//   node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline bench/results/classeval-baseline/summary.json --out bench/results/classeval-treatment
//   node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline-passes 40 --baseline-n 100 --baseline-source "published score" --out bench/results/classeval-treatment
//   node --use-system-ca bench/outcome-classeval.mjs --pilot 16 --out bench/results/classeval-pilot
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  Budget,
  BudgetExceededError,
  buildCandidateDiff,
  callSolver,
  compactJudgeResult,
  connectJudge,
  estimateSolverCost,
  extractPythonCode,
  queryKeyUsage,
  round,
  taskFilePath,
  wilsonInterval,
} from "./outcome.mjs";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "dist", "index.js");

export const CLASS_EVAL = Object.freeze({
  repo: "https://github.com/FudanSELab/ClassEval",
  commit: "e22643b9f1c9df889886e38b47d54d845d9b4658",
  file: "bench/datasets/ClassEval-e22643b9f1c9df889886e38b47d54d845d9b4658.json",
  license: "bench/datasets/ClassEval-LICENSE.txt",
  sha256: "50a1ac0e4d0c238573c10c0ab11feae00b14a80ae9e4c9cc28148707ecf0b6a2",
  tasks: 100,
});

// Reference solutions for these three tasks fail under the official tests on
// this environment for reasons unrelated to the solver. They are excluded from
// the graded set (97 valid tasks) rather than silently counted as failures.
export const EXCLUDED_TASKS = Object.freeze({
  ClassEval_17:
    "CalendarUtil: official test dates are fixed in 2024 and are no longer upcoming, so the reference solution fails after 2024.",
  ClassEval_31:
    "DataStatistics4: official test asserts exact float equality that differs by platform (0.9819805060619655 vs 0.9819805060619659).",
  ClassEval_48:
    "IpUtil: official test hardcodes the benchmark author's machine hostname (LAPTOP-2CS86KUM).",
});

export const VALID_TASK_COUNT = CLASS_EVAL.tasks - Object.keys(EXCLUDED_TASKS).length;

export const DEFAULTS = Object.freeze({
  model: "deepseek/deepseek-v4.1-flash-1214",
  judgeModel: "jev-1.16.0",
  maxSolverCalls: 2,
  maxTokensPerCall: 8192,
  temperature: 0,
  seedBase: 9100,
  concurrency: 4,
  budgetTokens: 2_500_000,
  budgetUsd: 2,
  gradeTimeoutMs: 20_000,
  requestTimeoutMs: 180_000,
  promptVersion: "classeval-outcome-v1",
});

const JUDGE_FALLBACK_USD_PER_CALL = 0.00005;

export const CLASS_SYSTEM_PROMPT =
  "You are an expert Python programmer. Complete the requested class carefully, covering every method and edge case described in the docstrings and examples. " +
  "Return only one complete Python code block fenced with ```python and ```. " +
  "Include all needed imports and the full class implementation. Do not include explanations outside the code block.";

export const SELF_REVIEW_PROMPT =
  "Review your previous solution carefully for logic errors, off-by-one errors, missing methods, incorrect return values, and adherence to every docstring and example. " +
  "Return the complete final Python class implementation, improving it if needed.";

export const JUDGE_FEEDBACK_PREFIX =
  "Second Judge reviewed your proposed implementation in a separate MCP call. Its result is:\n";

export const JUDGE_FEEDBACK_SUFFIX =
  "\n\nUse this feedback to correct any concrete correctness or specification issues. " +
  "If it identifies no defect, keep the implementation unchanged. " +
  "Return only the complete final Python class implementation in one ```python code block.";

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function writeJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
}

export function loadDataset(datasetPath = path.join(root, CLASS_EVAL.file), verify = true) {
  const raw = fs.readFileSync(datasetPath);
  const digest = crypto.createHash("sha256").update(raw).digest("hex");
  if (verify && digest !== CLASS_EVAL.sha256) {
    throw new Error(`Dataset SHA-256 mismatch: got ${digest}, expected ${CLASS_EVAL.sha256}`);
  }
  const rows = JSON.parse(raw.toString("utf8"));
  if (!Array.isArray(rows) || rows.length !== CLASS_EVAL.tasks) {
    throw new Error(`Expected ${CLASS_EVAL.tasks} ClassEval tasks, got ${Array.isArray(rows) ? rows.length : typeof rows}`);
  }
  for (const [index, row] of rows.entries()) {
    for (const key of ["task_id", "class_name", "skeleton", "test", "solution_code"]) {
      if (typeof row[key] !== "string" || row[key].length === 0) {
        throw new Error(`Dataset row ${index} is missing ${key}`);
      }
    }
    if (!Array.isArray(row.import_statement) || !Array.isArray(row.test_classes) || row.test_classes.length === 0) {
      throw new Error(`Dataset row ${index} has invalid import_statement or test_classes`);
    }
  }
  return { rows, sha256: digest, bytes: raw.length };
}

export function selectTasks(rows, { pilot = 0, limit = 0 } = {}) {
  const valid = rows.filter((row) => !(row.task_id in EXCLUDED_TASKS));
  if (pilot > 0) {
    if (pilot > valid.length) throw new Error(`--pilot ${pilot} exceeds ${valid.length} valid tasks`);
    if (pilot === valid.length) return valid.slice();
    return Array.from({ length: pilot }, (_, i) => valid[Math.floor((i * valid.length) / pilot)]);
  }
  if (limit > 0) {
    if (limit > valid.length) throw new Error(`--limit ${limit} exceeds ${valid.length} valid tasks`);
    return valid.slice(0, limit);
  }
  return valid.slice();
}

export function userTaskPrompt(task) {
  return (
    `Please complete the class ${task.class_name} in the following code.\n\n` +
    "```python\n" +
    `${task.skeleton}\n` +
    "```\n\n" +
    "Implement every method shown in the skeleton, following the docstrings and example calls. " +
    "Return the complete class implementation in one ```python code block."
  );
}

export function initialMessages(task) {
  return [
    { role: "system", content: CLASS_SYSTEM_PROMPT },
    { role: "user", content: userTaskPrompt(task) },
  ];
}

export function judgeFeedbackMessage(summary) {
  return `${JUDGE_FEEDBACK_PREFIX}${JSON.stringify(summary)}${JUDGE_FEEDBACK_SUFFIX}`;
}

export function withImports(task, code) {
  return `${task.import_statement.join("\n")}\n\n${code}`;
}

const GRADER_SOURCE = String.raw`import io
import json
import os
import sys
import traceback
import unittest

MARKER = "SJ_RESULT:"


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    task_path, code_path = sys.argv[1], sys.argv[2]
    task = json.loads(open(task_path, encoding="utf-8").read())
    candidate = open(code_path, encoding="utf-8").read()
    imports = "\n".join(task["import_statement"])
    body = task["test"]
    namespace = {"__name__": "__candidate__", "__file__": os.path.join(here, "candidate.py")}
    try:
        exec(compile(imports + "\n\n" + candidate + "\n\n" + body, os.path.join(here, "candidate.py"), "exec"), namespace)
    except BaseException:
        print(MARKER + json.dumps({"passed": False, "phase": "exec", "error": traceback.format_exc()[-1500:]}))
        return
    loader = unittest.TestLoader()
    tests_run = errors = failures = 0
    details = {}
    for raw_name in task["test_classes"]:
        name = raw_name.strip()
        test_class = namespace.get(name)
        if test_class is None:
            details[name] = {"missing": True}
            continue
        suite = loader.loadTestsFromTestCase(test_class)
        stream = io.StringIO()
        result = unittest.TextTestRunner(stream=stream, verbosity=0).run(suite)
        tests_run += result.testsRun
        errors += len(result.errors)
        failures += len(result.failures)
        details[name] = {
            "testsRun": result.testsRun,
            "errors": len(result.errors),
            "failures": len(result.failures),
        }
        if result.failures or result.errors:
            details[name]["messages"] = [str(text)[-300:] for _, text in (result.failures + result.errors)[:1]]
    passed = tests_run > 0 and errors == 0 and failures == 0 and not any(d.get("missing") for d in details.values())
    print(
        MARKER
        + json.dumps(
            {
                "passed": passed,
                "phase": "unittest",
                "testsRun": tests_run,
                "errors": errors,
                "failures": failures,
                "details": details,
            }
        )
    )


if __name__ == "__main__":
    main()
`;

async function runGraderOnce(task, code, { python = "python", timeoutMs = DEFAULTS.gradeTimeoutMs } = {}) {
  const tmpRoot = path.resolve(os.tmpdir());
  const tmpDir = fs.mkdtempSync(path.join(tmpRoot, "sj-classeval-"));
  const candidatePath = path.join(tmpDir, "candidate.py");
  const taskPath = path.join(tmpDir, "task.json");
  const graderPath = path.join(tmpDir, "grader.py");
  fs.writeFileSync(
    taskPath,
    JSON.stringify({ import_statement: task.import_statement, test: task.test, test_classes: task.test_classes }),
    "utf8",
  );
  fs.writeFileSync(candidatePath, code, "utf8");
  fs.writeFileSync(graderPath, GRADER_SOURCE, "utf8");
  const safeEnv = {
    PATH: process.env.PATH ?? "",
    SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "",
    TEMP: tmpDir,
    TMP: tmpDir,
    PYTHONIOENCODING: "utf-8",
    PYTHONHASHSEED: "0",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  const started = performance.now();
  try {
    const result = await execFileAsync(python, ["-I", graderPath, taskPath, candidatePath], {
      cwd: tmpDir,
      env: safeEnv,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    const line = String(result.stdout ?? "")
      .split(/\r?\n/)
      .reverse()
      .find((entry) => entry.startsWith("SJ_RESULT:"));
    if (!line) {
      return {
        passed: false,
        exit_code: 0,
        timed_out: false,
        duration_ms: round(performance.now() - started, 2),
        error: `Grader returned no result line: ${String(result.stdout ?? "").slice(-400)}`,
      };
    }
    const parsed = JSON.parse(line.slice("SJ_RESULT:".length));
    return {
      passed: parsed.passed === true,
      exit_code: 0,
      timed_out: false,
      duration_ms: round(performance.now() - started, 2),
      phase: parsed.phase ?? null,
      tests_run: parsed.testsRun ?? 0,
      errors: parsed.errors ?? null,
      failures: parsed.failures ?? null,
      details: parsed.details ?? null,
      error: parsed.error ?? null,
    };
  } catch (error) {
    const stdout = String(error.stdout ?? "");
    const line = stdout
      .split(/\r?\n/)
      .reverse()
      .find((entry) => entry.startsWith("SJ_RESULT:"));
    if (line) {
      try {
        const parsed = JSON.parse(line.slice("SJ_RESULT:".length));
        return {
          passed: parsed.passed === true,
          exit_code: 0,
          timed_out: false,
          duration_ms: round(performance.now() - started, 2),
          phase: parsed.phase ?? null,
          tests_run: parsed.testsRun ?? 0,
          errors: parsed.errors ?? null,
          failures: parsed.failures ?? null,
          details: parsed.details ?? null,
          error: parsed.error ?? null,
        };
      } catch {}
    }
    return {
      passed: false,
      exit_code: typeof error.code === "number" ? error.code : null,
      timed_out: Boolean(error.killed || error.signal === "SIGKILL"),
      duration_ms: round(performance.now() - started, 2),
      stdout: String(error.stdout ?? "").slice(-4000),
      stderr: String(error.stderr ?? error.message ?? "").slice(-4000),
    };
  } finally {
    const resolved = path.resolve(tmpDir);
    if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("sj-classeval-")) {
      throw new Error(`Refusing to remove unexpected temp path: ${resolved}`);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

export async function gradeCandidate(task, code, options = {}) {
  if (typeof code !== "string" || !code.trim()) {
    return { passed: false, exit_code: null, timed_out: false, duration_ms: 0, error: "No extracted Python code" };
  }
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = await runGraderOnce(task, withImports(task, code), options);
    const cleanupRace = /spawn|UNKNOWN|EACCES|EBUSY|Access is denied/i.test(String(last.stderr ?? "")) && last.exit_code === null;
    if (!cleanupRace || attempt === 3) return last;
    await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
  }
  return last;
}

async function callClassJudge(judgeClient, task, code) {
  const started = performance.now();
  const result = await judgeClient.client.callTool({
    name: "secondjudge_review",
    arguments: {
      request: userTaskPrompt(task),
      diff: buildCandidateDiff(code, `${task.class_name}.py`),
    },
  });
  const text = result?.content?.find((entry) => entry.type === "text")?.text;
  if (result?.isError || !text) throw new Error(`secondjudge_review failed: ${text ?? "no text result"}`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`secondjudge_review returned non-JSON text: ${text.slice(0, 300)}`);
  }
  if (!["auto", "review", "escalate"].includes(payload?.action)) {
    throw new Error(`secondjudge_review returned an unexpected action: ${payload?.action}`);
  }
  const usage = payload.usage ?? {};
  const inputTokens = Number(usage.input_tokens) || 0;
  const outputTokens = Number(usage.output_tokens) || 0;
  return {
    payload,
    summary: compactJudgeResult(payload),
    usage: { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens },
    duration_ms: round(performance.now() - started, 2),
    model: payload.model ?? null,
    provider: payload.provider ?? null,
  };
}

function emptyUsage() {
  return {
    solver: {
      calls: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      cached_prompt_tokens: 0,
      reasoning_tokens: 0,
      cost_usd: 0,
      duration_ms: 0,
    },
    judge: {
      calls: 0,
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      estimated_cost_usd: 0,
      duration_ms: 0,
    },
    grading: { calls: 0, duration_ms: 0 },
  };
}

function addSolverUsage(usage, response) {
  const u = response.usage ?? {};
  const prompt = Number(u.prompt_tokens) || 0;
  const completion = Number(u.completion_tokens) || 0;
  const total = Number(u.total_tokens) || prompt + completion;
  const cost = estimateSolverCost(u) ?? 0;
  usage.solver.calls += 1;
  usage.solver.prompt_tokens += prompt;
  usage.solver.completion_tokens += completion;
  usage.solver.total_tokens += total;
  usage.solver.cached_prompt_tokens += Number(u.prompt_tokens_details?.cached_tokens) || 0;
  usage.solver.reasoning_tokens += Number(u.completion_tokens_details?.reasoning_tokens) || 0;
  usage.solver.cost_usd += cost;
  usage.solver.duration_ms += response.duration_ms || 0;
  return { total, cost };
}

function addJudgeUsage(usage, review) {
  const u = review.usage;
  const cost = JUDGE_FALLBACK_USD_PER_CALL;
  usage.judge.calls += 1;
  usage.judge.input_tokens += u.input_tokens;
  usage.judge.output_tokens += u.output_tokens;
  usage.judge.total_tokens += u.total_tokens;
  usage.judge.estimated_cost_usd += cost;
  usage.judge.duration_ms += review.duration_ms || 0;
  return { total: u.total_tokens, cost };
}

function finalizeUsage(usage) {
  usage.judge.estimated_cost_usd = round(usage.judge.estimated_cost_usd, 8);
  usage.solver.cost_usd = round(usage.solver.cost_usd, 8);
  usage.total_tokens = usage.solver.total_tokens + usage.judge.total_tokens;
  usage.estimated_total_cost_usd = round(usage.solver.cost_usd + usage.judge.estimated_cost_usd, 8);
  for (const section of ["solver", "judge", "grading"]) {
    if (Number.isFinite(usage[section].duration_ms)) usage[section].duration_ms = round(usage[section].duration_ms, 2);
  }
  return usage;
}

export async function runArm({ task, taskIndex, arm, opts, apiKey, judgeClient = null, budget }) {
  const usage = emptyUsage();
  const started = performance.now();
  let conversation = initialMessages(task);
  const attempts = [];

  for (let attemptNo = 1; attemptNo <= opts.maxSolverCalls; attemptNo++) {
    budget.assertAvailable(`${arm} solver call ${attemptNo} for ${task.task_id}`);
    const requestMessages = conversation.map((message) => ({ role: message.role, content: message.content }));
    const response = await callSolver({
      apiKey,
      model: opts.model,
      messages: requestMessages,
      seed: opts.seedBase + taskIndex * 10 + attemptNo,
      maxTokens: opts.maxTokensPerCall,
      temperature: opts.temperature,
      timeoutMs: opts.requestTimeoutMs,
    });
    const added = addSolverUsage(usage, response);
    budget.add(added.total, added.cost);

    const code = extractPythonCode(response.content);
    const attemptRecord = {
      attempt: attemptNo,
      request_messages: requestMessages,
      response: {
        id: response.id,
        requested_model: response.requested_model,
        model: response.model,
        provider: response.provider,
        finish_reason: response.finish_reason,
        content: response.content,
        reasoning: response.reasoning,
        usage: response.usage,
        duration_ms: response.duration_ms,
        http_attempts: response.http_attempts,
      },
      code,
      grade: null,
      review: null,
    };
    if (code) {
      attemptRecord.grade = await gradeCandidate(task, code, { python: opts.python, timeoutMs: opts.gradeTimeoutMs });
      usage.grading.calls += 1;
      usage.grading.duration_ms += attemptRecord.grade.duration_ms || 0;
    }

    let reviewSummary = null;
    if (arm === "treatment") {
      if (attemptRecord.code) {
        budget.assertAvailable(`Second Judge review ${attemptNo} for ${task.task_id}`);
        let review;
        let lastError;
        for (let reviewTry = 1; reviewTry <= 3; reviewTry++) {
          try {
            review = await callClassJudge(judgeClient, task, attemptRecord.code);
            break;
          } catch (error) {
            lastError = error;
            if (reviewTry === 3) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * reviewTry));
          }
        }
        if (!review) throw lastError ?? new Error("secondjudge_review failed");
        const judgeAdded = addJudgeUsage(usage, review);
        budget.add(judgeAdded.total, judgeAdded.cost);
        attemptRecord.review = {
          model: review.model,
          provider: review.provider,
          duration_ms: review.duration_ms,
          usage: review.usage,
          summary: review.summary,
          payload: review.payload,
        };
        reviewSummary = review.summary;
      } else {
        reviewSummary = {
          action: "review",
          reason_codes: ["no_extractable_python_code"],
          note: "No MCP review call was made because the solver response had no extractable Python code.",
        };
      }
    }

    attempts.push(attemptRecord);
    if (attemptNo < opts.maxSolverCalls) {
      conversation = [
        ...conversation,
        { role: "assistant", content: attemptRecord.response.content || "" },
        { role: "user", content: arm === "treatment" ? judgeFeedbackMessage(reviewSummary) : SELF_REVIEW_PROMPT },
      ];
    }
  }

  const validAttempts = attempts.filter((attempt) => attempt.code);
  const finalAttempt = validAttempts.length ? validAttempts[validAttempts.length - 1] : null;
  const pass = finalAttempt?.grade?.passed === true;
  const finalReview = finalAttempt?.review?.summary ?? null;
  return {
    arm,
    status: "completed",
    task_id: task.task_id,
    class_name: task.class_name,
    pass,
    submitted_code: Boolean(finalAttempt),
    final_attempt: finalAttempt?.attempt ?? null,
    final_grade: finalAttempt?.grade ?? null,
    final_review: finalReview,
    false_completion: Boolean(finalAttempt) && !pass,
    judge_auto_false_pass: arm === "treatment" && finalReview?.action === "auto" && !pass,
    attempts,
    usage: finalizeUsage(usage),
    duration_ms: round(performance.now() - started, 2),
  };
}

export async function runTask({ task, taskIndex, opts, apiKey, judgeClient, budget }) {
  const result = await runArm({
    task,
    taskIndex,
    arm: opts.arm,
    opts,
    apiKey,
    judgeClient,
    budget,
  });
  return { task_id: task.task_id, class_name: task.class_name, task_index: taskIndex, status: "completed", result };
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  return sorted[base];
}

export function summarize({ traces, plannedTasks, config, baselineRef = null, startedAt, finishedAt }) {
  const completed = traces.filter((trace) => trace?.status === "completed" && trace.result);
  const results = completed.map((trace) => trace.result);
  const n = results.length;
  const passes = results.filter((result) => result.pass).length;
  const passRate = n ? passes / n : 0;
  const wilson = wilsonInterval(passes, n);
  const durations = results.map((result) => result.duration_ms || 0).sort((a, b) => a - b);
  const usage = emptyUsage();
  const judgeActions = { auto: 0, review: 0, escalate: 0 };
  for (const result of results) {
    const u = result.usage ?? {};
    usage.solver.calls += u.solver?.calls ?? 0;
    usage.solver.prompt_tokens += u.solver?.prompt_tokens ?? 0;
    usage.solver.completion_tokens += u.solver?.completion_tokens ?? 0;
    usage.solver.total_tokens += u.solver?.total_tokens ?? 0;
    usage.solver.cached_prompt_tokens += u.solver?.cached_prompt_tokens ?? 0;
    usage.solver.reasoning_tokens += u.solver?.reasoning_tokens ?? 0;
    usage.solver.cost_usd += u.solver?.cost_usd ?? 0;
    usage.solver.duration_ms += u.solver?.duration_ms ?? 0;
    usage.judge.calls += u.judge?.calls ?? 0;
    usage.judge.input_tokens += u.judge?.input_tokens ?? 0;
    usage.judge.output_tokens += u.judge?.output_tokens ?? 0;
    usage.judge.total_tokens += u.judge?.total_tokens ?? 0;
    usage.judge.estimated_cost_usd += u.judge?.estimated_cost_usd ?? 0;
    usage.judge.duration_ms += u.judge?.duration_ms ?? 0;
    usage.grading.calls += u.grading?.calls ?? 0;
    usage.grading.duration_ms += u.grading?.duration_ms ?? 0;
    if (result.final_review?.action in judgeActions) judgeActions[result.final_review.action] += 1;
  }
  const totalUsage = finalizeUsage(usage);

  const reference = baselineRef
    ? {
        n: baselineRef.n,
        passes: baselineRef.passes,
        pass_rate: baselineRef.pass_rate,
        failure_rate: 1 - baselineRef.pass_rate,
        source: baselineRef.source ?? null,
      }
    : null;
  const comparison = reference
    ? {
        baseline_pass_rate: reference.pass_rate,
        treatment_pass_rate: passRate,
        absolute_pass_rate_difference: round(passRate - reference.pass_rate, 6),
        baseline_failure_rate: reference.failure_rate,
        treatment_failure_rate: 1 - passRate,
        relative_failure_reduction:
          reference.failure_rate > 0
            ? round((reference.failure_rate - (1 - passRate)) / reference.failure_rate, 6)
            : null,
      }
    : null;

  const errors = traces.filter((trace) => trace?.status === "error").length;
  const skippedBudget = traces.filter((trace) => trace?.status === "skipped_budget").length;
  const status =
    errors || skippedBudget || n !== plannedTasks ? (n === 0 ? "empty" : "incomplete") : "complete";
  return {
    status,
    started_at: startedAt ?? null,
    finished_at: finishedAt ?? null,
    config,
    coverage: {
      planned: plannedTasks,
      completed: n,
      errors,
      skipped_budget: skippedBudget,
      canonical_valid_tasks: config?.graded_set_size ?? VALID_TASK_COUNT,
      excluded_tasks: EXCLUDED_TASKS,
    },
    outcome: {
      arm: config?.arm ?? null,
      n,
      passes,
      failures: n - passes,
      pass_rate: passRate,
      failure_rate: n ? 1 - passRate : 0,
      wilson_95: { lower: wilson.lower, upper: wilson.upper },
      false_completions: results.filter((result) => result.false_completion).length,
      judge_actions: judgeActions,
      judge_auto_false_pass: results.filter((result) => result.judge_auto_false_pass).length,
      reference,
      comparison,
    },
    budget: {
      max_total_tokens: config?.budgetTokens ?? null,
      max_usd_estimate: config?.budgetUsd ?? null,
      counted_total_tokens: totalUsage.total_tokens,
      solver_reported_cost_usd: totalUsage.solver.cost_usd,
      judge_cost_estimate_usd: totalUsage.judge.estimated_cost_usd,
      estimated_total_cost_usd: totalUsage.estimated_total_cost_usd,
      usage: totalUsage,
    },
    latency_ms: {
      mean: durations.length ? round(durations.reduce((a, b) => a + b, 0) / durations.length, 2) : null,
      median: durations.length ? round(quantile(durations, 0.5), 2) : null,
      p95: durations.length ? round(quantile(durations, 0.95), 2) : null,
    },
  };
}

function pct(value, digits = 1) {
  return value === null || value === undefined ? "n/a" : `${(value * 100).toFixed(digits)}%`;
}

function intervalText(interval) {
  return interval ? `${pct(interval.lower)}–${pct(interval.upper)}` : "n/a";
}

function usd(value) {
  return value === null || value === undefined ? "n/a" : `$${Number(value).toFixed(6)}`;
}

export function renderReport(summary) {
  const o = summary.outcome;
  const lines = [];
  lines.push(`# ClassEval outcome benchmark — ${o.arm} arm`);
  lines.push("");
  lines.push(`**Status:** ${summary.status}`);
  lines.push("");
  lines.push("## Result");
  lines.push("");
  lines.push(`- Completed tasks: **${o.n}/${summary.coverage.planned}**`);
  lines.push(`- Hidden-test pass rate: **${o.passes}/${o.n} (${pct(o.pass_rate)})**`);
  lines.push(`- Wilson 95% CI: ${intervalText(o.wilson_95)}`);
  lines.push(`- Failures: ${o.failures}`);
  if (o.arm === "treatment") {
    lines.push(
      `- Judge actions: ${o.judge_actions.auto} auto, ${o.judge_actions.review} review, ${o.judge_actions.escalate} escalate`,
    );
    lines.push(`- Judge auto-approvals that failed hidden tests: ${o.judge_auto_false_pass}`);
  }
  if (o.reference) {
    lines.push(`- Reference baseline score: **${o.reference.passes}/${o.reference.n} (${pct(o.reference.pass_rate)})**`);
    if (o.reference.source) lines.push(`- Reference baseline source: ${o.reference.source}`);
    lines.push(`- Difference (run − baseline): **${o.comparison.absolute_pass_rate_difference >= 0 ? "+" : ""}${(o.comparison.absolute_pass_rate_difference * 100).toFixed(1)} percentage points**`);
    lines.push(
      `- Relative failure reduction vs reference: **${o.comparison.relative_failure_reduction === null ? "n/a" : pct(o.comparison.relative_failure_reduction)}**`,
    );
  }
  lines.push("");
  lines.push("## Setup");
  lines.push("");
  lines.push(`- Dataset: ClassEval (${CLASS_EVAL.repo}) pinned at \`${CLASS_EVAL.commit}\`, ${summary.coverage.canonical_valid_tasks} valid tasks out of ${CLASS_EVAL.tasks}.`);
  lines.push(`- Solver: \`${summary.config.model}\`, temperature ${summary.config.temperature}, max ${summary.config.max_tokens_per_call.toLocaleString("en-US")} tokens per call, up to ${summary.config.max_solver_calls} solver calls.`);
  if (o.arm === "treatment") {
    lines.push(`- Judge: \`${summary.config.judge_model}\` through the compiled Second Judge MCP server (\`secondjudge_review\`).`);
  }
  lines.push("- Grading: official ClassEval unittest suites in an isolated Python subprocess with a minimal environment and timeout.");
  lines.push("- Excluded tasks (environment-dependent official tests, reference solution fails):");
  for (const [id, reason] of Object.entries(EXCLUDED_TASKS)) lines.push(`  - \`${id}\`: ${reason}`);
  lines.push("");
  lines.push("## Cost and latency");
  lines.push("");
  lines.push(`- Counted tokens: ${summary.budget.counted_total_tokens.toLocaleString("en-US")}`);
  lines.push(`- Solver-reported cost: ${usd(summary.budget.solver_reported_cost_usd)}; judge estimate: ${usd(summary.budget.judge_cost_estimate_usd)}; total estimate: ${usd(summary.budget.estimated_total_cost_usd)}`);
  const seconds = (ms) => (ms === null || ms === undefined ? "n/a" : `${(ms / 1000).toFixed(2)} s`);
  lines.push(`- Mean / median / p95 task time: ${seconds(summary.latency_ms.mean)} / ${seconds(summary.latency_ms.median)} / ${seconds(summary.latency_ms.p95)}`);
  lines.push("");
  lines.push("## Reproduction");
  lines.push("");
  lines.push("```bash");
  lines.push("npm run build");
  lines.push("# Use an existing published baseline score (no paired baseline run):");
  lines.push('node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline-passes 40 --baseline-n 100 --baseline-source "published score" --out bench/results/classeval-treatment');
  lines.push("# Or create a baseline reference once, then reuse its summary.json:");
  lines.push("node --use-system-ca bench/outcome-classeval.mjs --arm baseline --out bench/results/classeval-baseline");
  lines.push("node --use-system-ca bench/outcome-classeval.mjs --arm treatment --baseline bench/results/classeval-baseline/summary.json --out bench/results/classeval-treatment");
  lines.push("```");
  lines.push("");
  lines.push(`Raw traces: \`${path.join(summary.config.outDir, "traces")}\`.`);
  lines.push("");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const out = {
    dataset: path.join(root, CLASS_EVAL.file),
    out: null,
    resume: null,
    baseline: null,
    baselinePasses: null,
    baselineN: null,
    baselineSource: null,
    pilot: 0,
    limit: 0,
    arm: "treatment",
    python: "python",
    model: DEFAULTS.model,
    judgeModel: DEFAULTS.judgeModel,
    maxSolverCalls: DEFAULTS.maxSolverCalls,
    maxTokensPerCall: DEFAULTS.maxTokensPerCall,
    temperature: DEFAULTS.temperature,
    seedBase: DEFAULTS.seedBase,
    concurrency: DEFAULTS.concurrency,
    budgetTokens: DEFAULTS.budgetTokens,
    budgetUsd: DEFAULTS.budgetUsd,
    gradeTimeoutMs: DEFAULTS.gradeTimeoutMs,
    requestTimeoutMs: DEFAULTS.requestTimeoutMs,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dataset") out.dataset = path.resolve(next());
    else if (arg === "--out") out.out = path.resolve(next());
    else if (arg === "--resume") out.resume = path.resolve(next());
    else if (arg === "--baseline") out.baseline = path.resolve(next());
    else if (arg === "--baseline-passes") out.baselinePasses = Number(next());
    else if (arg === "--baseline-n") out.baselineN = Number(next());
    else if (arg === "--baseline-source") out.baselineSource = next();
    else if (arg === "--pilot") out.pilot = Math.max(0, Number(next()) || 0);
    else if (arg === "--limit") out.limit = Math.max(0, Number(next()) || 0);
    else if (arg === "--arm") out.arm = next();
    else if (arg === "--python") out.python = next();
    else if (arg === "--model") out.model = next();
    else if (arg === "--judge-model") out.judgeModel = next();
    else if (arg === "--max-solver-calls") out.maxSolverCalls = Math.max(1, Number(next()) || 1);
    else if (arg === "--max-tokens-per-call") out.maxTokensPerCall = Math.max(64, Number(next()) || 2048);
    else if (arg === "--temperature") out.temperature = Number(next());
    else if (arg === "--seed-base") out.seedBase = Number(next());
    else if (arg === "--concurrency") out.concurrency = Math.max(1, Number(next()) || 1);
    else if (arg === "--budget-tokens") out.budgetTokens = Math.max(1, Number(next()) || 1);
    else if (arg === "--budget-usd") out.budgetUsd = Math.max(0.000001, Number(next()) || 0.000001);
    else if (arg === "--grade-timeout-ms") out.gradeTimeoutMs = Math.max(100, Number(next()) || 20_000);
    else if (arg === "--request-timeout-ms") out.requestTimeoutMs = Math.max(1000, Number(next()) || 180_000);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!["baseline", "treatment"].includes(out.arm)) {
    throw new Error("--arm must be baseline or treatment (single-arm benchmark; compare treatment to a baseline summary with --baseline)");
  }
  if (out.python.includes("/") || out.python.includes("\\")) out.python = path.resolve(out.python);
  if (out.pilot && out.limit) throw new Error("Use either --pilot or --limit, not both");
  if (!Number.isFinite(out.temperature)) throw new Error("--temperature must be a number");
  if (out.baselinePasses !== null && !Number.isFinite(out.baselinePasses)) {
    throw new Error("--baseline-passes must be a number");
  }
  if (out.baselineN !== null && !Number.isFinite(out.baselineN)) {
    throw new Error("--baseline-n must be a number");
  }
  return out;
}

async function runPool(items, concurrency, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

function usageFromExistingTrace(trace, budget) {
  const usage = trace?.result?.usage;
  if (!usage) return;
  budget.add(Number(usage.total_tokens) || 0, Number(usage.estimated_total_cost_usd) || 0);
}

export function resolveBaselineReference({ baseline = null, passes = null, n = null, source = null } = {}) {
  const hasScoreInputs = passes !== null || n !== null || source !== null;
  if (baseline && hasScoreInputs) {
    throw new Error("Use either --baseline or --baseline-passes/--baseline-n, not both");
  }
  if (baseline) {
    const raw = JSON.parse(fs.readFileSync(baseline, "utf8"));
    const outcome = raw?.outcome ?? raw;
    const baselineN = Number(outcome.n);
    const baselinePasses = Number(outcome.passes);
    if (!Number.isFinite(baselineN) || !Number.isFinite(baselinePasses) || baselineN <= 0) {
      throw new Error(`Baseline summary at ${baseline} does not contain outcome.n and outcome.passes`);
    }
    return { n: baselineN, passes: baselinePasses, pass_rate: baselinePasses / baselineN, source: baseline };
  }
  if (!hasScoreInputs) return null;
  if (passes === null || n === null) {
    throw new Error("Both --baseline-passes and --baseline-n are required for a supplied baseline score");
  }
  const baselineN = Number(n);
  const baselinePasses = Number(passes);
  if (!Number.isInteger(baselineN) || baselineN <= 0) {
    throw new Error("--baseline-n must be a positive integer");
  }
  if (!Number.isInteger(baselinePasses) || baselinePasses < 0 || baselinePasses > baselineN) {
    throw new Error("--baseline-passes must be an integer between 0 and --baseline-n");
  }
  return {
    n: baselineN,
    passes: baselinePasses,
    pass_rate: baselinePasses / baselineN,
    source: source || "supplied baseline score",
  };
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      "Usage: node --use-system-ca bench/outcome-classeval.mjs [--arm baseline|treatment] [--baseline SUMMARY_JSON] " +
        "[--baseline-passes N --baseline-n M [--baseline-source TEXT]] [--pilot N | --limit N] " +
        "[--out DIR | --resume DIR] [--python PATH] [--concurrency N] [--budget-tokens N] [--budget-usd N]",
    );
    return;
  }
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set");
  if (!fs.existsSync(serverPath)) throw new Error(`Compiled server not found at ${serverPath}; run npm run build first`);
  const apiKey = process.env.OPENROUTER_API_KEY;
  const dataset = loadDataset(opts.dataset);
  const selected = selectTasks(dataset.rows, { pilot: opts.pilot, limit: opts.limit });
  const baselineRef = resolveBaselineReference({
    baseline: opts.baseline,
    passes: opts.baselinePasses,
    n: opts.baselineN,
    source: opts.baselineSource,
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir =
    opts.resume ??
    opts.out ??
    path.join(root, "bench", "results", `classeval-${opts.arm}${opts.pilot ? `-pilot${opts.pilot}` : ""}-${stamp}`);
  opts.outDir = outDir;
  const traceDir = path.join(outDir, "traces");
  fs.mkdirSync(traceDir, { recursive: true });

  const config = {
    outDir,
    benchmark: "ClassEval",
    dataset: {
      repo: CLASS_EVAL.repo,
      commit: CLASS_EVAL.commit,
      file: path.relative(root, opts.dataset),
      sha256: dataset.sha256,
    },
    graded_set_size: selected.length,
    pilot: opts.pilot,
    limit: opts.limit,
    arm: opts.arm,
    baseline_reference: baselineRef?.source ?? null,
    baseline_reference_score: baselineRef ? { passes: baselineRef.passes, n: baselineRef.n } : null,
    model: opts.model,
    judge_model: opts.judgeModel,
    max_solver_calls: opts.maxSolverCalls,
    max_tokens_per_call: opts.maxTokensPerCall,
    temperature: opts.temperature,
    seed_base: opts.seedBase,
    concurrency: opts.concurrency,
    budgetTokens: opts.budgetTokens,
    budgetUsd: opts.budgetUsd,
    grade_timeout_ms: opts.gradeTimeoutMs,
    request_timeout_ms: opts.requestTimeoutMs,
    python: opts.python,
    prompt_version: DEFAULTS.promptVersion,
    system_prompt: CLASS_SYSTEM_PROMPT,
    self_review_prompt: SELF_REVIEW_PROMPT,
    judge_feedback_prefix: JUDGE_FEEDBACK_PREFIX,
    judge_feedback_suffix: JUDGE_FEEDBACK_SUFFIX,
    excluded_tasks: EXCLUDED_TASKS,
  };
  writeJson(path.join(outDir, "config.json"), config);

  const budget = new Budget({ maxTokens: opts.budgetTokens, maxUsd: opts.budgetUsd });
  const existing = new Map();
  for (const task of selected) {
    const file = taskFilePath(traceDir, task.task_id);
    if (fs.existsSync(file)) {
      try {
        const trace = JSON.parse(fs.readFileSync(file, "utf8"));
        existing.set(task.task_id, trace);
        if (trace.status === "completed") usageFromExistingTrace(trace, budget);
      } catch {}
    }
  }
  if (opts.resume && existing.size === 0) console.error(`No existing traces found in ${traceDir}; starting fresh.`);
  const resumeMode = Boolean(opts.resume && existing.size > 0);

  const startedAt = new Date().toISOString();
  const keyUsageBefore = await queryKeyUsage(apiKey);
  let judgeClients = [];
  if (opts.arm === "treatment") {
    process.stderr.write(`Starting ${opts.concurrency} compiled Second Judge MCP client(s)...\n`);
    judgeClients = await Promise.all(
      Array.from({ length: opts.concurrency }, () => connectJudge(apiKey, opts.judgeModel)),
    );
  }
  let errors = 0;
  let skippedBudget = 0;
  const todo = selected.filter((task) => existing.get(task.task_id)?.status !== "completed");
  try {
    await runPool(todo, opts.concurrency, async (task, index) => {
      const taskIndex = dataset.rows.findIndex((row) => row.task_id === task.task_id);
      const judgeClient = judgeClients[index % Math.max(1, judgeClients.length)] ?? null;
      const prefix = `[${String(index + 1).padStart(String(todo.length).length, " ")}/${todo.length}] ${task.task_id}`;
      const tick = performance.now();
      try {
        const trace = await runTask({ task, taskIndex, opts, apiKey, judgeClient, budget });
        trace.budget_after_task = { tokens: budget.tokens, usd: round(budget.usd, 6) };
        writeJson(taskFilePath(traceDir, task.task_id), trace);
        const r = trace.result;
        const label = opts.arm === "treatment" ? "sj" : "base";
        const status = `${label}=${r.pass ? "PASS" : "fail"}${r.final_review ? `/${r.final_review.action}` : ""}`;
        process.stderr.write(
          `${prefix} ${status} (${((performance.now() - tick) / 1000).toFixed(1)}s; run ${budget.tokens.toLocaleString("en-US")} tok)\n`,
        );
      } catch (error) {
        if (error instanceof BudgetExceededError) {
          skippedBudget += 1;
          writeJson(taskFilePath(traceDir, task.task_id), {
            task_id: task.task_id,
            task_index: taskIndex,
            status: "skipped_budget",
            error: error.message,
          });
          process.stderr.write(`${prefix} SKIPPED: ${error.message}\n`);
        } else {
          errors += 1;
          const message = String(error?.message ?? error).replace(
            new RegExp(apiKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
            "[REDACTED]",
          );
          writeJson(taskFilePath(traceDir, task.task_id), {
            task_id: task.task_id,
            task_index: taskIndex,
            status: "error",
            error: message,
          });
          process.stderr.write(`${prefix} ERROR: ${message}\n`);
        }
      }
    });
  } finally {
    await Promise.allSettled(judgeClients.map((entry) => entry.close()));
  }
  const keyUsageAfter = await queryKeyUsage(apiKey);
  const finishedAt = new Date().toISOString();
  const traces = selected
    .map((task) => {
      try {
        return JSON.parse(fs.readFileSync(taskFilePath(traceDir, task.task_id), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const summary = summarize({
    traces,
    plannedTasks: selected.length,
    config,
    baselineRef,
    startedAt,
    finishedAt,
  });
  summary.budget.observed_key_usage_delta_usd =
    !resumeMode && Number.isFinite(keyUsageBefore) && Number.isFinite(keyUsageAfter) && keyUsageAfter >= keyUsageBefore
      ? round(keyUsageAfter - keyUsageBefore, 6)
      : null;
  summary.resume = { completed_now: todo.length - errors - skippedBudget, reused: selected.length - todo.length, errors, skipped_budget: skippedBudget };
  writeJson(path.join(outDir, "summary.json"), summary);
  fs.writeFileSync(path.join(outDir, "REPORT.md"), renderReport(summary), "utf8");
  process.stderr.write(
    `\nCompleted ${summary.outcome.n}/${selected.length} tasks (${summary.outcome.passes}/${summary.outcome.n} passed). Tokens ${summary.budget.counted_total_tokens.toLocaleString("en-US")}. Report: ${path.join(outDir, "REPORT.md")}\n`,
  );
  process.stdout.write(
    JSON.stringify(
      {
        outDir,
        status: summary.status,
        arm: summary.outcome.arm,
        n: summary.outcome.n,
        passes: summary.outcome.passes,
        pass_rate: summary.outcome.pass_rate,
        baseline_pass_rate: summary.outcome.reference?.pass_rate ?? null,
        absolute_pass_rate_difference: summary.outcome.comparison?.absolute_pass_rate_difference ?? null,
        relative_failure_reduction: summary.outcome.comparison?.relative_failure_reduction ?? null,
        total_tokens: summary.budget.counted_total_tokens,
        estimated_total_cost_usd: summary.budget.estimated_total_cost_usd,
        errors,
        skipped_budget: skippedBudget,
      },
      null,
      2,
    ) + "\n",
  );
  if (errors || skippedBudget || summary.outcome.n !== selected.length) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error?.stack ?? error);
    process.exitCode = 1;
  });
}
