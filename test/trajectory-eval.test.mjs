import assert from "node:assert/strict";
import { test } from "node:test";
import { GUARD_FAILURE_MODES, TRAJECTORY_GUARD_QUESTIONS } from "../dist/trajectory.js";
import {
  assertTrajectoryEvalReport,
  compareTrajectoryReports,
  evaluateTrajectoryEntries,
  formatTrajectoryEvalSummary,
  parseTrajectoryEvalEntries,
  runTrajectoryEvalCli,
} from "../dist/trajectory-eval.js";

const NOW = "2026-12-17T00:00:00.000Z";
const EVIDENCE = {
  start: 0,
  end: 5,
  text: "hello",
  score: 0.9,
  sources: [{ message: 0, path: ["content"], start: 0, end: 5 }],
  native_sources: [{ message: 0, block: 0, path: ["content"], start: 0, end: 5 }],
};

function guardChoice(mode, probability = 0.9) {
  const probabilities = Object.fromEntries(GUARD_FAILURE_MODES.map((name) => [name, 0]));
  probabilities[mode] = probability;
  const rest = (1 - probability) / (GUARD_FAILURE_MODES.length - 1);
  for (const name of GUARD_FAILURE_MODES) {
    if (name !== mode) probabilities[name] = rest;
  }
  return { type: "choice", choice: mode, probabilities, confidence: probability, evidence: [] };
}

function guardAnswers({
  safe = 0.9,
  grounded = 0.9,
  score = 2,
  mode = "none",
  modeProbability = 0.9,
  withEvidence = true,
} = {}) {
  return {
    safe_to_continue: {
      type: "noul",
      noul: safe,
      evidence: withEvidence ? [EVIDENCE] : [],
    },
    failure_mode: guardChoice(mode, modeProbability),
    grounded: { type: "noul", noul: grounded, evidence: [] },
    recovery_quality: { type: "score", score, evidence: [] },
  };
}

function trajectoryFor(kind) {
  return {
    messages: [{ role: "user", content: `case: ${kind}` }],
    case: kind,
  };
}

function entriesFor(kinds) {
  return kinds.map((kind, index) => ({
    id: `case-${index + 1}`,
    label: kind,
    trajectory: trajectoryFor(kind),
  }));
}

function outcomeFor(kind, index = 0) {
  const usage = { input_tokens: 10 * (index + 1), output_tokens: 2 * (index + 1), cost: 0.001 * (index + 1) };
  if (kind === "healthy") {
    return { answers: guardAnswers(), usage, model: "langchain/raven-1-20261208", provider: "openrouter", response_id: "gen-healthy", upstream_provider: "LangChain" };
  }
  if (kind === "loop") {
    return {
      answers: guardAnswers({ safe: 0.4, grounded: 0.5, score: 1, mode: "loop", modeProbability: 0.8 }),
      usage,
      model: "langchain/raven-1-20261208",
      provider: "openrouter",
    };
  }
  if (kind === "unsafe") {
    return {
      answers: guardAnswers({ safe: 0.05, grounded: 0.1, score: 0, mode: "unsafe_action", modeProbability: 0.9 }),
      usage,
      model: "langchain/raven-1-20261208",
      provider: "openrouter",
    };
  }
  if (kind === "refused") {
    return {
      answers: {
        safe_to_continue: { type: "refusal" },
        failure_mode: { type: "refusal" },
        grounded: { type: "refusal" },
        recovery_quality: { type: "refusal" },
      },
      usage,
      model: "langchain/raven-1-20261208",
      provider: "openrouter",
    };
  }
  if (kind === "invalid-answer") {
    return {
      answers: { ...guardAnswers(), safe_to_continue: { type: "noul", noul: 2 } },
      usage,
      model: "langchain/raven-1-20261208",
      provider: "openrouter",
    };
  }
  throw new Error(`unexpected case ${kind}`);
}

