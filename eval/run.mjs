// Phase 3 evaluation runner.
//
// Runs the curated direct decision suites and the MCP tool end-to-end fixtures
// against each configured model through OpenRouter's Decisions API. Requires
// OPENROUTER_API_KEY in the process environment; the key is never printed or
// written to results. Results go to eval/results/phase3-latest.json.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { MODELS, noulBatches, classifyBatches, scoreBatches, mcpCases } from "./fixtures.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SERVER_PATH = path.join(ROOT, "dist", "index.js");
const OUT_PATH = path.join(ROOT, "eval", "results", "phase3-latest.json");
const OPENROUTER_URL = "https://openrouter.ai/api/alpha/decisions";
const API_KEY = process.env.OPENROUTER_API_KEY;
const PROB_SUM_TOL = 0.01 + 1e-12;
const SCORE_MEAN_TOL = 0.02 + 1e-12;

if (!API_KEY) {
  console.error("OPENROUTER_API_KEY is not set.");
  process.exit(1);
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const clampProb = (p) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const round = (n, digits = 4) => (isNum(n) ? Number(n.toFixed(digits)) : n);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
};
const sanitize = (text) => String(text ?? "").replace(/sk-or-[A-Za-z0-9_-]+/g, "[redacted]").replace(/inf_[A-Za-z0-9_-]+/g, "[redacted]");

// ── Direct request builders (mirroring the tool prompts) ────────────────────
function buildNoulRequest(batch) {
  const state = {
    propositions: batch.items.map((item, index) => ({ id: `p${index}`, text: item.text })),
    context: batch.context ? [{ id: "ctx", text: batch.context }] : null,
  };
  const questions = {};
  batch.items.forEach((item, index) => {
    const id = `p${index}`;
    questions[`p_${id}`] = {
      type: "noul",
      instructions: `proposition \`${id}\`: ${item.text}`,
      criteria: {
        true: "The proposition is likely true, given the supplied context (when present) and general knowledge",
        false: "The proposition is likely not true",
      },
    };
  });
  return { state, questions };
}

function buildClassifyRequest(batch) {
  const state = {
    purpose: batch.purpose,
    context: batch.context ?? null,
    classes: batch.classes.map((c) => ({ id: c.key, description: c.description })),
  };
  const questions = {};
  batch.items.forEach((item, index) => {
    const id = `i${index}`;
    questions[id] = {
      type: "choice",
      instructions: `Which class does this item belong to? Item: ${JSON.stringify({ id, text: item.text })}`,
      criteria: Object.fromEntries(batch.classes.map((c) => [c.key, null])),
    };
  });
  return { state, questions };
}

function buildScoreRequest(batch) {
  const state = {
    request: batch.request,
    context: batch.context ?? null,
    candidates: batch.candidates.map((c, index) => ({ id: `c${index}`, text: c.text })),
  };
  const questions = {};
  batch.candidates.forEach((c, index) => {
    const id = `c${index}`;
    questions[id] = {
      type: "score",
      instructions: `Evaluate how well candidate \`${id}\` satisfies the request.`,
      criteria: batch.levels,
    };
  });
  return { state, questions };
}

// ── Per-item evaluators ─────────────────────────────────────────────────────
function evalNoul(item, answer) {
  const valid = answer && answer.type === "noul" && isNum(answer.noul) && answer.noul >= 0 && answer.noul <= 1;
  if (!valid) return { valid: false, reason: "invalid_noul" };
  const p = answer.noul;
  const y = item.gold;
  const pred = p >= 0.5 ? 1 : 0;
  return {
    valid: true,
    prob: p,
    pred,
    correct: pred === y,
    brier: (p - y) ** 2,
    log_loss: -(y * Math.log(clampProb(p)) + (1 - y) * Math.log(clampProb(1 - p))),
  };
}

