// Paired outcome benchmark for Second Judge on openai/human-eval.
//
// Both arms use the same solver model, dataset, initial prompt, decoding
// parameters, and maximum number of solver calls. The baseline receives a
// generic self-review turn; treatment receives a mandatory secondjudge_review
// call through the compiled MCP server and feeds that result back before the
// second solver call. Hidden HumanEval tests grade the final code independently.
//
// Usage:
//   npm run build
//   node --use-system-ca bench/outcome.mjs --pilot 16 --out bench/results/outcome-pilot
//   node --use-system-ca bench/outcome.mjs --out bench/results/outcome-full
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "dist", "index.js");

export const DATASET = Object.freeze({
  repo: "https://github.com/openai/human-eval",
  commit: "b9453e8f1865df0a0057a1383767caa400acfbcf",
  file: "bench/datasets/HumanEval-b9453e8f1865df0a0057a1383767caa400acfbcf.jsonl.gz",
  sha256: "b796127e635a67f93fb35c04f4cb03cf06f38c8072ee7cee8833d7bee06979ef",
  tasks: 164,
});

export const DEFAULTS = Object.freeze({
  model: "deepseek/deepseek-v4.1-flash-1214",
  apiUrl: "https://openrouter.ai/api/v1/chat/completions",
  keyUrl: "https://openrouter.ai/api/v1/key",
  judgeModel: "jev-1.16.0",
  maxSolverCalls: 2,
  maxTokensPerCall: 8192,
  temperature: 0,
  seedBase: 8100,
  concurrency: 4,
  budgetTokens: 3_000_000,
  budgetUsd: 2,
  gradeTimeoutMs: 10_000,
  requestTimeoutMs: 180_000,
  promptVersion: "outcome-v1",
});

// OpenRouter prices observed in the catalog on 2026-12-18. Actual provider
// usage.cost wins when present; these rates are only a fallback.
const PRICE = Object.freeze({
  inputPerMillion: 0.034,
  cachedInputPerMillion: 0.009,
  outputPerMillion: 0.46,
});
// Conservative fallback only; the report also records observed key-credit delta.
const JUDGE_FALLBACK_USD_PER_CALL = 0.00005;

export const SYSTEM_PROMPT =
  "You are an expert Python programmer. Solve the specification carefully, including edge cases. " +
  "Return only one complete Python code block fenced with ```python and ```. " +
  "Include all needed imports and the requested function. Do not include explanations outside the code block. " +
  "Do not call the test/check function and do not read or write files.";

export const SELF_REVIEW_PROMPT =
  "Review your previous solution carefully for logic errors, off-by-one errors, edge cases, and adherence to the specification. " +
  "Return the complete final Python implementation, improving it if needed.";

export const JUDGE_FEEDBACK_PREFIX =
  "Second Judge reviewed your proposed implementation in a separate MCP call. Its result is:\n";

export const JUDGE_FEEDBACK_SUFFIX =
  "\n\nUse this feedback to correct any concrete correctness or specification issues. " +
  "If it identifies no defect, keep the implementation unchanged. " +
  "Return only the complete final Python implementation in one ```python code block.";

export class BudgetExceededError extends Error {
  constructor(message) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export function round(value, digits = 4) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

export function taskFilePath(traceDir, taskId) {
  return path.join(traceDir, `${String(taskId).replace(/[^a-zA-Z0-9._-]+/g, "_")}.json`);
}

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function writeJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2) + "\n");
}

export function loadDataset(datasetPath = path.join(root, DATASET.file), verify = true) {
  const raw = fs.readFileSync(datasetPath);
  const digest = crypto.createHash("sha256").update(raw).digest("hex");
  if (verify && digest !== DATASET.sha256) {
    throw new Error(`Dataset SHA-256 mismatch: got ${digest}, expected ${DATASET.sha256}`);
  }
  const rows = zlib
    .gunzipSync(raw)
    .toString("utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line, index) => {
      const row = JSON.parse(line);
      for (const key of ["task_id", "prompt", "entry_point", "canonical_solution", "test"]) {
        if (typeof row[key] !== "string" || row[key].length === 0) {
          throw new Error(`Dataset row ${index} is missing ${key}`);
        }
      }
      return row;
    });
  if (rows.length !== DATASET.tasks) throw new Error(`Expected ${DATASET.tasks} HumanEval tasks, got ${rows.length}`);
  return { rows, sha256: digest, bytes: raw.length };
}

export function selectTasks(rows, { pilot = 0, limit = 0 } = {}) {
  if (pilot > 0) {
    if (pilot > rows.length) throw new Error(`--pilot ${pilot} exceeds ${rows.length} tasks`);
    if (pilot === rows.length) return rows.slice();
    // Deterministic spread across the dataset instead of only the easiest prefix.
    return Array.from({ length: pilot }, (_, i) => rows[Math.floor((i * rows.length) / pilot)]);
  }
  if (limit > 0) {
    if (limit > rows.length) throw new Error(`--limit ${limit} exceeds ${rows.length} tasks`);
    return rows.slice(0, limit);
  }
  return rows.slice();
}

export function userTaskPrompt(task) {
  return `Complete the following Python 3 implementation:\n\n${task.prompt}\nReturn the complete implementation, not just the missing body.`;
}

export function initialMessages(task) {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userTaskPrompt(task) },
  ];
}

export function judgeFeedbackMessage(summary) {
  return `${JUDGE_FEEDBACK_PREFIX}${JSON.stringify(summary)}${JUDGE_FEEDBACK_SUFFIX}`;
}

