import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = path.join(root, "examples", "opencode-gate", "task-guard-report.js");
const require = createRequire(import.meta.url);
const reportLib = require("../examples/opencode-gate/task-guard-report.js");

test("JM-89.12 mixed legacy and new records produce counts, denominators and no prompt/secret leakage", () => {
  const records = [
    { ts: "2026-12-18T10:00:00Z", type: "task_guard_started", sessionID: "s", objective: "SECRET_PROMPT do the thing" },
    { ts: "2026-12-18T10:00:01Z", type: "task_guard_advisory", sessionID: "old", source: "local", text: "SECRET_LEGACY_TEXT sk-secret-old" },
    { ts: "2026-12-18T10:00:02Z", type: "task_guard_advisory", sessionID: "s", source: "local", text: "SECRET_ADV_TEXT sk-secret-1", warningId: "s:w1", warningType: "repeated_failure" },
    { ts: "2026-12-18T10:00:03Z", type: "task_guard_advisory", sessionID: "s", source: "local", text: "SECRET_ADV_TEXT 2", warningId: "s:w2", warningType: "cycle" },
    { ts: "2026-12-18T10:00:04Z", type: "task_guard_advisory", sessionID: "s", source: "drift", text: "SECRET_ADV_TEXT 3", warningId: "s:w3", warningType: "drift_refocus" },
    { ts: "2026-12-18T10:00:05Z", type: "task_guard_advisory", sessionID: "s", source: "local", text: "SECRET_ADV_TEXT 4", warningId: "s:w4", warningType: "repeated_failure", recurrentOf: "s:w1" },
    ...["s:w1", "s:w2", "s:w3", "s:w4"].map((id) => ({ ts: "2026-12-18T10:00:06Z", type: "task_guard_warning_delivered", sessionID: "s", warningId: id, warningType: "x" })),
    { ts: "2026-12-18T10:00:07Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w1", status: "recovered", reason: "changed_approach_then_relevant_success" },
    { ts: "2026-12-18T10:00:08Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w2", status: "continued_loop", reason: "repeated_anomaly_after_warning" },
    { ts: "2026-12-18T10:00:09Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w3", status: "inconclusive", reason: "window_expired" },
    { ts: "2026-12-18T10:00:10Z", type: "task_guard_verification", sessionID: "s", warningId: "s:w1", kind: "gate", accepted: true },
    { ts: "2026-12-18T10:00:11Z", type: "task_guard_verification", sessionID: "s", warningId: "s:w2", kind: "verify", accepted: false },
    { ts: "2026-12-18T10:00:12Z", type: "task_guard_drift", sessionID: "s", action: "unavailable", budget: { attempts: 2, requests: 2, input_tokens: 80, output_tokens: 10, cache_tokens: 0 } },
    { ts: "2026-12-18T10:00:13Z", type: "task_guard_drift", sessionID: "s", action: "judged", budget: { attempts: 4, requests: 4, input_tokens: 120, output_tokens: 15, cache_tokens: 5 } },
    { ts: "2026-12-18T10:00:14Z", type: "judge_result", sessionID: "s", kind: "gate", accepted: true, reason: "auto_accepted" },
    { ts: "2026-12-18T10:00:15Z", type: "judge_result", sessionID: "s", kind: "verify", accepted: false, reason: "missing_or_malformed_result", diagnostic: "malformed_result_payload" },
    { ts: "2026-12-18T10:00:16Z", type: "judge_call", sessionID: "s", kind: "gate" },
    { ts: "2026-12-18T10:00:17Z", type: "judge_call", sessionID: "s", kind: "verify" },
    { ts: "2026-12-18T10:00:18Z", type: "decision_call", sessionID: "s" },
    { ts: "2026-12-18T10:00:19Z", type: "blocked", sessionID: "s" },
    { ts: "2026-12-18T10:00:20Z", type: "session_idle", sessionID: "s", unjudged: true },
    { ts: "2026-12-18T10:00:21Z", type: "session_idle", sessionID: "s", unjudged: false },
  ];
  const report = reportLib.buildTaskGuardReport({ records, malformedLines: 2, reviews: [] });
  const w = report.warnings;
  assert.equal(w.detected, 5, "4 identified new warnings plus 1 legacy unidentified");
  assert.equal(w.delivered, 4);
  assert.equal(w.recovered, 1);
  assert.equal(w.repeated, 1);
  assert.equal(w.ignored, 1);
  assert.equal(w.unknown, 3);
  assert.equal(w.legacyUnidentified, 1);
  assert.equal(w.denominators.detected, 5);
  assert.equal(w.denominators.delivered, 4);
  assert.equal(w.denominators.conclusiveOutcomes, 2);
  assert.equal(w.rates.deliveredPerDetected, 0.8);
  assert.equal(w.rates.recoveredPerDelivered, 0.25);
  assert.equal(w.rates.ignoredPerDelivered, 0.25);
  assert.equal(w.rates.repeatedPerDetected, 0.2);
  assert.equal(w.rates.unknownPerDetected, 0.6);
  assert.equal(w.outcomeStatusCounts.recovered, 1);
  assert.equal(w.outcomeStatusCounts.continued_loop, 1);
  assert.equal(w.outcomeStatusCounts.inconclusive, 1);
  const fp = report.falsePositiveReview;
  assert.equal(fp.reviewed, 0);
  assert.equal(fp.unlabeled, 5);
  assert.equal(fp.confirmedFalsePositives, 0);
  assert.equal(fp.falsePositiveRate, null, "no reviews must not imply zero false positives");
  assert.equal(fp.status, "unknown_no_reviews");
  const c = report.completionVerdicts;
  assert.equal(c.judgeResults, 2);
  assert.equal(c.accepted, 1);
  assert.equal(c.rejected, 1);
  assert.equal(c.acceptanceRate, 0.5);
  assert.equal(c.byReason.missing_or_malformed_result, 1);
  assert.equal(c.byDiagnostic.malformed_result_payload, 1);
  assert.equal(c.blockedDoneTransitions, 1);
  assert.equal(c.sessionIdles, 2);
  assert.equal(c.unjudgedSessions, 1);
  assert.equal(c.agentDecideCalls, 1);
  assert.equal(c.verificationAfterWarning.events, 2);
  assert.equal(c.verificationAfterWarning.accepted, 1);
  assert.equal(c.verificationAfterWarning.rejected, 1);
  const o = report.guardOverhead;
  assert.equal(o.driftEvents, 2);
  assert.equal(o.driftAttempts, 4);
  assert.equal(o.driftJudgments, 1);
  assert.equal(o.driftTokens.input, 120);
  assert.equal(o.driftTokens.output, 15);
  assert.equal(o.driftTokens.cache, 5);
  assert.equal(o.driftTokens.total, 140);
  assert.ok(o.auditBytes > 0);
  assert.equal(o.auditEvents, 17);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes("SECRET_PROMPT"), false);
  assert.equal(serialized.includes("SECRET_LEGACY_TEXT"), false);
  assert.equal(serialized.includes("SECRET_ADV_TEXT"), false);
  assert.equal(serialized.includes("sk-secret"), false);
  assert.equal(serialized.includes("do the thing"), false);

  const empty = reportLib.buildTaskGuardReport({ records: [], malformedLines: 0, reviews: [] });
  assert.equal(empty.warnings.detected, 0);
  assert.equal(empty.warnings.rates.deliveredPerDetected, null);
  assert.equal(empty.warnings.rates.recoveredPerDelivered, null);
  assert.equal(empty.falsePositiveReview.status, "no_warnings");
  assert.equal(empty.falsePositiveReview.falsePositiveRate, null);
  assert.equal(empty.completionVerdicts.acceptanceRate, null);
  assert.equal(empty.guardOverhead.averageAuditBytesPerEvent, null);
  const parsed = reportLib.parseAuditText('{"type":"x"}\nnot json\n[1,2]\n\n');
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.malformedLines, 2);
});