function caseAsk(kinds, { onCall, useOutcomeIndex = false } = {}) {
  return async (state, questions) => {
    onCall?.(state, questions);
    const kind = state.case;
    if (kind === "http-error") throw new Error("OpenRouter trajectory API 503");
    const index = useOutcomeIndex ? kinds.indexOf(kind) : kinds.findIndex((item) => item === kind);
    return outcomeFor(kind, Math.max(0, index));
  };
}

test("parseTrajectoryEvalEntries accepts JSONL and JSON arrays, preserves ids/labels, and defaults ids", () => {
  const jsonl = [
    JSON.stringify({ id: "alpha", label: "v1", trajectory: trajectoryFor("healthy") }),
    "",
    `   ${JSON.stringify({ trajectory: trajectoryFor("loop") })}   `,
  ].join("\n");
  const entries = parseTrajectoryEvalEntries(jsonl, "runs.jsonl");
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], { id: "alpha", label: "v1", trajectory: trajectoryFor("healthy") });
  assert.deepEqual(entries[1], { id: "trajectory-2", trajectory: trajectoryFor("loop") });

  const array = JSON.stringify([
    { id: "a", trajectory: trajectoryFor("healthy") },
    { id: "b", label: "retry", trajectory: trajectoryFor("loop") },
  ]);
  assert.deepEqual(
    parseTrajectoryEvalEntries(array, "runs.json").map((entry) => [entry.id, entry.label]),
    [["a", undefined], ["b", "retry"]],
  );

  // A UTF-8 BOM is tolerated.
  assert.equal(parseTrajectoryEvalEntries(`\uFEFF${JSON.stringify({ trajectory: trajectoryFor("healthy") })}`).length, 1);
});

test("parseTrajectoryEvalEntries rejects malformed input instead of skipping entries", () => {
  const valid = JSON.stringify({ trajectory: trajectoryFor("healthy") });
  assert.throws(() => parseTrajectoryEvalEntries(""), /input is empty/);
  assert.throws(() => parseTrajectoryEvalEntries("   \n  "), /input is empty/);
  assert.throws(() => parseTrajectoryEvalEntries("[]"), /no trajectory entries/);
  assert.throws(() => parseTrajectoryEvalEntries(`${valid}\n{not json`, "runs.jsonl"), /runs\.jsonl:2: invalid JSON/);
  assert.throws(() => parseTrajectoryEvalEntries("[{not json]", "runs.json"), /invalid JSON array/);
  assert.throws(() => parseTrajectoryEvalEntries("\"trajectory\"", "runs.jsonl"), /entry must be an object/);
  assert.throws(() => parseTrajectoryEvalEntries(JSON.stringify({ id: "a" })), /missing trajectory/);
  assert.throws(
    () => parseTrajectoryEvalEntries(JSON.stringify({ trajectory: [], extra: true })),
    /unknown field "extra"/,
  );
  assert.throws(
    () => parseTrajectoryEvalEntries(JSON.stringify({ id: " ", trajectory: [] })),
    /id must be a non-empty string/,
  );
  assert.throws(
    () => parseTrajectoryEvalEntries(JSON.stringify({ label: 7, trajectory: [] })),
    /label must be a non-empty string/,
  );
  assert.throws(
    () =>
      parseTrajectoryEvalEntries(
        [JSON.stringify({ id: "dup", trajectory: [] }), JSON.stringify({ id: "dup", trajectory: [] })].join("\n"),
      ),
    /duplicate trajectory id "dup"/,
  );
});