function evalChoice(item, batch, answer) {
  const keys = batch.classes.map((c) => c.key);
  const expected = new Set(keys);
  const probs = answer?.probabilities;
  const baseValid =
    answer && answer.type === "choice" && expected.has(answer.choice) &&
    probs && typeof probs === "object" && !Array.isArray(probs) &&
    Object.keys(probs).length === expected.size && Object.keys(probs).every((k) => expected.has(k)) &&
    Object.values(probs).every((p) => isNum(p) && p >= 0 && p <= 1) &&
    Math.abs(Object.values(probs).reduce((a, b) => a + b, 0) - 1) <= PROB_SUM_TOL;
  const valid = baseValid && probs[answer.choice] >= Math.max(...Object.values(probs)) - 1e-9;
  if (!valid) return { valid: false, reason: "invalid_choice" };
  const y = item.gold;
  const pGold = probs[y];
  return {
    valid: true,
    pred: answer.choice,
    correct: answer.choice === y,
    confidence: probs[answer.choice],
    p_gold: pGold,
    probabilities: probs,
    brier: keys.reduce((sum, k) => sum + (probs[k] - (k === y ? 1 : 0)) ** 2, 0),
    log_loss: -Math.log(clampProb(pGold)),
  };
}

function evalScore(item, batch, answer) {
  if (!answer || answer.type !== "score" || !isNum(answer.score) || answer.score < 0 || answer.score > 2) {
    return { valid: false, reason: "invalid_score" };
  }
  let probs = null;
  if (answer.probabilities != null) {
    const keys = ["0", "1", "2"];
    const p = answer.probabilities;
    const shapeValid = p && typeof p === "object" && !Array.isArray(p) &&
      Object.keys(p).length === 3 && keys.every((k) => Object.hasOwn(p, k)) &&
      keys.every((k) => isNum(p[k]) && p[k] >= 0 && p[k] <= 1) &&
      Math.abs(keys.reduce((s, k) => s + p[k], 0) - 1) <= PROB_SUM_TOL;
    if (!shapeValid) return { valid: false, reason: "invalid_score_probabilities" };
    const expectedScore = keys.reduce((s, k) => s + Number(k) * p[k], 0);
    if (Math.abs(expectedScore - answer.score) > SCORE_MEAN_TOL) return { valid: false, reason: "score_probability_mismatch" };
    probs = p;
  }
  const level = Math.max(0, Math.min(2, Math.round(answer.score)));
  const y = item.gold;
  const out = {
    valid: true,
    score: answer.score,
    pred_level: level,
    correct: level === y,
    ordinal_mae: Math.abs(answer.score - y),
  };
  if (probs) {
    const pGold = probs[String(y)];
    out.brier = ["0", "1", "2"].reduce((sum, k) => sum + (probs[k] - (k === String(y) ? 1 : 0)) ** 2, 0);
    out.log_loss = -Math.log(clampProb(pGold));
    out.probabilities = probs;
  }
  return out;
}

// ── OpenRouter call with bounded retry on transient statuses ────────────────
async function callDecisions(model, payload) {
  const started = performance.now();
  try {
    const response = await fetch(OPENROUTER_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/xenstar/second-judge",
        "X-Title": "secondjudge-mcp-phase3-eval",
      },
      body: JSON.stringify({ model, ...payload }),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: response.status, ok: response.ok, json, text: sanitize(text), ms: performance.now() - started };
  } catch (error) {
    return { status: 0, ok: false, json: null, error: sanitize(String(error)), ms: performance.now() - started };
  }
}

async function callWithRetry(model, payload) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    last = await callDecisions(model, payload);
    if (last.ok) return last;
    if (last.status === 429 || last.status >= 500) {
      await sleep(800 * (attempt + 1));
      continue;
    }
    return last;
  }
  return last;
}

function errorMessage(result) {
  return sanitize(result.json?.error?.message ?? result.error ?? result.text ?? "request failed").slice(0, 300);
}

// ── Direct suite per model ──────────────────────────────────────────────────
function directItems(batch, suite) {
  if (suite === "noul") {
    return batch.items.map((item, index) => ({ key: `p_p${index}`, item }));
  }
  if (suite === "choice") {
    return batch.items.map((item, index) => ({ key: `i${index}`, item }));
  }
  return batch.candidates.map((item, index) => ({ key: `c${index}`, item }));
}