export function extractPythonCode(content) {
  if (typeof content !== "string" || content.trim() === "") return null;
  const normalized = content.replace(/\r\n/g, "\n").trim();
  const blocks = [];
  const re = /```(?:python|py)?[ \t]*\n([\s\S]*?)```/gi;
  let match;
  while ((match = re.exec(normalized)) !== null) {
    const code = match[1].trim();
    if (code) blocks.push(code);
  }
  const preferred = blocks.filter((code) => /\bdef\s+[A-Za-z_]\w*\s*\(/.test(code));
  if (preferred.length) return preferred[preferred.length - 1];
  if (blocks.length) return blocks[blocks.length - 1];
  if (/\bdef\s+[A-Za-z_]\w*\s*\(/.test(normalized) && !normalized.includes("```")) return normalized;
  return null;
}

export function buildCandidateDiff(code, filename = "solution.py") {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  return [
    `diff --git a/${filename} b/${filename}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

export function compactJudgeResult(payload) {
  const scores = {};
  for (const key of ["correctness", "spec_match", "test_gap", "blast_radius", "safe_to_apply"]) {
    if (key === "safe_to_apply") {
      scores[key] = payload?.safe_to_apply ?? null;
    } else if (payload?.scores?.[key]) {
      scores[key] = {
        score: payload.scores[key].score ?? null,
        confidence: payload.scores[key].confidence ?? null,
        ...(payload.scores[key].status ? { status: payload.scores[key].status } : {}),
      };
    }
  }
  return {
    action: payload?.action ?? "escalate",
    composite: payload?.composite ?? null,
    safe_to_apply: payload?.safe_to_apply ?? null,
    reason_codes: payload?.reason_codes ?? [],
    limiting_rubrics: payload?.limiting_rubrics ?? [],
    scores,
  };
}

export function estimateSolverCost(usage) {
  if (!usage || typeof usage !== "object") return null;
  if (typeof usage.cost === "number" && Number.isFinite(usage.cost)) return usage.cost;
  const prompt = Number(usage.prompt_tokens) || 0;
  const cached = Number(usage.prompt_tokens_details?.cached_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  const uncached = Math.max(0, prompt - cached);
  return (
    (uncached * PRICE.inputPerMillion +
      cached * PRICE.cachedInputPerMillion +
      completion * PRICE.outputPerMillion) /
    1_000_000
  );
}

export class Budget {
  constructor({ maxTokens, maxUsd }) {
    this.maxTokens = maxTokens;
    this.maxUsd = maxUsd;
    this.tokens = 0;
    this.usd = 0;
  }

  add(tokens, usd) {
    if (Number.isFinite(tokens) && tokens > 0) this.tokens += tokens;
    if (Number.isFinite(usd) && usd > 0) this.usd += usd;
  }

  assertAvailable(label = "next call") {
    if (this.tokens >= this.maxTokens) {
      throw new BudgetExceededError(`Token budget reached (${this.tokens}/${this.maxTokens}) before ${label}`);
    }
    if (this.usd >= this.maxUsd) {
      throw new BudgetExceededError(`USD budget reached ($${this.usd.toFixed(4)}/$${this.maxUsd}) before ${label}`);
    }
  }
}

async function runGraderOnce(task, code, { python = "python", timeoutMs = DEFAULTS.gradeTimeoutMs } = {}) {
  const tmpRoot = path.resolve(os.tmpdir());
  const tmpDir = fs.mkdtempSync(path.join(tmpRoot, "sj-humaneval-"));
  const candidatePath = path.join(tmpDir, "candidate.py");
  const testPath = path.join(tmpDir, "official_test.py");
  const graderPath = path.join(tmpDir, "grader.py");
  const grader = [
    "import sys, traceback",
    "namespace = {'__name__': '__candidate__'}",
    "try:",
    "    with open('candidate.py', 'r', encoding='utf-8') as f:",
    "        candidate_source = f.read()",
    "    with open('official_test.py', 'r', encoding='utf-8') as f:",
    "        test_source = f.read()",
    "    exec(compile(candidate_source, 'candidate.py', 'exec'), namespace)",
    "    exec(compile(test_source, 'official_test.py', 'exec'), namespace)",
    "    candidate = namespace.get(sys.argv[1])",
    "    if not callable(candidate):",
    "        raise TypeError('entry point is missing or not callable: ' + sys.argv[1])",
    "    namespace['check'](candidate)",
    "except BaseException:",
    "    traceback.print_exc()",
    "    sys.exit(1)",
    "",
  ].join("\n");
  fs.writeFileSync(candidatePath, code, "utf8");
  fs.writeFileSync(testPath, task.test, "utf8");
  fs.writeFileSync(graderPath, grader, "utf8");
  const started = performance.now();
  try {
    const safeEnv = {
      PATH: process.env.PATH ?? "",
      SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "",
      TEMP: tmpDir,
      TMP: tmpDir,
      PYTHONIOENCODING: "utf-8",
      PYTHONHASHSEED: "0",
      PYTHONDONTWRITEBYTECODE: "1",
    };
    try {
      const result = await execFileAsync(python, ["-I", graderPath, task.entry_point], {
        cwd: tmpDir,
        env: safeEnv,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      });
      return {
        passed: true,
        exit_code: 0,
        timed_out: false,
        duration_ms: round(performance.now() - started, 2),
        stdout: String(result.stdout ?? "").slice(-8000),
        stderr: String(result.stderr ?? "").slice(-8000),
      };
    } catch (error) {
      return {
        passed: false,
        exit_code: typeof error.code === "number" ? error.code : null,
        timed_out: Boolean(error.killed || error.signal === "SIGKILL"),
        duration_ms: round(performance.now() - started, 2),
        stdout: String(error.stdout ?? "").slice(-8000),
        stderr: String(error.stderr ?? error.message ?? "").slice(-8000),
      };
    }
  } finally {
    const resolved = path.resolve(tmpDir);
    if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("sj-humaneval-")) {
      throw new Error(`Refusing to remove unexpected temp path: ${resolved}`);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

export async function gradeCandidate(task, code, options = {}) {
  if (typeof code !== "string" || !code.trim()) {
    return { passed: false, exit_code: null, timed_out: false, duration_ms: 0, stdout: "", stderr: "No extracted Python code" };
  }
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    last = await runGraderOnce(task, code, options);
    // A temporary directory cleanup race can rarely surface as an access-denied
    // Windows error. Retry once only when no candidate code was executed.
    const cleanupRace = /spawn|UNKNOWN|EACCES|EBUSY|Access is denied/i.test(last.stderr) && last.exit_code === null;
    if (!cleanupRace || attempt === 3) return last;
    await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
  }
  return last;
}

function tlsNodeOptions() {
  const current = (process.env.NODE_OPTIONS ?? "").split(/\s+/).filter(Boolean);
  if (!current.includes("--use-system-ca")) current.push("--use-system-ca");
  return current.join(" ");
}

export function judgeChildEnv(apiKey, model = DEFAULTS.judgeModel) {
  const env = {
    PATH: process.env.PATH ?? "",
    SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "",
    NODE_OPTIONS: tlsNodeOptions(),
    SECONDJUDGE_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: apiKey,
    SECONDJUDGE_MCP_MODEL: model,
    SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS: "180000",
  };
  for (const name of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "TEMP", "TMP"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

export async function connectJudge(apiKey, model = DEFAULTS.judgeModel) {
  const client = new Client({ name: "secondjudge-outcome-benchmark", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: judgeChildEnv(apiKey, model),
  });
  await client.connect(transport);
  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name);
  if (!names.includes("secondjudge_review")) {
    await client.close().catch(() => {});
    throw new Error("Compiled Second Judge server does not list secondjudge_review");
  }
  return {
    client,
    tools: names,
    async close() {
      await client.close().catch(() => {});
      if (transport.pid) {
        try {
          process.kill(transport.pid);
        } catch {}
      }
    },
  };
}

export async function callJudgeReview(judgeClient, task, code) {
  const started = performance.now();
  const result = await judgeClient.client.callTool({
    name: "secondjudge_review",
    arguments: {
      request: userTaskPrompt(task),
      diff: buildCandidateDiff(code),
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

export async function callSolver({
  apiKey,
  model,
  messages,
  seed,
  maxTokens,
  temperature,
  timeoutMs,
  apiUrl = DEFAULTS.apiUrl,
}) {
  const body = {
    model,
    messages,
    temperature,
    seed,
    max_tokens: maxTokens,
  };
  const started = performance.now();
  for (let attempt = 1; attempt <= 3; attempt++) {
    let response;
    try {
      response = await fetch(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-Title": "Second Judge paired outcome benchmark",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`OpenRouter solver request failed: ${error?.message ?? error}`);
    }
    const text = await response.text();
    if (response.ok) {
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`OpenRouter returned non-JSON HTTP ${response.status}: ${text.slice(0, 300)}`);
      }
      const choice = json.choices?.[0];
      if (!choice?.message) throw new Error(`OpenRouter returned no message: ${JSON.stringify(json).slice(0, 500)}`);
      return {
        id: json.id ?? null,
        requested_model: model,
        model: json.model ?? null,
        provider: json.provider ?? null,
        finish_reason: choice.finish_reason ?? null,
        content: typeof choice.message.content === "string" ? choice.message.content : "",
        reasoning: typeof choice.message.reasoning === "string" ? choice.message.reasoning : null,
        usage: json.usage ?? {},
        duration_ms: round(performance.now() - started, 2),
        http_attempts: attempt,
      };
    }
    const retryable = [408, 429, 500, 502, 503, 504].includes(response.status);
    if (!retryable || attempt === 3) {
      throw new Error(`OpenRouter HTTP ${response.status}: ${text.slice(0, 1000)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt + Math.floor(Math.random() * 250)));
  }
  throw new Error("OpenRouter solver retries exhausted");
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

export async function runArm({
  task,
  taskIndex,
  arm,
  opts,
  apiKey,
  judgeClient = null,
  budget,
  priorAttempt = null,
}) {
  const usage = emptyUsage();
  const started = performance.now();
  let conversation = initialMessages(task);
  const attempts = [];
  let pending = priorAttempt ? structuredClone(priorAttempt) : null;
  let priorElapsedMs = 0;

  for (let attemptNo = 1; attemptNo <= opts.maxSolverCalls; attemptNo++) {
    let attemptRecord;
    if (pending) {
      // This exact first call is shared by both arms. Its solver call and grade
      // are already charged to the top-level budget in runTask; it is included
      // in each arm's standalone usage but not charged twice to actual spend.
      attemptRecord = pending;
      pending = null;
      addSolverUsage(usage, attemptRecord.response);
      if (attemptRecord.grade) {
        usage.grading.calls += 1;
        usage.grading.duration_ms += attemptRecord.grade.duration_ms || 0;
      }
      priorElapsedMs = (attemptRecord.response.duration_ms || 0) + (attemptRecord.grade?.duration_ms || 0);
    } else {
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
      attemptRecord = {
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
        attemptRecord.grade = await gradeCandidate(task, code, {
          python: opts.python,
          timeoutMs: opts.gradeTimeoutMs,
        });
        usage.grading.calls += 1;
        usage.grading.duration_ms += attemptRecord.grade.duration_ms || 0;
      }
    }

    let reviewSummary = null;
    if (arm === "treatment") {
      if (attemptRecord.code) {
        budget.assertAvailable(`Second Judge review ${attemptNo} for ${task.task_id}`);
        let review;
        let lastError;
        for (let reviewTry = 1; reviewTry <= 3; reviewTry++) {
          try {
            review = await callJudgeReview(judgeClient, task, attemptRecord.code);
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
        {
          role: "user",
          content: arm === "treatment" ? judgeFeedbackMessage(reviewSummary) : SELF_REVIEW_PROMPT,
        },
      ];
    }
  }

  const validAttempts = attempts.filter((attempt) => attempt.code);
  const finalAttempt = validAttempts.length ? validAttempts[validAttempts.length - 1] : null;
  const pass = finalAttempt?.grade?.passed === true;
  const finalReview = finalAttempt?.review?.summary ?? null;
  const finishedUsage = finalizeUsage(usage);
  finishedUsage.grading.duration_ms = round(finishedUsage.grading.duration_ms, 2);
  return {
    arm,
    status: "completed",
    task_id: task.task_id,
    pass,
    submitted_code: Boolean(finalAttempt),
    final_attempt: finalAttempt?.attempt ?? null,
    final_code: finalAttempt?.code ?? null,
    final_grade: finalAttempt?.grade ?? null,
    final_review: finalReview,
    false_completion: Boolean(finalAttempt) && !pass,
    judge_auto_false_pass: arm === "treatment" && finalReview?.action === "auto" && !pass,
    attempts,
    usage: finishedUsage,
    duration_ms: round(performance.now() - started + priorElapsedMs, 2),
  };
}

export async function runTask({ task, taskIndex, opts, apiKey, judgeClient, budget }) {
  let sharedInitial = null;
  let sharedPhase = null;
  if (opts.arm === "both") {
    // Generate attempt 1 once and branch both arms from the identical response.
    // Provider nondeterminism at temperature 0 otherwise adds noise between arms.
    budget.assertAvailable(`shared initial solver call for ${task.task_id}`);
    const requestMessages = initialMessages(task);
    const response = await callSolver({
      apiKey,
      model: opts.model,
      messages: requestMessages,
      seed: opts.seedBase + taskIndex * 10 + 1,
      maxTokens: opts.maxTokensPerCall,
      temperature: opts.temperature,
      timeoutMs: opts.requestTimeoutMs,
    });
    const cost = estimateSolverCost(response.usage) ?? 0;
    const total = Number(response.usage?.total_tokens) || 0;
    budget.add(total, cost);
    const code = extractPythonCode(response.content);
    const grade = code
      ? await gradeCandidate(task, code, { python: opts.python, timeoutMs: opts.gradeTimeoutMs })
      : null;
    sharedInitial = {
      attempt: 1,
      shared: true,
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
      grade,
      review: null,
    };
    sharedPhase = { solver_tokens: total, solver_cost_usd: round(cost, 8) };
  }
  const order = taskIndex % 2 === 0 ? ["baseline", "treatment"] : ["treatment", "baseline"];
  const arms = {};
  for (const arm of order) {
    if (opts.arm !== "both" && opts.arm !== arm) continue;
    arms[arm] = await runArm({
      task,
      taskIndex,
      arm,
      opts,
      apiKey,
      judgeClient,
      budget,
      priorAttempt: sharedInitial,
    });
  }
  return {
    task_id: task.task_id,
    task_index: taskIndex,
    status: "completed",
    shared_initial: Boolean(sharedInitial),
    shared_phase: sharedPhase,
    arms,
  };
}

export async function queryKeyUsage(apiKey) {
  try {
    const response = await fetch(DEFAULTS.keyUrl, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) return null;
    const json = await response.json();
    const usage = Number(json?.data?.usage);
    return Number.isFinite(usage) ? usage : null;
  } catch {
    return null;
  }
}

export function wilsonInterval(successes, n, z = 1.959963984540054) {
  if (!n) return { lower: null, upper: null };
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denominator;
  return { lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
}

export function mcnemarExact(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  const m = Math.min(b, c);
  let term = Math.pow(0.5, n);
  let tail = term;
  for (let k = 1; k <= m; k++) {
    term *= (n - k + 1) / k;
    tail += term;
  }
  return Math.min(1, 2 * tail);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function bootstrapPaired(pairs, { samples = 10_000, seed = 0x81c0ffee } = {}) {
  const n = pairs.length;
  if (!n) return { riskDifference: { lower: null, upper: null }, relativeFailureReduction: { lower: null, upper: null } };
  const rand = mulberry32(seed);
  const diffs = [];
  const reductions = [];
  for (let iter = 0; iter < samples; iter++) {
    let basePass = 0;
    let treatPass = 0;
    for (let i = 0; i < n; i++) {
      const pair = pairs[Math.floor(rand() * n)];
      if (pair.baseline) basePass += 1;
      if (pair.treatment) treatPass += 1;
    }
    const diff = (treatPass - basePass) / n;
    const baseFailure = 1 - basePass / n;
    diffs.push(diff);
    reductions.push(baseFailure > 0 ? diff / baseFailure : null);
  }
  diffs.sort((a, b) => a - b);
  const validReductions = reductions.filter((value) => value !== null).sort((a, b) => a - b);
  return {
    riskDifference: { lower: quantile(diffs, 0.025), upper: quantile(diffs, 0.975) },
    relativeFailureReduction: validReductions.length
      ? { lower: quantile(validReductions, 0.025), upper: quantile(validReductions, 0.975) }
      : { lower: null, upper: null },
    validReductionSamples: validReductions.length,
  };
}

function latencyStats(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return { mean: null, median: null, p95: null };
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  return { mean: round(mean, 1), median: round(quantile(sorted, 0.5), 1), p95: round(quantile(sorted, 0.95), 1) };
}

function armAggregate(armRuns) {
  const sumUsage = (selector) => armRuns.reduce((sum, run) => sum + (selector(run) || 0), 0);
  return {
    tasks: armRuns.length,
    passes: armRuns.filter((run) => run.pass).length,
    failures: armRuns.filter((run) => !run.pass).length,
    submitted_code: armRuns.filter((run) => run.submitted_code).length,
    false_completions: armRuns.filter((run) => run.false_completion).length,
    judge_auto_false_passes: armRuns.filter((run) => run.judge_auto_false_pass).length,
    solver_calls: sumUsage((run) => run.usage.solver.calls),
    solver_prompt_tokens: sumUsage((run) => run.usage.solver.prompt_tokens),
    solver_completion_tokens: sumUsage((run) => run.usage.solver.completion_tokens),
    solver_cached_prompt_tokens: sumUsage((run) => run.usage.solver.cached_prompt_tokens),
    solver_reasoning_tokens: sumUsage((run) => run.usage.solver.reasoning_tokens),
    solver_tokens: sumUsage((run) => run.usage.solver.total_tokens),
    solver_truncated_attempts: armRuns.reduce(
      (sum, run) => sum + run.attempts.filter((attempt) => attempt.response.finish_reason === "length").length,
      0,
    ),
    solver_truncated_without_code: armRuns.reduce(
      (sum, run) =>
        sum + run.attempts.filter((attempt) => attempt.response.finish_reason === "length" && !attempt.code).length,
      0,
    ),
    judge_calls: sumUsage((run) => run.usage.judge.calls),
    judge_input_tokens: sumUsage((run) => run.usage.judge.input_tokens),
    judge_output_tokens: sumUsage((run) => run.usage.judge.output_tokens),
    judge_tokens: sumUsage((run) => run.usage.judge.total_tokens),
    total_tokens: sumUsage((run) => run.usage.total_tokens),
    solver_cost_usd: round(sumUsage((run) => run.usage.solver.cost_usd), 6),
    judge_cost_estimate_usd: round(sumUsage((run) => run.usage.judge.estimated_cost_usd), 6),
    total_cost_estimate_usd: round(sumUsage((run) => run.usage.estimated_total_cost_usd), 6),
    latency_ms: latencyStats(armRuns.map((run) => run.duration_ms)),
    grading_ms: round(sumUsage((run) => run.usage.grading.duration_ms), 1),
  };
}

export function summarize({ traces, plannedTasks, config, keyUsageBefore = null, keyUsageAfter = null, startedAt, finishedAt }) {
  const completed = traces.filter((trace) => trace?.status === "completed");
  const paired = completed.filter((trace) => trace.arms?.baseline?.status === "completed" && trace.arms?.treatment?.status === "completed");
  const pairs = paired.map((trace) => ({
    task_id: trace.task_id,
    baseline: trace.arms.baseline.pass === true,
    treatment: trace.arms.treatment.pass === true,
  }));
  const baselineRuns = paired.map((trace) => trace.arms.baseline);
  const treatmentRuns = paired.map((trace) => trace.arms.treatment);
  const n = pairs.length;
  const basePasses = pairs.filter((pair) => pair.baseline).length;
  const treatPasses = pairs.filter((pair) => pair.treatment).length;
  const bothPass = pairs.filter((pair) => pair.baseline && pair.treatment).length;
  const baselineOnly = pairs.filter((pair) => pair.baseline && !pair.treatment).length;
  const treatmentOnly = pairs.filter((pair) => !pair.baseline && pair.treatment).length;
  const bothFail = pairs.filter((pair) => !pair.baseline && !pair.treatment).length;
  const baseRate = n ? basePasses / n : null;
  const treatRate = n ? treatPasses / n : null;
  const riskDifference = n ? treatRate - baseRate : null;
  const baseFailureRate = n ? 1 - baseRate : null;
  const treatFailureRate = n ? 1 - treatRate : null;
  const relativeFailureReduction = n && baseFailureRate > 0 ? riskDifference / baseFailureRate : null;
  const bootstrap = bootstrapPaired(pairs);
  const baselineFailures = n - basePasses;
  const treatmentFailures = n - treatPasses;
  const sharedTraces = paired.filter((trace) => trace.shared_initial === true);
  const sharedTokens = sharedTraces.reduce((sum, trace) => sum + (Number(trace.shared_phase?.solver_tokens) || 0), 0);
  const sharedCost = sharedTraces.reduce((sum, trace) => sum + (Number(trace.shared_phase?.solver_cost_usd) || 0), 0);
  const armTotalTokens = baselineRuns.concat(treatmentRuns).reduce((sum, run) => sum + run.usage.total_tokens, 0);
  const armSolverCost = baselineRuns.concat(treatmentRuns).reduce((sum, run) => sum + run.usage.solver.cost_usd, 0);
  const judgeCostEstimate = treatmentRuns.reduce((sum, run) => sum + run.usage.judge.estimated_cost_usd, 0);
  const solverReportedCost = armSolverCost - sharedCost;
  const keyUsageDelta =
    Number.isFinite(keyUsageBefore) && Number.isFinite(keyUsageAfter) && keyUsageAfter >= keyUsageBefore
      ? round(keyUsageAfter - keyUsageBefore, 6)
      : null;
  return {
    schema_version: 1,
    status: n === plannedTasks && n > 0 ? "complete" : n === 0 ? "no_pairs" : "incomplete",
    started_at: startedAt,
    finished_at: finishedAt,
    config,
    dataset: {
      repo: DATASET.repo,
      commit: DATASET.commit,
      sha256: DATASET.sha256,
      tasks_available: DATASET.tasks,
    },
    coverage: { planned_tasks: plannedTasks, complete_pairs: n, incomplete_traces: traces.length - completed.length },
    outcome: {
      paired_n: n,
      baseline_passes: basePasses,
      treatment_passes: treatPasses,
      baseline_failures: baselineFailures,
      treatment_failures: treatmentFailures,
      baseline_pass_rate: baseRate,
      treatment_pass_rate: treatRate,
      absolute_pass_rate_difference: riskDifference,
      baseline_failure_rate: baseFailureRate,
      treatment_failure_rate: treatFailureRate,
      absolute_failure_reduction: riskDifference,
      relative_failure_reduction: relativeFailureReduction,
      failure_count_ratio_baseline_over_treatment:
        baselineFailures > 0 && treatmentFailures > 0 ? baselineFailures / treatmentFailures : null,
      treatment_zero_failures: treatmentFailures === 0,
      paired_table: { both_pass: bothPass, baseline_only_pass: baselineOnly, treatment_only_pass: treatmentOnly, both_fail: bothFail },
      baseline_wilson_95: wilsonInterval(basePasses, n),
      treatment_wilson_95: wilsonInterval(treatPasses, n),
      paired_bootstrap_95: bootstrap,
      exact_mcnemar_two_sided_p: mcnemarExact(baselineOnly, treatmentOnly),
    },
    arms: {
      baseline: armAggregate(baselineRuns),
      treatment: armAggregate(treatmentRuns),
    },
    budget: {
      max_total_tokens: config.budgetTokens,
      max_usd_estimate: config.budgetUsd,
      shared_initial_tasks: sharedTraces.length,
      shared_initial_tokens: sharedTokens,
      shared_initial_solver_cost_usd: round(sharedCost, 6),
      // Each arm's standalone total includes the shared first attempt. Actual
      // provider usage counts that first attempt only once.
      counted_total_tokens: armTotalTokens - sharedTokens,
      solver_reported_cost_usd: round(solverReportedCost, 6),
      judge_cost_estimate_usd: round(judgeCostEstimate, 6),
      estimated_total_cost_usd: round(solverReportedCost + judgeCostEstimate, 6),
      observed_key_usage_delta_usd: keyUsageDelta,
    },
    pairs,
  };
}

function pct(value, digits = 1) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "n/a";
}

function intervalText(interval) {
  return interval && Number.isFinite(interval.lower) && Number.isFinite(interval.upper)
    ? `[${pct(interval.lower)}, ${pct(interval.upper)}]`
    : "n/a";
}

function usd(value) {
  return Number.isFinite(value) ? `$${value.toFixed(6)}` : "n/a";
}

export function renderReport(summary) {
  const o = summary.outcome;
  const b = summary.arms.baseline;
  const t = summary.arms.treatment;
  const cfg = summary.config;
  const cfgValue = (camel, snake) => cfg[camel] ?? cfg[snake];
  const isFull = summary.coverage.planned_tasks === DATASET.tasks && summary.coverage.complete_pairs === DATASET.tasks;
  const lines = [];
  lines.push("# Second Judge paired outcome benchmark");
  lines.push("");
  lines.push(`Generated: ${summary.finished_at}`);
  lines.push("");
  lines.push(`**Scope:** ${summary.coverage.complete_pairs}/${summary.coverage.planned_tasks} paired tasks on \`openai/human-eval\` commit \`${DATASET.commit.slice(0, 12)}\`.`);
  if (!isFull) lines.push("", "> This is not the full 164-task benchmark. Pilot or incomplete runs are useful for harness validation and directional evidence only.");
  lines.push("");
  lines.push("## Method");
  lines.push("");
  lines.push(`- Solver for both arms: \`${cfg.model}\`; temperature ${cfg.temperature}; seed per task/attempt; max ${cfgValue("maxTokensPerCall", "max_tokens_per_call")} tokens per call; ${cfgValue("maxSolverCalls", "max_solver_calls")} solver calls per task per arm.`);
  lines.push("- Initial system/user prompts are identical. Baseline's second turn is a generic self-review; treatment's second turn includes the result of a mandatory `secondjudge_review` call made through the compiled Second Judge MCP server.");
  lines.push("- Both arms branch from one shared initial solver response per task, so provider nondeterminism on attempt 1 cannot masquerade as a Second Judge effect. Arm totals below are standalone (each includes that shared response once); combined actual tokens subtract it once.");
  lines.push(`- Judge: \`${cfgValue("judgeModel", "judge_model")}\` through the compiled MCP server configured for OpenRouter.`);
  lines.push("- Hidden official HumanEval tests run in a separate Python process with a minimal environment and a timeout; the solver never receives hidden-test results.");
  lines.push("- Both arms use the same hidden tests. The judge only sees the task and proposed code; grading is independent of Second Judge.");
  lines.push("");
  lines.push("## Outcome");
  lines.push("");
  lines.push("| Metric | Baseline | Second Judge treatment |");
  lines.push("| --- | ---: | ---: |");
  lines.push(`| Passed | ${o.baseline_passes}/${o.paired_n} (${pct(o.baseline_pass_rate)}) | ${o.treatment_passes}/${o.paired_n} (${pct(o.treatment_pass_rate)}) |`);
  lines.push(`| Wilson 95% CI | ${intervalText(o.baseline_wilson_95)} | ${intervalText(o.treatment_wilson_95)} |`);
  lines.push(`| False completions (submitted code failed hidden tests) | ${b.false_completions} | ${t.false_completions} |`);
  lines.push(`| Judge auto-approvals that failed hidden tests | n/a | ${o.treatment_false_passes ?? t.judge_auto_false_passes} |`);
  lines.push("");
  lines.push(`- Absolute pass-rate difference (treatment − baseline): **${o.absolute_pass_rate_difference >= 0 ? "+" : ""}${pct(o.absolute_pass_rate_difference)}**; paired bootstrap 95% CI **${intervalText(o.paired_bootstrap_95.riskDifference)}**.`);
  lines.push(`- Relative failure reduction: **${pct(o.relative_failure_reduction)}**; paired bootstrap 95% CI **${intervalText(o.paired_bootstrap_95.relativeFailureReduction)}**.`);
  lines.push(`- Exact two-sided McNemar p-value: **${o.exact_mcnemar_two_sided_p.toFixed(6)}** (discordant pairs: ${o.paired_table.treatment_only_pass} treatment-only, ${o.paired_table.baseline_only_pass} baseline-only).`);
  lines.push(`- Paired table: both pass ${o.paired_table.both_pass}; only baseline passes ${o.paired_table.baseline_only_pass}; only treatment passes ${o.paired_table.treatment_only_pass}; both fail ${o.paired_table.both_fail}.`);
  lines.push("");
  lines.push("## Tokens, cost, and latency");
  lines.push("");
  lines.push("| Metric | Baseline | Second Judge treatment |");
  lines.push("| --- | ---: | ---: |");
  lines.push(`| Solver calls | ${b.solver_calls} | ${t.solver_calls} |`);
  lines.push(`| Solver tokens | ${b.solver_tokens.toLocaleString("en-US")} | ${t.solver_tokens.toLocaleString("en-US")} |`);
  lines.push(`| Solver attempts hitting max_tokens | ${b.solver_truncated_attempts} (${b.solver_truncated_without_code} without code) | ${t.solver_truncated_attempts} (${t.solver_truncated_without_code} without code) |`);
  lines.push(`| Second Judge calls / tokens | 0 / 0 | ${t.judge_calls} / ${t.judge_tokens.toLocaleString("en-US")} |`);
  lines.push(`| Total tokens | ${b.total_tokens.toLocaleString("en-US")} | ${t.total_tokens.toLocaleString("en-US")} |`);
  lines.push(`| Solver provider-reported cost | ${usd(b.solver_cost_usd)} | ${usd(t.solver_cost_usd)} |`);
  lines.push(`| Judge cost estimate | $0.000000 | ${usd(t.judge_cost_estimate_usd)} |`);
  lines.push(`| Estimated arm cost | ${usd(b.total_cost_estimate_usd)} | ${usd(t.total_cost_estimate_usd)} |`);
  lines.push(`| Task latency mean / median / p95 | ${b.latency_ms.mean} / ${b.latency_ms.median} / ${b.latency_ms.p95} ms | ${t.latency_ms.mean} / ${t.latency_ms.median} / ${t.latency_ms.p95} ms |`);
  lines.push("");
  lines.push(`- Combined counted tokens: **${summary.budget.counted_total_tokens.toLocaleString("en-US")}**; solver-reported cost: **${usd(summary.budget.solver_reported_cost_usd)}**.`);
  lines.push(`- The shared initial phase covered ${summary.budget.shared_initial_tasks ?? 0} tasks and used ${(summary.budget.shared_initial_tokens ?? 0).toLocaleString("en-US")} solver tokens (${usd(summary.budget.shared_initial_solver_cost_usd)}).`);
  const totalEstimate = summary.budget.estimated_total_cost_usd ?? (summary.budget.solver_reported_cost_usd + t.judge_cost_estimate_usd);
  lines.push(`- Estimated combined provider cost: **${usd(totalEstimate)}** (solver-reported spend plus the conservative judge estimate).`);
  if (Number.isFinite(summary.budget.observed_key_usage_delta_usd)) {
    lines.push(`- Observed OpenRouter key-usage delta across the run: **${usd(summary.budget.observed_key_usage_delta_usd)}** (includes solver plus judge; can include unrelated key activity, so it is an observed total, not a strict per-token invoice).`);
  } else if (Number.isFinite(summary.resume?.key_usage_delta_usd)) {
    lines.push(`- The run resumed after interruption, so the full-run key-usage delta was not captured; the resumed segment alone was ${usd(summary.resume.key_usage_delta_usd)}. Use the solver-reported plus judge estimate above for the full run.`);
  } else {
    lines.push("- Observed OpenRouter key-usage delta across the run: n/a. Use the solver-reported plus judge estimate above.");
  }
  lines.push(`- Judge cost is estimated at ${usd(JUDGE_FALLBACK_USD_PER_CALL)} per review because the MCP response exposes token usage but not a provider cost field.`);
  lines.push("");
  lines.push("## How to read the result");
  lines.push("");
  if (o.paired_n < 164) {
    lines.push("- This run is too small to support a release-wide multiplier claim. Use it to validate the harness and decide whether a full run is warranted.");
  } else if (o.exact_mcnemar_two_sided_p >= 0.05) {
    lines.push("- The paired result is not statistically conclusive at the two-sided 0.05 level. Report the observed rates and uncertainty, not a categorical win.");
  } else if (o.absolute_pass_rate_difference > 0) {
    lines.push("- The paired difference is statistically significant at the two-sided 0.05 level in this run. It still applies only to this solver, dataset, prompt, judge, and budget.");
  } else if (o.absolute_pass_rate_difference < 0) {
    lines.push("- Treatment underperformed baseline in this run and the paired difference is statistically significant at the two-sided 0.05 level. Do not claim uplift.");
  } else {
    lines.push("- There was no observed pass-rate difference; do not claim uplift.");
  }
  if (o.baseline_failures === 0) {
    lines.push("- Baseline had zero failures, so relative failure reduction and failure multipliers are unmeasurable on this run.");
  } else if (o.failure_count_ratio_baseline_over_treatment !== null) {
    lines.push(`- Exploratory failure-count ratio: baseline failures / treatment failures = **${o.failure_count_ratio_baseline_over_treatment.toFixed(2)}×**. Counts, not task-completion speed, and not a separately powered estimate.`);
  } else if (o.treatment_zero_failures && o.baseline_failures > 0) {
    lines.push("- Treatment had zero failures while baseline had failures; a finite multiplier is undefined (division by zero). Report absolute rates and the paired interval instead.");
  }
  if (o.baseline_pass_rate >= 0.9) {
    lines.push("- Baseline pass rate was at or above 90%, leaving little headroom; ceiling effects can hide or exaggerate intervention effects.");
  }
  if (b.solver_truncated_without_code + t.solver_truncated_without_code > 0) {
    lines.push("- At least one solver attempt reached max_tokens without emitting code. Those are budget-truncation outcomes, not demonstrated algorithm failures; increase the per-call ceiling before drawing a strong quality conclusion.");
  }
  lines.push("");
  lines.push("## Limits");
  lines.push("");
  lines.push("- One run per task; no repeat seeds, alternate judges, or different solver models were tested.");
  lines.push("- Equal solver-call ceilings control the largest obvious test-time-compute difference. Treatment still spends extra judge calls and sees judge feedback on its second solver turn; baseline sees generic self-review instead.");
  lines.push("- This is a harness-mediated integration: the benchmark calls `secondjudge_review` as a mandatory workflow step rather than measuring an autonomous coding agent choosing tools in a full repository session.");
  lines.push("- HumanEval is public and function-level; training exposure and saturation limit generalization to repository work and to other models.");
  lines.push("- Grading uses a separate Python subprocess with a restricted environment and timeout, not an OS-level security sandbox. Do not interpret it as a malware containment boundary.");
  lines.push("- Costs use provider-reported solver usage and a conservative judge estimate; key-usage delta is an observed run-level cross-check.");
  lines.push("");
  lines.push("## Reproduction");
  lines.push("");
  lines.push("```bash");
  lines.push("npm run build");
  lines.push("node --use-system-ca bench/outcome.mjs --pilot 16 --out bench/results/outcome-pilot");
  lines.push("node --use-system-ca bench/outcome.mjs --out bench/results/outcome-full");
  lines.push("```");
  lines.push("");
  lines.push(`Raw traces: \`${summary.config.outDir}/traces\`. Machine-readable summary: \`${summary.config.outDir}/summary.json\`.`);
  lines.push("");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const out = {
    dataset: path.join(root, DATASET.file),
    out: null,
    resume: null,
    pilot: 0,
    limit: 0,
    arm: "both",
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
    else if (arg === "--grade-timeout-ms") out.gradeTimeoutMs = Math.max(100, Number(next()) || 10_000);
    else if (arg === "--request-timeout-ms") out.requestTimeoutMs = Math.max(1000, Number(next()) || 180_000);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!["both", "baseline", "treatment"].includes(out.arm)) throw new Error(`--arm must be both, baseline, or treatment`);
  if (out.pilot && out.limit) throw new Error("Use either --pilot or --limit, not both");
  if (!Number.isFinite(out.temperature)) throw new Error("--temperature must be a number");
  return out;
}

async function runPool(items, concurrency, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async (_, workerIndex) => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await fn(items[index], index, workerIndex);
    }
  });
  await Promise.all(workers);
}

function usageFromExistingTrace(trace, budget) {
  for (const arm of Object.values(trace?.arms ?? {})) {
    const tokens = arm?.usage?.total_tokens;
    const usdEstimate = arm?.usage?.estimated_total_cost_usd;
    budget.add(Number(tokens) || 0, Number(usdEstimate) || 0);
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      "Usage: node --use-system-ca bench/outcome.mjs [--pilot N | --limit N] [--out DIR | --resume DIR] " +
        "[--concurrency N] [--max-solver-calls N] [--budget-tokens N] [--budget-usd N] [--model ID]",
    );
    return;
  }
  if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set");
  if (!fs.existsSync(serverPath)) throw new Error(`Compiled server not found at ${serverPath}; run npm run build first`);
  const apiKey = process.env.OPENROUTER_API_KEY;
  const dataset = loadDataset(opts.dataset);
  const selected = selectTasks(dataset.rows, { pilot: opts.pilot, limit: opts.limit });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = opts.resume ?? opts.out ?? path.join(root, "bench", "results", `outcome-${opts.pilot ? `pilot${opts.pilot}-` : ""}${stamp}`);
  opts.outDir = outDir;
  const traceDir = path.join(outDir, "traces");
  fs.mkdirSync(traceDir, { recursive: true });

  const config = {
    outDir,
    dataset: { repo: DATASET.repo, commit: DATASET.commit, file: path.relative(root, opts.dataset), sha256: dataset.sha256 },
    pilot: opts.pilot,
    limit: opts.limit,
    arm: opts.arm,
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
    system_prompt: SYSTEM_PROMPT,
    self_review_prompt: SELF_REVIEW_PROMPT,
    judge_feedback_prefix: JUDGE_FEEDBACK_PREFIX,
    judge_feedback_suffix: JUDGE_FEEDBACK_SUFFIX,
    judge_fallback_usd_per_call: JUDGE_FALLBACK_USD_PER_CALL,
    price_fallback_per_million: PRICE,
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
  if (opts.arm !== "baseline") {
    process.stderr.write(`Starting ${opts.concurrency} compiled Second Judge MCP client(s)...\n`);
    judgeClients = await Promise.all(
      Array.from({ length: opts.concurrency }, () => connectJudge(apiKey, opts.judgeModel)),
    );
  }
  let completedNow = 0;
  let errors = 0;
  let skippedBudget = 0;
  const todo = selected.filter((task) => existing.get(task.task_id)?.status !== "completed");
  try {
    await runPool(todo, opts.concurrency, async (task, index, workerIndex) => {
      const taskIndex = dataset.rows.findIndex((row) => row.task_id === task.task_id);
      const judgeClient = judgeClients[workerIndex % Math.max(1, judgeClients.length)] ?? null;
      const prefix = `[${String(index + 1).padStart(String(todo.length).length, " ")}/${todo.length}] ${task.task_id}`;
      const tick = performance.now();
      try {
        const trace = await runTask({ task, taskIndex, opts, apiKey, judgeClient, budget });
        trace.budget_after_task = { tokens: budget.tokens, usd: round(budget.usd, 6) };
        writeJson(taskFilePath(traceDir, task.task_id), trace);
        completedNow += 1;
        const b = trace.arms.baseline;
        const t = trace.arms.treatment;
        const status = [
          b ? `base=${b.pass ? "PASS" : "fail"}` : "",
          t ? `sj=${t.pass ? "PASS" : "fail"}${t.final_review ? `/${t.final_review.action}` : ""}` : "",
        ].filter(Boolean).join(" ");
        process.stderr.write(`${prefix} ${status} (${((performance.now() - tick) / 1000).toFixed(1)}s; run ${budget.tokens.toLocaleString("en-US")} tok)\n`);
      } catch (error) {
        if (error instanceof BudgetExceededError) {
          skippedBudget += 1;
          const trace = { task_id: task.task_id, task_index: taskIndex, status: "skipped_budget", error: error.message };
          writeJson(taskFilePath(traceDir, task.task_id), trace);
          process.stderr.write(`${prefix} SKIPPED: ${error.message}\n`);
        } else {
          errors += 1;
          const trace = {
            task_id: task.task_id,
            task_index: taskIndex,
            status: "error",
            error: String(error?.message ?? error).replace(new RegExp(apiKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "[REDACTED]"),
          };
          writeJson(taskFilePath(traceDir, task.task_id), trace);
          process.stderr.write(`${prefix} ERROR: ${trace.error}\n`);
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
    keyUsageBefore: resumeMode ? null : keyUsageBefore,
    keyUsageAfter: resumeMode ? null : keyUsageAfter,
    startedAt,
    finishedAt,
  });
  summary.resume = { completed_now: completedNow, reused: selected.length - todo.length, errors, skipped_budget: skippedBudget };
  if (resumeMode) {
    summary.resume.key_usage_delta_usd =
      Number.isFinite(keyUsageBefore) && Number.isFinite(keyUsageAfter) && keyUsageAfter >= keyUsageBefore
        ? round(keyUsageAfter - keyUsageBefore, 6)
        : null;
  }
  writeJson(path.join(outDir, "summary.json"), summary);
  fs.writeFileSync(path.join(outDir, "REPORT.md"), renderReport(summary), "utf8");
  process.stderr.write(`\nCompleted ${summary.coverage.complete_pairs}/${selected.length} pairs. Tokens ${summary.budget.counted_total_tokens.toLocaleString("en-US")}. Report: ${path.join(outDir, "REPORT.md")}\n`);
  process.stdout.write(
    JSON.stringify(
      {
        outDir,
        status: summary.status,
        paired_n: summary.outcome.paired_n,
        baseline_pass_rate: summary.outcome.baseline_pass_rate,
        treatment_pass_rate: summary.outcome.treatment_pass_rate,
        relative_failure_reduction: summary.outcome.relative_failure_reduction,
        mcnemar_p: summary.outcome.exact_mcnemar_two_sided_p,
        total_tokens: summary.budget.counted_total_tokens,
        key_usage_delta_usd: summary.budget.observed_key_usage_delta_usd,
        errors,
        skipped_budget: skippedBudget,
      },
      null,
      2,
    ) + "\n",
  );
  if (errors || skippedBudget || summary.coverage.complete_pairs !== selected.length) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error?.stack ?? error);
    process.exitCode = 1;
  });
}