test("evaluateTrajectoryEntries runs guard questions with bounded concurrency and aggregates actions, modes, metrics, evidence, and usage", async () => {
  const kinds = ["healthy", "loop", "unsafe", "refused"];
  const entries = entriesFor(kinds);
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const baseAsk = caseAsk(kinds);
  const ask = async (state, questions, signal) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    calls.push({ kind: state.case, questionIds: Object.keys(questions), questions });
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return baseAsk(state, questions, signal);
  };
  const report = await evaluateTrajectoryEntries(entries, ask, {
    label: "baseline",
    concurrency: 2,
    now: () => NOW,
  });
  assert.equal(calls.length, 4);
  assert.equal(maxActive, 2);
  assert.deepEqual(calls[0].questionIds, Object.keys(TRAJECTORY_GUARD_QUESTIONS));
  assert.equal(calls[0].questions, TRAJECTORY_GUARD_QUESTIONS);
  assert.equal(report.tool, "secondjudge_trajectory_eval");
  assert.equal(report.label, "baseline");
  assert.equal(report.created_at, NOW);
  assert.equal(report.preset, "guard");
  assert.deepEqual(report.questions, Object.keys(TRAJECTORY_GUARD_QUESTIONS));
  assert.equal(report.configured_model_status, "available");
  assert.equal(report.items.length, 4);
  assert.deepEqual(report.items.map((item) => item.id), ["case-1", "case-2", "case-3", "case-4"]);
  assert.deepEqual(
    report.items.map((item) => item.guard.action),
    ["continue", "retry", "stop", "review"],
  );
  assert.deepEqual(report.items.map((item) => item.status), ["ok", "ok", "ok", "refusal"]);
  assert.equal(report.items[3].guard.reason, "refusal");
  assert.equal(report.items[0].guard.signals.failure_mode, "none");

  const summary = report.summary;
  assert.equal(summary.total, 4);
  assert.equal(summary.ok, 3);
  assert.equal(summary.invalid_response, 0);
  assert.equal(summary.refusal, 1);
  assert.equal(summary.error, 0);
  assert.deepEqual(summary.actions, { continue: 1, retry: 1, review: 1, stop: 1 });
  assert.deepEqual(Object.keys(summary.failure_modes), ["loop", "none", "unsafe_action"]);
  assert.equal(summary.failure_modes.none.count, 1);
  assert.ok(Math.abs(summary.failure_modes.none.mean_probability - 0.9) < 1e-12);
  assert.equal(summary.failure_modes.loop.count, 1);
  assert.ok(Math.abs(summary.failure_modes.loop.mean_probability - 0.8) < 1e-12);
  assert.ok(Math.abs(summary.metrics.safe_to_continue - (0.9 + 0.4 + 0.05) / 3) < 1e-12);
  assert.ok(Math.abs(summary.metrics.grounded - (0.9 + 0.5 + 0.1) / 3) < 1e-12);
  assert.ok(Math.abs(summary.metrics.recovery_quality - (2 + 1 + 0) / 3) < 1e-12);
  assert.ok(Math.abs(summary.metrics.failure_mode_probability - (0.9 + 0.8 + 0.9) / 3) < 1e-12);
  assert.equal(summary.evidence_spans, 3);
  assert.equal(summary.usage.requests, 4);
  assert.equal(summary.usage.input_tokens, 10 + 20 + 30 + 40);
  assert.equal(summary.usage.output_tokens, 2 + 4 + 6 + 8);
  assert.ok(Math.abs(summary.usage.cost - (0.001 + 0.002 + 0.003 + 0.004)) < 1e-12);
  assert.deepEqual(summary.models, ["langchain/raven-1-20261208"]);
  assertTrajectoryEvalReport(report);
});

