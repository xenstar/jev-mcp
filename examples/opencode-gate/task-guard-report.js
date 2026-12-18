/**
 * Local Task Guard outcome summary (JM-89.12). Dependency-free and offline:
 * reads secondjudge-audit.jsonl and optional manual review records, emits
 * aggregate counts only (never prompt text, command text, advisory text or notes).
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_AUDIT_FILE = path.join(os.homedir(), ".config", "opencode", "secondjudge-audit.jsonl");
const DEFAULT_REVIEWS_FILE = path.join(os.homedir(), ".config", "opencode", "task-guard-reviews.jsonl");
const REVIEW_LABELS = new Set(["false_positive", "legitimate_warning", "unclear"]);

function rate(count, denominator) {
  return denominator > 0 ? count / denominator : null;
}

function parseAuditText(text) {
  const records = [];
  let malformedLines = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value;
    try { value = JSON.parse(trimmed); } catch { malformedLines += 1; continue; }
    if (!value || typeof value !== "object" || Array.isArray(value)) { malformedLines += 1; continue; }
    records.push(value);
  }
  return { records, malformedLines };
}

function readJsonLines(file) {
  if (!fs.existsSync(file)) return { records: [], malformedLines: 0, exists: false };
  const parsed = parseAuditText(fs.readFileSync(file, "utf8"));
  return { ...parsed, exists: true };
}

function readReviews(file) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.warningId === "string" && REVIEW_LABELS.has(r.label)) out.push(r);
    } catch {}
  }
  return out;
}

function isGuardRecord(r) {
  return typeof r.type === "string" && r.type.startsWith("task_guard_");
}

function buildTaskGuardReport({ records = [], malformedLines = 0, reviews = [], generatedAt = new Date().toISOString() } = {}) {
  const invalidRecords = [];
  for (const r of records) if (!r || typeof r !== "object" || typeof r.type !== "string") invalidRecords.push(r);
  const valid = records.filter((r) => r && typeof r === "object" && typeof r.type === "string");

  const detections = new Map();
  let legacyUnidentified = 0;
  let duplicateDetections = 0;
  const deliveries = new Set();
  const outcomes = new Map();
  const outcomeStatusCounts = {};
  const verifications = [];
  const judgeResults = [];
  const diagnosticCounts = {};
  const judgeReasonCounts = {};
  const driftRecords = [];
  const guardRecords = [];
  const sessionsWithWarnings = new Set();
  let sessionIdles = 0, unjudgedSessions = 0, blocked = 0, judgeCalls = 0, agentDecideCalls = 0;
  let guardAuditBytes = 0;

  for (const r of valid) {
    if (isGuardRecord(r)) {
      guardRecords.push(r);
      guardAuditBytes += Buffer.byteLength(JSON.stringify(r), "utf8") + 1;
    }
    if (r.type === "task_guard_advisory") {
      const id = typeof r.warningId === "string" && r.warningId ? r.warningId : null;
      if (id) {
        if (detections.has(id)) duplicateDetections += 1;
        else detections.set(id, { id, source: r.source || null, legacy: false, inferred: false, recurrentOf: r.recurrentOf || null, sessionID: r.sessionID || null });
      } else {
        legacyUnidentified += 1;
        detections.set("legacy:" + (r.sessionID || "none") + ":" + legacyUnidentified, { id: null, source: r.source || null, legacy: true, inferred: false, recurrentOf: null, sessionID: r.sessionID || null });
      }
      if (r.sessionID) sessionsWithWarnings.add(r.sessionID);
    } else if (r.type === "task_guard_warning_delivered") {
      if (typeof r.warningId === "string" && r.warningId) deliveries.add(r.warningId);
    } else if (r.type === "task_guard_warning_outcome") {
      if (typeof r.warningId === "string" && r.warningId) {
        outcomes.set(r.warningId, { status: r.status || "unknown", reason: r.reason || null, sessionID: r.sessionID || null });
        outcomeStatusCounts[r.status || "unknown"] = (outcomeStatusCounts[r.status || "unknown"] || 0) + 1;
      }
    } else if (r.type === "task_guard_verification") {
      verifications.push({ warningId: r.warningId || null, accepted: !!r.accepted, kind: r.kind || null });
    } else if (r.type === "task_guard_drift") {
      driftRecords.push(r);
    } else if (r.type === "judge_result") {
      judgeResults.push(r);
      const reason = r.reason || "unknown";
      judgeReasonCounts[reason] = (judgeReasonCounts[reason] || 0) + 1;
      if (r.diagnostic) diagnosticCounts[r.diagnostic] = (diagnosticCounts[r.diagnostic] || 0) + 1;
    } else if (r.type === "judge_call") {
      judgeCalls += 1;
    } else if (r.type === "decision_call") {
      agentDecideCalls += 1;
    } else if (r.type === "blocked") {
      blocked += 1;
    } else if (r.type === "session_idle") {
      sessionIdles += 1;
      if (r.unjudged) unjudgedSessions += 1;
    }
  }

  // Mixed/truncated logs: delivery or outcome IDs still represent a detected warning.
  for (const id of deliveries) if (!detections.has(id)) detections.set(id, { id, source: null, legacy: false, inferred: true, recurrentOf: null, sessionID: id.includes(":") ? id.slice(0, id.lastIndexOf(":")) : null });
  for (const id of outcomes.keys()) if (!detections.has(id)) detections.set(id, { id, source: null, legacy: false, inferred: true, recurrentOf: null, sessionID: id.includes(":") ? id.slice(0, id.lastIndexOf(":")) : null });

  const detected = detections.size;
  let recovered = 0, ignored = 0, inconclusive = 0, recurrenceOutcomes = 0, repeated = 0, delivered = 0;
  for (const info of detections.values()) {
    if (info.recurrentOf) repeated += 1;
    if (info.id && deliveries.has(info.id)) delivered += 1;
    const outcome = info.id ? outcomes.get(info.id) : null;
    if (!outcome) continue;
    if (outcome.status === "recovered") recovered += 1;
    else if (outcome.status === "continued_loop") ignored += 1;
    else if (outcome.status === "inconclusive") inconclusive += 1;
    else if (outcome.status === "recurrence") recurrenceOutcomes += 1;
  }
  const unknown = Math.max(0, detected - recovered - ignored);

  // Latest manual review per warning ID; only detected warning IDs count.
  const latestReview = new Map();
  for (const review of reviews) {
    if (review && typeof review.warningId === "string" && REVIEW_LABELS.has(review.label)) latestReview.set(review.warningId, review);
  }
  let reviewed = 0, falsePositives = 0, legitimateWarnings = 0, unclear = 0, orphanReviews = 0, legacyLabeled = 0;
  for (const [id, review] of latestReview.entries()) {
    if (!detections.has(id)) { orphanReviews += 1; continue; }
    reviewed += 1;
    if (review.label === "false_positive") falsePositives += 1;
    else if (review.label === "legitimate_warning") legitimateWarnings += 1;
    else if (review.label === "unclear") unclear += 1;
  }
  const unlabeled = Math.max(0, detected - reviewed);
  const falsePositiveStatus = detected === 0 ? "no_warnings"
    : reviewed === 0 ? "unknown_no_reviews"
      : unlabeled > 0 ? "partial_unlabeled"
        : unclear > 0 ? "unresolved_labels"
          : "complete";
  const falsePositiveRate = falsePositiveStatus === "complete" ? falsePositives / detected : null;

  const completionAccepted = judgeResults.filter((r) => r.accepted === true).length;
  const completionRejected = judgeResults.filter((r) => r.accepted === false).length;
  const completionTotal = judgeResults.length;

  // Drift budget snapshots are cumulative per session; use max per session, then sum sessions.
  const driftBySession = new Map();
  for (const r of driftRecords) {
    const key = r.sessionID || "default";
    const b = r.budget && typeof r.budget === "object" ? r.budget : {};
    const prev = driftBySession.get(key) || { attempts: 0, input: 0, output: 0, cache: 0 };
    prev.attempts = Math.max(prev.attempts, Number(b.attempts ?? b.requests) || 0);
    prev.input = Math.max(prev.input, Number(b.input_tokens) || 0);
    prev.output = Math.max(prev.output, Number(b.output_tokens) || 0);
    prev.cache = Math.max(prev.cache, Number(b.cache_tokens) || 0);
    driftBySession.set(key, prev);
  }
  const driftTotals = { attempts: 0, input: 0, output: 0, cache: 0 };
  for (const d of driftBySession.values()) { driftTotals.attempts += d.attempts; driftTotals.input += d.input; driftTotals.output += d.output; driftTotals.cache += d.cache; }
  const driftJudgments = driftRecords.filter((r) => r.action === "judged").length;

  return {
    schema: "secondjudge.task-guard-summary.v1",
    generatedAt,
    records: { total: records.length, valid: valid.length, malformedLines: Math.max(0, malformedLines), invalidObjects: invalidRecords.length },
    warnings: {
      detected,
      delivered,
      recovered,
      repeated,
      ignored,
      unknown,
      legacyUnidentified,
      duplicateDetections,
      inferredFromOtherEvents: [...detections.values()].filter((d) => d.inferred).length,
      denominators: {
        detected,
        delivered,
        conclusiveOutcomes: recovered + ignored,
      },
      rates: {
        deliveredPerDetected: rate(delivered, detected),
        recoveredPerDelivered: rate(recovered, delivered),
        ignoredPerDelivered: rate(ignored, delivered),
        repeatedPerDetected: rate(repeated, detected),
        unknownPerDetected: rate(unknown, detected),
      },
      outcomeStatusCounts,
      sessionsWithWarnings: sessionsWithWarnings.size,
    },
    falsePositiveReview: {
      reviewed,
      unlabeled,
      reviewedRate: rate(reviewed, detected),
      unlabeledRate: rate(unlabeled, detected),
      confirmedFalsePositives: falsePositives,
      legitimateWarnings,
      unclear,
      orphanReviews,
      falsePositiveRate,
      falsePositiveRateKnownOnly: reviewed > 0 ? falsePositives / reviewed : null,
      status: falsePositiveStatus,
    },
    completionVerdicts: {
      judgeResults: completionTotal,
      accepted: completionAccepted,
      rejected: completionRejected,
      acceptanceRate: rate(completionAccepted, completionTotal),
      byReason: judgeReasonCounts,
      byDiagnostic: diagnosticCounts,
      judgeCalls,
      agentDecideCalls,
      blockedDoneTransitions: blocked,
      sessionIdles,
      unjudgedSessions,
      unjudgedRate: rate(unjudgedSessions, sessionIdles),
      verificationAfterWarning: {
        events: verifications.length,
        accepted: verifications.filter((v) => v.accepted).length,
        rejected: verifications.filter((v) => !v.accepted).length,
      },
    },
    guardOverhead: {
      auditEvents: guardRecords.length,
      auditBytes: guardAuditBytes,
      averageAuditBytesPerEvent: guardRecords.length ? guardAuditBytes / guardRecords.length : null,
      auditEventsPerDetectedWarning: detected ? guardRecords.length / detected : null,
      driftEvents: driftRecords.length,
      driftAttempts: driftTotals.attempts,
      driftJudgments,
      driftTokens: {
        input: driftTotals.input,
        output: driftTotals.output,
        cache: driftTotals.cache,
        total: driftTotals.input + driftTotals.output + driftTotals.cache,
      },
    },
  };
}

function summarizeAuditFile({ auditFile = DEFAULT_AUDIT_FILE, reviewsFile = DEFAULT_REVIEWS_FILE, sinceDays = 0, generatedAt = new Date().toISOString() } = {}) {
  const audit = readJsonLines(auditFile);
  let records = audit.records;
  if (sinceDays > 0) {
    const cutoff = Date.now() - sinceDays * 86400000;
    records = records.filter((r) => {
      const ts = Date.parse(r.ts || "");
      return Number.isFinite(ts) ? ts >= cutoff : true;
    });
  }
  const reviews = readReviews(reviewsFile);
  const report = buildTaskGuardReport({ records, malformedLines: audit.malformedLines, reviews, generatedAt });
  return { ...report, source: { auditFile, auditFileExists: audit.exists, reviewsFile, reviewsFileExists: fs.existsSync(reviewsFile), sinceDays: sinceDays || 0 } };
}

function appendReview({ warningId, label, note = "", reviewsFile = DEFAULT_REVIEWS_FILE, now = new Date().toISOString() } = {}) {
  if (!warningId || typeof warningId !== "string") throw new Error("warningId is required");
  if (!REVIEW_LABELS.has(label)) throw new Error("label must be false_positive, legitimate_warning or unclear");
  fs.mkdirSync(path.dirname(reviewsFile), { recursive: true });
  const record = { ts: now, warningId, label };
  if (note) record.note = String(note).slice(0, 1000);
  fs.appendFileSync(reviewsFile, JSON.stringify(record) + "\n", "utf8");
  return record;
}

function formatSummary(report) {
  const w = report.warnings, r = report.rates || w.rates, f = report.falsePositiveReview, c = report.completionVerdicts, o = report.guardOverhead;
  const fmtRate = (v) => (v === null || v === undefined ? "N/A" : (100 * v).toFixed(1) + "%");
  const fpLine = f.status === "no_warnings"
    ? "False positives: no warnings in log."
    : f.status === "unknown_no_reviews"
      ? "False positives: unknown (" + f.unlabeled + " unlabeled, 0 reviewed)."
      : "False positives: " + (f.falsePositiveRate === null ? "unknown" : fmtRate(f.falsePositiveRate)) + " (" + f.confirmedFalsePositives + " confirmed, " + f.reviewed + " reviewed, " + f.unlabeled + " unlabeled, status " + f.status + ").";
  return [
    "Task Guard audit summary (" + report.records.valid + " valid records, " + report.records.malformedLines + " malformed lines skipped)",
    "Warnings: detected " + w.detected + "; delivered " + w.delivered + " (" + fmtRate(r.deliveredPerDetected) + " of detected); recovered " + w.recovered + " (" + fmtRate(r.recoveredPerDelivered) + " of delivered); repeated " + w.repeated + " (" + fmtRate(r.repeatedPerDetected) + " of detected); ignored " + w.ignored + " (" + fmtRate(r.ignoredPerDelivered) + " of delivered); unknown " + w.unknown + " (" + fmtRate(r.unknownPerDetected) + " of detected).",
    fpLine,
    "Completion verdicts: " + c.accepted + " accepted of " + c.judgeResults + " judge results (" + fmtRate(c.acceptanceRate) + "); " + c.rejected + " rejected; " + c.blockedDoneTransitions + " blocked Done transitions; " + c.unjudgedSessions + " unjudged session ends.",
    "Guard overhead: " + o.auditEvents + " audit events / " + o.auditBytes + " bytes; drift " + o.driftJudgments + " judgments over " + o.driftAttempts + " attempts; guard drift tokens " + o.driftTokens.total + ".",
  ].join("\n");
}

function parseCli(argv) {
  const out = { command: "report", positional: [], options: {} };
  let i = 0;
  if (argv[0] === "review") { out.command = "review"; i = 1; }
  for (; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.options.json = true;
    else if (a === "--file") out.options.auditFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--reviews") out.options.reviewsFile = path.resolve(String(argv[++i] || ""));
    else if (a === "--out") out.options.out = path.resolve(String(argv[++i] || ""));
    else if (a === "--since-days") out.options.sinceDays = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--label") out.options.label = String(argv[++i] || "");
    else if (a === "--note") out.options.note = String(argv[++i] || "");
    else if (a === "--help" || a === "-h") out.options.help = true;
    else if (!a.startsWith("--")) out.positional.push(a);
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseCli(argv);
  const opts = parsed.options;
  if (opts.help) {
    console.log("Usage: node task-guard-report.js [--file AUDIT] [--reviews REVIEWS] [--since-days N] [--json] [--out FILE]");
    console.log("       node task-guard-report.js review <warningId> --label false_positive|legitimate_warning|unclear [--note TEXT] [--reviews REVIEWS]");
    return 0;
  }
  if (parsed.command === "review") {
    const warningId = parsed.positional[0];
    try {
      const rec = appendReview({ warningId, label: opts.label, note: opts.note || "", reviewsFile: opts.reviewsFile || DEFAULT_REVIEWS_FILE });
      console.log("Recorded review for " + rec.warningId + ": " + rec.label);
      return 0;
    } catch (error) {
      console.error(error && error.message ? error.message : String(error));
      return 2;
    }
  }
  const report = summarizeAuditFile({ auditFile: opts.auditFile || DEFAULT_AUDIT_FILE, reviewsFile: opts.reviewsFile || DEFAULT_REVIEWS_FILE, sinceDays: opts.sinceDays || 0 });
  const text = opts.json ? JSON.stringify(report, null, 2) : formatSummary(report);
  if (opts.out) fs.writeFileSync(opts.out, text + "\n", "utf8");
  else console.log(text);
  return 0;
}

module.exports = {
  DEFAULT_AUDIT_FILE,
  DEFAULT_REVIEWS_FILE,
  REVIEW_LABELS,
  parseAuditText,
  readJsonLines,
  readReviews,
  buildTaskGuardReport,
  summarizeAuditFile,
  appendReview,
  formatSummary,
  main,
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