async function runDirectOnce(modelSpec, runIndex) {
  const result = {
    run: runIndex,
    id: modelSpec.id,
    label: modelSpec.label,
    baseline: Boolean(modelSpec.baseline),
    status: "ok",
    blocked_reason: null,
    calls: [],
    items: [],
  };

  const suites = [
    { name: "noul", batches: noulBatches, build: buildNoulRequest, evaluate: (item, batch, answer) => evalNoul(item, answer) },
    { name: "choice", batches: classifyBatches, build: buildClassifyRequest, evaluate: (item, batch, answer) => evalChoice(item, batch, answer) },
    { name: "score", batches: scoreBatches, build: buildScoreRequest, evaluate: (item, batch, answer) => evalScore(item, batch, answer) },
  ];

  let stop = false;
  for (const suite of suites) {
    if (stop) break;
    for (const batch of suite.batches) {
      const payload = suite.build(batch);
      const response = await callWithRetry(modelSpec.id, payload);
      const entry = {
        run: runIndex,
        suite: suite.name,
        batch: batch.id,
        status: response.status,
        ok: response.ok,
        ms: Math.round(response.ms),
      };
      result.calls.push(entry);

      if (!response.ok) {
        const message = errorMessage(response);
        entry.error = message;
        const blocked = /allowed providers/i.test(message) || /does not exist/i.test(message);
        if (blocked) {
          result.status = "blocked";
          result.blocked_reason = message;
          stop = true;
          break;
        }
        for (const { key, item } of directItems(batch, suite.name)) {
          result.items.push({ run: runIndex, suite: suite.name, batch: batch.id, key, gold: item.gold, valid: false, reason: "request_failed" });
        }
        continue;
      }

      const body = response.json ?? {};
      entry.model = body.model;
      entry.provider = body.provider;
      entry.usage = body.usage ?? null;
      entry.cost = isNum(body.usage?.cost) ? body.usage.cost : null;
      const answers = body.answers && typeof body.answers === "object" ? body.answers : {};

      for (const { key, item } of directItems(batch, suite.name)) {
        const evaluated = suite.evaluate(item, batch, answers[key]);
        const goldLabel = item.gold;
        result.items.push({
          run: runIndex,
          suite: suite.name,
          batch: batch.id,
          key,
          gold: goldLabel,
          ...evaluated,
        });
      }
    }
  }

  if (result.status === "ok") {
    result.metrics = summarizeDirect(result);
  }
  return result;
}

async function runDirect(modelSpec, repeats) {
  const runs = [];
  for (let run = 0; run < repeats; run++) {
    const one = await runDirectOnce(modelSpec, run);
    runs.push(one);
    if (one.status === "blocked") {
      return { ...one, status: "blocked", blocked_reason: one.blocked_reason, runs };
    }
  }
  const combined = {
    id: modelSpec.id,
    label: modelSpec.label,
    baseline: Boolean(modelSpec.baseline),
    status: "ok",
    repeats,
    runs,
    calls: runs.flatMap((r) => r.calls),
    items: runs.flatMap((r) => r.items),
  };
  combined.metrics = summarizeDirect(combined);
  combined.run_summaries = runs.map((r) => r.metrics);
  return combined;
}