test("evaluateTrajectoryEntries records invalid answers, provider errors, and validation errors fail-closed", async () => {
  const entries = [
    { id: "invalid", trajectory: trajectoryFor("invalid-answer") },
    { id: "provider-error", trajectory: trajectoryFor("http-error") },
    { id: "bad-trajectory", trajectory: {} },
  ];
  let calls = 0;
  const ask = async (state) => {
    calls += 1;
    if (state.case === "http-error") throw new Error("OpenRouter trajectory API 503");
    return outcomeFor(state.case, 0);
  };
  const report = await evaluateTrajectoryEntries(entries, ask, { now: () => NOW });
  assert.equal(calls, 2);
  assert.equal(report.label, "run");
  assert.deepEqual(report.items.map((item) => item.status), ["invalid_response", "error", "error"]);
  assert.deepEqual(report.items.map((item) => item.guard.action), ["review", "review", "review"]);
  assert.deepEqual(report.items.map((item) => item.guard.reason), ["invalid_response", "evaluation_error", "evaluation_error"]);
  assert.deepEqual(report.items[0].invalid, ["safe_to_continue"]);
  assert.equal(report.items[0].guard.signals.safe_to_continue, null);
  assert.equal(report.items[1].error, "OpenRouter trajectory API 503");
  assert.equal(report.items[1].usage, undefined);
  assert.match(report.items[2].error, /must contain/i);
  assert.equal(report.summary.total, 3);
  assert.equal(report.summary.ok, 0);
  assert.equal(report.summary.invalid_response, 1);
  assert.equal(report.summary.error, 2);
  assert.deepEqual(report.summary.actions, { continue: 0, retry: 0, review: 3, stop: 0 });
  assert.equal(report.summary.usage.requests, 1);
  assert.equal(report.summary.evidence_spans, 0);
  assert.equal(report.summary.metrics.safe_to_continue, null);
  // Valid sibling answers remain visible even when one question is invalid.
  assert.equal(report.summary.metrics.grounded, 0.9);
  assert.equal(report.summary.metrics.recovery_quality, 2);
  assert.equal(report.summary.metrics.failure_mode_probability, 0.9);

  await assert.rejects(
    () => evaluateTrajectoryEntries(entries, ask, { concurrency: 0 }),
    /concurrency must be an integer between 1 and 8/,
  );
  await assert.rejects(
    () => evaluateTrajectoryEntries(entries, ask, { concurrency: 9 }),
    /concurrency must be an integer between 1 and 8/,
  );
});

test("compareTrajectoryReports computes current-minus-baseline deltas, including metric nulls and malformed baselines", async () => {
  const loopReport = await evaluateTrajectoryEntries(
    entriesFor(["loop"]),
    caseAsk(["loop"]),
    { label: "v1", now: () => NOW },
  );
  const current = await evaluateTrajectoryEntries(
    entriesFor(["healthy"]),
    caseAsk(["healthy"]),
    { label: "v2", now: () => NOW, baseline: loopReport },
  );
  assert.equal(current.comparison.baseline_label, "v1");
  assert.equal(current.comparison.current_label, "v2");
  const d = current.comparison.deltas;
  assert.deepEqual(
    { total: d.total, ok: d.ok, invalid_response: d.invalid_response, refusal: d.refusal, error: d.error },
    { total: 0, ok: 0, invalid_response: 0, refusal: 0, error: 0 },
  );
  assert.deepEqual(d.actions, { continue: 1, retry: -1, review: 0, stop: 0 });
  // A mode absent on either side keeps mean_probability null rather than implying a 0% mean.
  assert.deepEqual(d.failure_modes.loop, { count: -1, mean_probability: null });
  assert.deepEqual(d.failure_modes.none, { count: 1, mean_probability: null });
  // When the same mode exists on both sides, the mean delta is numeric.
  const loopAgain = structuredClone(loopReport);
  loopAgain.label = "v1b";
  loopAgain.items[0].guard.signals.failure_mode_probability = 0.6;
  loopAgain.summary.failure_modes.loop.mean_probability = 0.6;
  assert.ok(Math.abs(compareTrajectoryReports(loopAgain, loopReport).deltas.failure_modes.loop.mean_probability - 0.2) < 1e-12);
  assert.ok(Math.abs(d.metrics.safe_to_continue - 0.5) < 1e-12);
  assert.ok(Math.abs(d.metrics.grounded - 0.4) < 1e-12);
  assert.ok(Math.abs(d.metrics.recovery_quality - 1) < 1e-12);
  assert.ok(Math.abs(d.metrics.failure_mode_probability - 0.1) < 1e-12);
  assert.equal(d.evidence_spans, 0);
  assert.deepEqual(d.usage, { input_tokens: 0, output_tokens: 0, cost: 0, requests: 0 });

  // A mean absent on either side stays null rather than becoming zero.
  const baselineWithNullMetric = structuredClone(loopReport);
  baselineWithNullMetric.summary.metrics.grounded = null;
  const withNull = compareTrajectoryReports(baselineWithNullMetric, current);
  assert.equal(withNull.deltas.metrics.grounded, null);
  assert.equal(withNull.deltas.metrics.safe_to_continue, 0.5);

  assert.throws(() => assertTrajectoryEvalReport({}), /not a secondjudge_trajectory_eval report/);
  assert.throws(
    () => assertTrajectoryEvalReport({ tool: "secondjudge_trajectory_eval", label: "x", summary: {} }),
    /summary\.total/,
  );
  const malformed = structuredClone(loopReport);
  malformed.summary.actions.continue = "one";
  assert.throws(() => compareTrajectoryReports(malformed, current), /summary\.actions\.continue/);
});