function baseAuditLines() {
  const ids = ["s:w1", "s:w2", "s:w3", "s:w4"];
  const rows = [];
  for (const id of ids) rows.push({ ts: "2026-12-18T10:00:00Z", type: "task_guard_advisory", sessionID: "s", source: "local", warningId: id, text: "SECRET_COMMAND" });
  for (const id of ids) rows.push({ ts: "2026-12-18T10:00:01Z", type: "task_guard_warning_delivered", sessionID: "s", warningId: id });
  rows.push({ ts: "2026-12-18T10:00:02Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w1", status: "recovered" });
  rows.push({ ts: "2026-12-18T10:00:02Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w2", status: "continued_loop" });
  rows.push({ ts: "2026-12-18T10:00:02Z", type: "task_guard_warning_outcome", sessionID: "s", warningId: "s:w3", status: "inconclusive" });
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

test("JM-89.12 manual review by warning ID keeps reviewed and unlabeled counts separate and never turns unresolved into zero false positives", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-task-guard-report-"));
  const auditFile = path.join(dir, "audit.jsonl");
  const reviewsFile = path.join(dir, "reviews.jsonl");
  fs.writeFileSync(auditFile, baseAuditLines(), "utf8");
  const run = (args) => spawnSync(process.execPath, [reportPath, ...args], { cwd: root, encoding: "utf8", timeout: 30000 });
  try {
    let r = run(["review", "s:w1", "--label", "legitimate_warning", "--reviews", reviewsFile]);
    assert.equal(r.status, 0, r.stderr);
    r = run(["review", "s:w2", "--label", "false_positive", "--reviews", reviewsFile]);
    assert.equal(r.status, 0, r.stderr);
    // s:w4 is an unresolved warning left without a review; s:w3 is unreviewed.
    r = run(["--file", auditFile, "--reviews", reviewsFile, "--json"]);
    assert.equal(r.status, 0, r.stderr);
    let report = JSON.parse(r.stdout);
    assert.equal(report.warnings.detected, 4);
    assert.equal(report.warnings.recovered, 1);
    assert.equal(report.warnings.ignored, 1);
    assert.equal(report.warnings.unknown, 2);
    assert.equal(report.falsePositiveReview.reviewed, 2);
    assert.equal(report.falsePositiveReview.unlabeled, 2);
    assert.equal(report.falsePositiveReview.confirmedFalsePositives, 1);
    assert.equal(report.falsePositiveReview.legitimateWarnings, 1);
    assert.equal(report.falsePositiveReview.falsePositiveRate, null);
    assert.equal(report.falsePositiveReview.falsePositiveRateKnownOnly, 0.5);
    assert.equal(report.falsePositiveReview.status, "partial_unlabeled");

    // An unclear label on the last unlabeled warning prevents a complete rate.
    r = run(["review", "s:w3", "--label", "legitimate_warning", "--reviews", reviewsFile]);
    assert.equal(r.status, 0);
    r = run(["review", "s:w4", "--label", "unclear", "--reviews", reviewsFile]);
    assert.equal(r.status, 0);
    r = run(["--file", auditFile, "--reviews", reviewsFile, "--json"]);
    report = JSON.parse(r.stdout);
    assert.equal(report.falsePositiveReview.reviewed, 4);
    assert.equal(report.falsePositiveReview.unlabeled, 0);
    assert.equal(report.falsePositiveReview.unclear, 1);
    assert.equal(report.falsePositiveReview.status, "unresolved_labels");
    assert.equal(report.falsePositiveReview.falsePositiveRate, null);

    // Latest review wins; legitimate warnings are not counted as false positives.
    r = run(["review", "s:w4", "--label", "legitimate_warning", "--reviews", reviewsFile]);
    assert.equal(r.status, 0);
    r = run(["--file", auditFile, "--reviews", reviewsFile, "--json"]);
    report = JSON.parse(r.stdout);
    assert.equal(report.falsePositiveReview.status, "complete");
    assert.equal(report.falsePositiveReview.confirmedFalsePositives, 1);
    assert.equal(report.falsePositiveReview.legitimateWarnings, 3);
    assert.equal(report.falsePositiveReview.falsePositiveRate, 0.25);
    assert.equal(JSON.stringify(report).includes("SECRET_COMMAND"), false);

    const bad = run(["review", "s:w1", "--label", "not-a-label", "--reviews", reviewsFile]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /false_positive/);

    const text = run(["--file", auditFile, "--reviews", reviewsFile]);
    assert.equal(text.status, 0);
    assert.match(text.stdout, /False positives:/);
    assert.equal(text.stdout.includes("SECRET_COMMAND"), false);

    const missing = run(["--file", path.join(dir, "missing.jsonl"), "--json"]);
    assert.equal(missing.status, 0);
    const emptyReport = JSON.parse(missing.stdout);
    assert.equal(emptyReport.warnings.detected, 0);
    assert.equal(emptyReport.falsePositiveReview.status, "no_warnings");
    assert.equal(emptyReport.falsePositiveReview.falsePositiveRate, null);
    const emptyText = run(["--file", path.join(dir, "missing.jsonl")]);
    assert.equal(emptyText.status, 0);
    assert.match(emptyText.stdout, /no warnings/i);
    assert.match(emptyText.stdout, /accepted of 0 judge results/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