function summarizeDirect(result) {
  const items = result.items;
  const suite = (name) => items.filter((it) => it.suite === name);
  const valid = (arr) => arr.filter((it) => it.valid);
  const brierItems = (arr) => arr.filter((it) => it.valid && isNum(it.brier));
  const metricsFor = (arr) => {
    const v = valid(arr);
    const withBrier = brierItems(arr);
    return {
      n: arr.length,
      valid: v.length,
      accuracy: v.length ? v.filter((it) => it.correct).length / v.length : null,
      brier: withBrier.length ? mean(withBrier.map((it) => it.brier)) : null,
      log_loss: withBrier.length ? mean(withBrier.map((it) => it.log_loss)) : null,
      brier_coverage: withBrier.length,
    };
  };

  const noul = metricsFor(suite("noul"));
  noul.mean_probability = mean(valid(suite("noul")).map((it) => it.prob));

  const choice = metricsFor(suite("choice"));
  choice.mean_confidence = mean(valid(suite("choice")).map((it) => it.confidence));

  const scoreItems = suite("score");
  const scoreValid = valid(scoreItems);
  const scoreWithBrier = brierItems(scoreItems);
  const score = {
    n: scoreItems.length,
    valid: scoreValid.length,
    accuracy: scoreValid.length ? scoreValid.filter((it) => it.correct).length / scoreValid.length : null,
    ordinal_mae: scoreValid.length ? mean(scoreValid.map((it) => it.ordinal_mae)) : null,
    brier: scoreWithBrier.length ? mean(scoreWithBrier.map((it) => it.brier)) : null,
    log_loss: scoreWithBrier.length ? mean(scoreWithBrier.map((it) => it.log_loss)) : null,
    brier_coverage: scoreWithBrier.length,
  };

  const okCalls = result.calls.filter((c) => c.ok);
  const costs = okCalls.map((c) => c.cost).filter(isNum);
  const totalCost = costs.reduce((a, b) => a + b, 0);
  const latencies = okCalls.map((c) => c.ms);
  const validCount = valid(items).length;

  return {
    noul,
    choice,
    score,
    overall: {
      items: items.length,
      valid: validCount,
      failure_rate: items.length ? (items.length - validCount) / items.length : null,
      calls: result.calls.length,
      successful_calls: okCalls.length,
      total_cost_usd: totalCost,
      cost_per_1k_items_usd: items.length ? (totalCost / items.length) * 1000 : null,
      latency_mean_ms: mean(latencies),
      latency_median_ms: quantile(latencies, 0.5),
      latency_p90_ms: quantile(latencies, 0.9),
    },
  };
}