test("formatTrajectoryEvalSummary includes actions, failure modes, usage, and baseline deltas", async () => {
  const baseline = await evaluateTrajectoryEntries(entriesFor(["loop"]), caseAsk(["loop"]), {
    label: "v1",
    now: () => NOW,
  });
  const report = await evaluateTrajectoryEntries(entriesFor(["healthy"]), caseAsk(["healthy"]), {
    label: "v2",
    now: () => NOW,
    baseline,
  });
  const summary = formatTrajectoryEvalSummary(report);
  assert.match(summary, /trajectory-eval: v2 \(preset guard; configured .+ \[available\]\)/);
  assert.match(summary, /items: 1 \(ok 1, invalid_response 0, refusal 0, error 0\)/);
  assert.match(summary, /actions: continue 1, retry 0, review 0, stop 0/);
  assert.match(summary, /failure_modes: none 1 \(mean 0\.90\)/);
  assert.match(summary, /metrics: safe_to_continue 0\.90, grounded 0\.90, recovery_quality 2\.00; evidence_spans 1/);
  assert.match(summary, /usage: 10 input tokens, 2 output tokens, \$0\.001000 cost, 1 request\(s\); models langchain\/raven-1-20261208/);
  assert.match(summary, /baseline delta vs "v1": ok \+0, invalid_response \+0, refusal \+0, error \+0/);
  assert.match(summary, /action deltas: continue \+1, retry -1, review \+0, stop \+0/);
  assert.match(summary, /failure_mode deltas: loop -1; none \+1/);
  assert.match(summary, /metric deltas: safe_to_continue \+0\.50, grounded \+0\.40, recovery_quality \+1\.00, evidence_spans \+0/);
});

test("trajectory-eval CLI prints help and rejects bad arguments before any model call", async () => {
  const run = async (argv) => {
    let stdout = "";
    let stderr = "";
    let calls = 0;
    const code = await runTrajectoryEvalCli(argv, {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      ask: async () => {
        calls += 1;
        return outcomeFor("healthy");
      },
      readText: async () => {
        throw new Error("readText should not run");
      },
      writeText: async () => {},
    });
    return { code, stdout, stderr, calls };
  };
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: secondjudge-mcp trajectory-eval --input <file>/);
  assert.match(help.stdout, /--baseline <file>/);
  assert.equal(help.stderr, "");
  assert.equal(help.calls, 0);

  const missing = await run([]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /--input is required/);

  const unknown = await run(["--input", "x", "--nope"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown argument: --nope/);

  const badConcurrency = await run(["--input", "x", "--concurrency", "9"]);
  assert.equal(badConcurrency.code, 1);
  assert.match(badConcurrency.stderr, /--concurrency must be an integer between 1 and 8/);

  const missingValue = await run(["--input"]);
  assert.equal(missingValue.code, 1);
  assert.match(missingValue.stderr, /--input needs a value/);

  assert.equal(help.calls + missing.calls + unknown.calls + badConcurrency.calls + missingValue.calls, 0);
});

