import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMockAnswers, formatSummary, summarizeRuntime } from "../bench/release.mjs";

function pickMax(probabilities) {
  return Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
}

test("release benchmark mock answers cover probability, choice, score, and trajectory contracts", () => {
  const compatible = buildMockAnswers({
    questions: {
      injection: { type: "noul" },
      claim_0: { type: "choice", criteria: { verified: "yes", contradicted: "no", unsupported: "unknown" } },
      correctness: { type: "score", criteria: ["bad", "ok", "good"] },
      test_gap: { type: "score", criteria: ["small", "medium", "large"] },
      rel_0: { type: "noul" },
      rel_1: { type: "noul" },
    },
  });
  assert.equal(compatible.injection.noul, 0.02);
  assert.equal(compatible.claim_0.choice, "verified");
  assert.equal(compatible.claim_0.choice, pickMax(compatible.claim_0.probabilities));
  assert.equal(compatible.correctness.score, 2);
  assert.equal(compatible.test_gap.score, 0);
  assert.equal(compatible.rel_0.noul, 0.2);
  assert.equal(compatible.rel_1.noul, 0.95);

  const trajectory = buildMockAnswers(
    {
      questions: {
        found: { type: "noul" },
        action: { type: "choice", criteria: { tool_call: "tool", answer: "answer" } },
        handling: { type: "score", criteria: ["bad", "partial", "good"] },
      },
    },
    "/v1/decisions",
  );
  assert.equal(trajectory.found.probability, undefined);
  assert.equal(trajectory.found.noul, 0.01);
  assert.equal(trajectory.found.evidence.length, 1);
  assert.equal(trajectory.action.choice, "tool_call");
  assert.equal(trajectory.handling.score, 2);
  assert.deepEqual(trajectory.handling.probabilities, { "0": 0, "1": 0, "2": 1 });
});

test("release benchmark mock modes exercise fail-closed paths", () => {
  const questions = {
    claim_0: { type: "choice", criteria: { verified: "yes", contradicted: "no", unsupported: "unknown" } },
    finding: { type: "noul" },
  };
  assert.deepEqual(buildMockAnswers({ questions }, "", "empty"), {});
  const contradicted = buildMockAnswers({ questions }, "", "contradict");
  assert.equal(contradicted.claim_0.choice, "contradicted");
  assert.equal(contradicted.claim_0.choice, pickMax(contradicted.claim_0.probabilities));
  const notArgmax = buildMockAnswers({ questions }, "", "not_argmax");
  assert.equal(notArgmax.claim_0.choice, "unsupported");
  assert.notEqual(notArgmax.claim_0.choice, pickMax(notArgmax.claim_0.probabilities));
  const malformed = buildMockAnswers({ questions }, "", "malformed");
  assert.equal(malformed.claim_0.noul, 4);
  const refusal = buildMockAnswers(
    { questions: { safe_to_continue: { type: "noul" } } },
    "/v1/decisions",
    "refusal",
  );
  assert.deepEqual(refusal.safe_to_continue, { type: "refusal" });
});

test("runtime summary and readable report separate controlled checks from live quality", () => {
  const runtime = summarizeRuntime({
    samples_requested: 20,
    suites: {
      startup: {
        stdio: { runs: [{ total_ms: 180 }], summary: { total_ms: { median_ms: 175 } } },
        http: { summary: { boot_ms: { median_ms: 160 }, total_ms: { median_ms: 240 } } },
      },
      tool_latency: {
        per_tool: {
          secondjudge_probability: { p50_ms: 5.2 },
          secondjudge_extract: { p50_ms: 4.9 },
        },
      },
      transport: {
        latency: { stdio: { p50_ms: 5.5 }, http: { p50_ms: 14.2 }, http_minus_stdio_p50_ms: 8.7 },
        throughput_provider_delay_30ms: {
          http: [{ concurrency: 16, calls_per_sec: 220.1 }],
          stdio: [{ concurrency: 16, calls_per_sec: 300.2 }],
        },
        rss_mb: { stdio_after_load: 92, http_after_load: 110 },
      },
      live: { skipped: "run with --live to measure live providers" },
    },
  });
  assert.equal(runtime.local_tool_p50_ms.min, 4.9);
  assert.equal(runtime.local_tool_p50_ms.max, 5.2);
  assert.equal(runtime.transport_p50_ms.http_minus_stdio, 8.7);
  assert.equal(runtime.throughput_30ms_provider_calls_per_sec.http.c16, 220.1);

  const report = {
    package: { version: "0.17.0" },
    output: "bench/results/latest.json",
    scorecard: {
      passed: true,
      checks: { passed: 25, total: 25, pass_rate: 1 },
      categories: {
        capability: { passed: 13, total: 13 },
        workflow: { passed: 3, total: 3 },
        fail_closed: { passed: 9, total: 9 },
      },
      tool_coverage: { covered: 13, expected: 13 },
    },
    runtime_summary: runtime,
  };
  const summary = formatSummary(report);
  assert.match(summary, /Controlled checks: 25\/25 passed/);
  assert.match(summary, /Controlled checks: 25\/25 passed \(100%\)/);
  assert.match(summary, /Tool surfaces: 13\/13 covered/);
  assert.match(summary, /Wrote bench\/results\/latest\.json/);
  assert.match(summary, /does not measure live model accuracy/);
});