// ── MCP end-to-end suite ────────────────────────────────────────────────────
function toolPayload(result) {
  const text = result?.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function caseTotal(testCase) {
  if (testCase.id === "secondjudge_probability") return testCase.gold.length;
  if (testCase.id === "secondjudge_verify" || testCase.id === "secondjudge_classify") return testCase.gold.length;
  if (testCase.id === "secondjudge_decide") return 1;
  if (testCase.id === "secondjudge_extract") return Object.keys(testCase.gold).length;
  return 1;
}

function evaluateMcpCase(testCase, body) {
  if (!body) return { status: "error", correct: 0, total: 1, detail: "no JSON payload" };
  if (testCase.id === "secondjudge_probability") {
    const results = Array.isArray(body.results) ? body.results : [];
    const rows = results.map((r, index) => {
      const p = r.probability;
      const ok = isNum(p) && ((p >= 0.5 ? 1 : 0) === testCase.gold[index]);
      return { valid: isNum(p), ok, brier: isNum(p) ? (p - testCase.gold[index]) ** 2 : null };
    });
    return {
      status: rows.some((r) => !r.valid) ? "invalid_response" : "ok",
      correct: rows.filter((r) => r.ok).length,
      total: testCase.gold.length,
      detail: { brier: mean(rows.filter((r) => r.valid).map((r) => r.brier)), probabilities: results.map((r) => r.probability) },
    };
  }
  if (testCase.id === "secondjudge_verify") {
    const results = Array.isArray(body.results) ? body.results : [];
    const verdicts = results.map((r) => r.verdict);
    const invalid = results.some((r) => r.status === "invalid_response" || r.verdict === "unknown");
    return {
      status: invalid ? "invalid_response" : "ok",
      correct: verdicts.filter((v, i) => v === testCase.gold[i]).length,
      total: testCase.gold.length,
      detail: { verdicts },
    };
  }
  if (testCase.id === "secondjudge_classify") {
    const results = Array.isArray(body.results) ? body.results : [];
    const labels = results.map((r) => r.classification);
    const invalid = results.some((r) => r.status === "invalid_response");
    return {
      status: invalid ? "invalid_response" : "ok",
      correct: labels.filter((label, i) => label === testCase.gold[i]).length,
      total: testCase.gold.length,
      detail: { classifications: labels },
    };
  }
  if (testCase.id === "secondjudge_decide") {
    const rec = body.recommendation ?? {};
    return {
      status: rec.status === "invalid_response" ? "invalid_response" : "ok",
      correct: rec.selected === testCase.gold ? 1 : 0,
      total: 1,
      detail: { selected: rec.selected, confidence: rec.confidence ?? null },
    };
  }
  if (testCase.id === "secondjudge_extract") {
    const results = Array.isArray(body.results) ? body.results : [];
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    const checks = Object.entries(testCase.gold).map(([field, expected]) => {
      const row = byId[field];
      return { field, value: row?.value ?? null, expected, ok: row?.value === expected && row?.status !== "invalid_response" };
    });
    return {
      status: checks.some((c) => c.value === null && c.ok === false) ? "invalid_response" : "ok",
      correct: checks.filter((c) => c.ok).length,
      total: checks.length,
      detail: { checks },
    };
  }
  return { status: "error", correct: 0, total: 1, detail: "unknown case" };
}

async function runMcpOnce(modelSpec, runIndex) {
  const results = [];
  const client = new Client({ name: "secondjudge-mcp-phase3-eval", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    env: {
      // StdioClientTransport replaces the child environment; forward TLS/CA
      // settings (for example NODE_OPTIONS=--use-system-ca) when present.
      ...Object.fromEntries(
        ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]
          .filter((name) => process.env[name])
          .map((name) => [name, process.env[name]]),
      ),
      SECONDJUDGE_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: API_KEY,
      SECONDJUDGE_MCP_MODEL: modelSpec.id,
    },
  });
  await client.connect(transport);
  try {
    for (const testCase of mcpCases) {
      const started = performance.now();
      try {
        const response = await client.callTool({ name: testCase.tool, arguments: testCase.args });
        const ms = performance.now() - started;
        if (response.isError) {
          results.push({
            run: runIndex,
            tool: testCase.tool,
            ms: Math.round(ms),
            status: "error",
            correct: 0,
            total: caseTotal(testCase),
            detail: sanitize(response.content?.[0]?.text ?? "tool error").slice(0, 300),
          });
          continue;
        }
        const body = toolPayload(response);
        const evaluated = evaluateMcpCase(testCase, body);
        results.push({
          run: runIndex,
          tool: testCase.tool,
          ms: Math.round(ms),
          provider: body?.provider ?? null,
          model: body?.model ?? null,
          model_status: body?.model_status ?? null,
          ...evaluated,
        });
      } catch (error) {
        results.push({
          run: runIndex,
          tool: testCase.tool,
          ms: Math.round(performance.now() - started),
          status: "error",
          correct: 0,
          total: caseTotal(testCase),
          detail: sanitize(String(error)).slice(0, 300),
        });
      }
    }
  } finally {
    await client.close();
  }
  return { run: runIndex, cases: results };
}