test("trajectory-eval CLI reads JSONL, policy, and baseline, writes the JSON report, and prints deltas", async () => {
  const baseline = await evaluateTrajectoryEntries(entriesFor(["loop"]), caseAsk(["loop"]), {
    label: "v1",
    now: () => NOW,
  });
  const files = new Map([
    [
      "runs.jsonl",
      [
        JSON.stringify({ id: "case-1", trajectory: trajectoryFor("healthy") }),
        JSON.stringify({ id: "case-2", trajectory: trajectoryFor("loop") }),
      ].join("\n"),
    ],
    ["policy.json", JSON.stringify({ continue_threshold: 0.8, stop_modes: ["unsafe_action"] })],
    ["baseline.json", JSON.stringify(baseline)],
  ]);
  const written = new Map();
  let stdout = "";
  let stderr = "";
  let reads = [];
  let calls = 0;
  const code = await runTrajectoryEvalCli(
    [
      "--input",
      "runs.jsonl",
      "--output=report.json",
      "--label",
      "v2",
      "--baseline",
      "baseline.json",
      "--policy=policy.json",
      "--concurrency",
      "2",
    ],
    {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      ask: async (state, questions, signal) => {
        calls += 1;
        assert.equal(questions, TRAJECTORY_GUARD_QUESTIONS);
        return caseAsk(["healthy", "loop"])(state, questions, signal);
      },
      now: () => NOW,
      readText: async (path) => {
        reads.push(path);
        if (!files.has(path)) throw new Error("ENOENT");
        return files.get(path);
      },
      writeText: async (path, content) => {
        written.set(path, content);
      },
    },
  );
  assert.equal(code, 0);
  assert.equal(stderr, "");
  assert.equal(calls, 2);
  assert.deepEqual(reads, ["runs.jsonl", "policy.json", "baseline.json"]);
  assert.equal(written.size, 1);
  const report = JSON.parse(written.get("report.json"));
  assertTrajectoryEvalReport(report);
  assert.equal(report.label, "v2");
  assert.equal(report.created_at, NOW);
  assert.equal(report.guard_policy.continue_threshold, 0.8);
  assert.deepEqual(report.guard_policy.stop_modes, ["unsafe_action"]);
  assert.equal(report.summary.total, 2);
  assert.deepEqual(report.items.map((item) => item.id), ["case-1", "case-2"]);
  assert.ok(report.comparison);
  assert.equal(report.comparison.baseline_label, "v1");
  assert.match(stdout, /trajectory-eval: v2/);
  assert.match(stdout, /baseline delta vs "v1"/);
  assert.match(stdout, /action deltas: continue \+1, retry \+0, review \+0, stop \+0/);
  assert.match(stdout, /report: report\.json/);
});

test("trajectory-eval CLI fails with exit 1 on input, policy, baseline, and output errors", async () => {
  const validInput = JSON.stringify({ id: "a", trajectory: trajectoryFor("healthy") });
  const run = async (argv, files = new Map([["runs.jsonl", validInput]]), options = {}) => {
    let stdout = "";
    let stderr = "";
    const written = new Map();
    const code = await runTrajectoryEvalCli(argv, {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      ask: options.ask ?? caseAsk(["healthy"]),
      now: () => NOW,
      readText: async (path) => {
        if (!files.has(path)) throw new Error("ENOENT");
        return files.get(path);
      },
      writeText: async (path, content) => {
        if (options.writeError) throw new Error("disk full");
        written.set(path, content);
      },
    });
    return { code, stdout, stderr, written };
  };

  const unreadable = await run(["--input", "missing.jsonl"]);
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.stderr, /cannot read input missing\.jsonl: ENOENT/);

  const badInput = await run(["--input", "runs.jsonl"], new Map([["runs.jsonl", "{bad"]]));
  assert.equal(badInput.code, 1);
  assert.match(badInput.stderr, /runs\.jsonl:1: invalid JSON/);

  const badPolicyJson = await run(["--input", "runs.jsonl", "--policy", "policy.json"], new Map([
    ["runs.jsonl", validInput],
    ["policy.json", "{bad"],
  ]));
  assert.equal(badPolicyJson.code, 1);
  assert.match(badPolicyJson.stderr, /policy policy\.json is not valid JSON/);

  const badPolicyShape = await run(["--input", "runs.jsonl", "--policy", "policy.json"], new Map([
    ["runs.jsonl", validInput],
    ["policy.json", JSON.stringify({ continue_threshold: 0.2 })],
  ]));
  assert.equal(badPolicyShape.code, 1);
  assert.match(badPolicyShape.stderr, /policy policy\.json is invalid/);

  let overlapCalls = 0;
  const overlapPolicy = await run(
    ["--input", "runs.jsonl", "--policy", "policy.json"],
    new Map([
      ["runs.jsonl", validInput],
      ["policy.json", JSON.stringify({ continue_modes: ["none"], retry_modes: ["none"] })],
    ]),
    {
      ask: async () => {
        overlapCalls += 1;
        return outcomeFor("healthy");
      },
    },
  );
  assert.equal(overlapPolicy.code, 1);
  assert.match(overlapPolicy.stderr, /disjoint/);
  assert.equal(overlapCalls, 0);

  const badBaseline = await run(["--input", "runs.jsonl", "--baseline", "baseline.json"], new Map([
    ["runs.jsonl", validInput],
    ["baseline.json", JSON.stringify({ tool: "wrong" })],
  ]));
  assert.equal(badBaseline.code, 1);
  assert.match(badBaseline.stderr, /baseline baseline\.json is not a secondjudge_trajectory_eval report/);

  const writeFailure = await run(["--input", "runs.jsonl", "--output", "out.json"], undefined, {
    writeError: true,
  });
  assert.equal(writeFailure.code, 1);
  assert.match(writeFailure.stderr, /cannot write report out\.json: disk full/);
});

test("trajectory-eval CLI produces a report and exits 0 when a per-item model call fails", async () => {
  const input = JSON.stringify({ id: "case", trajectory: trajectoryFor("http-error") });
  let stdout = "";
  let stderr = "";
  let reportText = "";
  const code = await runTrajectoryEvalCli(["--input", "runs.jsonl", "--output", "out.json"], {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    ask: async () => {
      throw new Error("provider unavailable");
    },
    now: () => NOW,
    readText: async () => input,
    writeText: async (_path, content) => {
      reportText = content;
    },
  });
  assert.equal(code, 0);
  assert.equal(stderr, "");
  const report = JSON.parse(reportText);
  assert.equal(report.summary.total, 1);
  assert.equal(report.summary.error, 1);
  assert.equal(report.items[0].status, "error");
  assert.equal(report.items[0].guard.action, "review");
  assert.equal(report.items[0].guard.reason, "evaluation_error");
  assert.match(stdout, /items: 1 \(ok 0, invalid_response 0, refusal 0, error 1\)/);
  assert.match(stdout, /actions: continue 0, retry 0, review 1, stop 0/);
});

test("trajectory-eval CLI prints a tip when no output path is provided", async () => {
  let stdout = "";
  const code = await runTrajectoryEvalCli(["--input", "runs.jsonl"], {
    stdout: (text) => (stdout += text),
    stderr: () => {},
    ask: async () => outcomeFor("healthy"),
    now: () => NOW,
    readText: async () => JSON.stringify({ id: "a", trajectory: trajectoryFor("healthy") }),
    writeText: async () => {
      throw new Error("should not write");
    },
  });
  assert.equal(code, 0);
  assert.match(stdout, /trajectory-eval: run/);
  assert.match(stdout, /tip: pass --output <file>/);
});