async function runMcpSuite(modelSpec, repeats) {
  const runs = [];
  for (let run = 0; run < repeats; run++) {
    try {
      runs.push(await runMcpOnce(modelSpec, run));
    } catch (error) {
      runs.push({
        run,
        cases: mcpCases.map((testCase) => ({
          run,
          tool: testCase.tool,
          ms: 0,
          status: "error",
          correct: 0,
          total: caseTotal(testCase),
          detail: sanitize(String(error)).slice(0, 300),
        })),
      });
    }
  }
  const allCases = runs.flatMap((r) => r.cases);
  const cases = mcpCases.map((testCase) => {
    const rows = allCases.filter((c) => c.tool === testCase.tool);
    const okRows = rows.filter((c) => c.status === "ok");
    const bad = rows.filter((c) => c.status !== "ok");
    const status = bad.length === 0
      ? "ok"
      : bad.some((c) => c.status === "error")
        ? "error"
        : "invalid_response";
    return {
      tool: testCase.tool,
      runs: rows.length,
      ok_runs: okRows.length,
      error_runs: rows.filter((c) => c.status === "error").length,
      invalid_runs: rows.filter((c) => c.status === "invalid_response").length,
      status,
      answered_correct: okRows.reduce((sum, c) => sum + c.correct, 0),
      answered_total: okRows.reduce((sum, c) => sum + c.total, 0),
      correct: rows.reduce((sum, c) => sum + c.correct, 0),
      total: rows.reduce((sum, c) => sum + c.total, 0),
      mean_ms: mean(rows.map((c) => c.ms)),
      attempts: rows.map((c) => ({
        run: c.run,
        status: c.status,
        correct: c.correct,
        total: c.total,
        ms: c.ms,
        model_status: c.model_status ?? null,
        detail: c.detail,
      })),
    };
  });
  const correct = cases.reduce((sum, c) => sum + c.correct, 0);
  const total = cases.reduce((sum, c) => sum + c.total, 0);
  const okCases = allCases.filter((c) => c.status === "ok");
  const answeredCorrect = okCases.reduce((sum, c) => sum + c.correct, 0);
  const answeredTotal = okCases.reduce((sum, c) => sum + c.total, 0);
  return {
    status: "ok",
    repeats,
    cases,
    answered_correct: answeredCorrect,
    answered_total: answeredTotal,
    answered_accuracy: answeredTotal ? answeredCorrect / answeredTotal : null,
    correct,
    total,
    accuracy: total ? correct / total : null,
    tool_runs: allCases.length,
    error_runs: allCases.filter((c) => c.status === "error").length,
    invalid_runs: allCases.filter((c) => c.status === "invalid_response").length,
    invalid_or_error_tools: allCases.filter((c) => c.status !== "ok").length,
    latency_mean_ms: mean(okCases.map((c) => c.ms)),
    latency_median_ms: quantile(okCases.map((c) => c.ms), 0.5),
  };
}

// ── Paired comparison against the Jev baseline ──────────────────────────────
function itemKey(it) {
  return `${it.run ?? 0}:${it.suite}:${it.batch}:${it.key}`;
}

function topLabel(it) {
  if (it.suite === "noul") return it.valid ? (it.prob >= 0.5 ? "true" : "false") : "invalid";
  if (it.suite === "choice") return it.valid ? it.pred : "invalid";
  if (it.suite === "score") return it.valid ? String(it.pred_level) : "invalid";
  return "invalid";
}

function compareWithBaseline(baseline, candidate) {
  if (!baseline?.metrics || candidate.status !== "ok" || !candidate.metrics) return null;
  const baseItems = new Map(baseline.items.map((it) => [itemKey(it), it]));
  const bySuite = {};
  for (const suite of ["noul", "choice", "score"]) {
    let compared = 0, agreed = 0, better = 0, equal = 0, worse = 0;
    for (const it of candidate.items.filter((x) => x.suite === suite)) {
      const base = baseItems.get(itemKey(it));
      if (!base) continue;
      compared++;
      if (topLabel(it) === topLabel(base)) agreed++;
      if (it.valid && base.valid && isNum(it.brier) && isNum(base.brier)) {
        if (Math.abs(it.brier - base.brier) <= 1e-9) equal++;
        else if (it.brier < base.brier) better++;
        else worse++;
      }
    }
    const allCompared = candidate.items;
    void allCompared;
    bySuite[suite] = { compared, agreed, agreement_rate: compared ? agreed / compared : null, brier_better: better, brier_equal: equal, brier_worse: worse };
  }
  let totalCompared = 0, totalAgreed = 0;
  for (const it of candidate.items) {
    const base = baseItems.get(itemKey(it));
    if (!base) continue;
    totalCompared++;
    if (topLabel(it) === topLabel(base)) totalAgreed++;
  }
  return {
    baseline: baseline.label,
    overall_agreement_rate: totalCompared ? totalAgreed / totalCompared : null,
    by_suite: bySuite,
  };
}

// ── Main ────────────────────────────────────────────────────────────────────
const modelsArg = process.argv.find((a) => a.startsWith("--models="));
const repeatsArg = process.argv.find((a) => a.startsWith("--repeats="));
const REPEATS = repeatsArg ? Math.max(1, Number(repeatsArg.slice("--repeats=".length)) || 1) : 3;
const selectedModels = modelsArg
  ? MODELS.filter((m) => modelsArg.slice("--models=".length).split(",").includes(m.id))
  : MODELS;

const startedAt = new Date().toISOString();
const modelResults = [];
for (const modelSpec of selectedModels) {
  console.log(`\n=== ${modelSpec.label} (${modelSpec.id}) ===`);
  const direct = await runDirect(modelSpec, REPEATS);
  if (direct.status === "blocked") {
    console.log(`BLOCKED: ${direct.blocked_reason}`);
    modelResults.push({ ...direct, mcp: { status: "blocked" }, comparison_to_baseline: null });
    continue;
  }
  const m = direct.metrics;
  console.log(
    `direct: noul brier=${round(m.noul.brier)} logloss=${round(m.noul.log_loss)} acc=${round(m.noul.accuracy)} | ` +
    `choice acc=${round(m.choice.accuracy)} brier=${round(m.choice.brier)} logloss=${round(m.choice.log_loss)} | ` +
    `score acc=${round(m.score.accuracy)} mae=${round(m.score.ordinal_mae)} brier=${round(m.score.brier)} | ` +
    `valid=${m.overall.valid}/${m.overall.items} cost=$${m.overall.total_cost_usd.toFixed(6)} ` +
    `medianMs=${Math.round(m.overall.latency_median_ms ?? 0)}`,
  );
  console.log("running MCP e2e suite...");
  let mcp;
  try {
    mcp = await runMcpSuite(modelSpec, REPEATS);
    console.log(`mcp e2e: answered ${mcp.answered_correct}/${mcp.answered_total} across ${mcp.tool_runs} tool runs (${mcp.error_runs} error, ${mcp.invalid_runs} invalid; strict ${mcp.correct}/${mcp.total}), mean ${Math.round(mcp.latency_mean_ms)}ms`);
  } catch (error) {
    mcp = { status: "error", error: sanitize(String(error)).slice(0, 300), cases: [], correct: 0, total: 0 };
    console.log(`mcp e2e error: ${mcp.error}`);
  }
  modelResults.push({ ...direct, mcp, comparison_to_baseline: null });
}

const baseline = modelResults.find((m) => m.baseline);
if (baseline && baseline.status === "ok") {
  for (const model of modelResults) {
    if (model.baseline || model.status !== "ok") continue;
    model.comparison_to_baseline = compareWithBaseline(baseline, model);
  }
}

const output = {
  generated_at: startedAt,
  suite: "phase3",
  repeats: REPEATS,
  models: modelResults,
};
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2) + "\n");

console.log("\n=== Summary ===");
for (const m of modelResults) {
  if (m.status !== "ok") {
    console.log(`${m.label}: BLOCKED - ${m.blocked_reason}`);
    continue;
  }
  const s = m.metrics;
  console.log(
    `${m.label}: noul ${s.noul.valid}/${s.noul.n} valid brier ${round(s.noul.brier)} acc ${round(s.noul.accuracy)}; ` +
    `choice acc ${round(s.choice.accuracy)} brier ${round(s.choice.brier)}; score acc ${round(s.score.accuracy)} mae ${round(s.score.ordinal_mae)}; ` +
    `cost/1k $${(s.overall.cost_per_1k_items_usd ?? 0).toFixed(5)}; median ${Math.round(s.overall.latency_median_ms ?? 0)}ms; MCP answered ${m.mcp.answered_accuracy == null ? "n/a" : round(m.mcp.answered_accuracy)} (errors ${m.mcp.error_runs ?? 0}/${m.mcp.tool_runs ?? 0})`,
  );
  if (m.comparison_to_baseline) {
    const c = m.comparison_to_baseline;
    console.log(`  vs ${c.baseline}: overall agreement ${round(c.overall_agreement_rate)}; ` +
      Object.entries(c.by_suite).map(([k, v]) => `${k} agree ${round(v.agreement_rate)} (brier better/equal/worse ${v.brier_better}/${v.brier_equal}/${v.brier_worse})`).join("; "));
  }
}
console.log(`\nWrote ${OUT_PATH}`);
