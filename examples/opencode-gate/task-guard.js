/**
 * Lightweight, dependency-free local Task Guard state for the OpenCode pilot.
 * No timers, polling, network calls, or transcript storage. Every string and
 * observation list is bounded; a caller may drop the returned state at any time.
 */
"use strict";

const crypto = require("node:crypto");

const MAX_TEXT = 500;
const MAX_STEP_TEXT = 180;
const MAX_OBJECTIVE = 800;
const DEFAULT_MAX_STEPS = 24;
const RECOVERY_WINDOW_STEPS = 6;
const MAX_OPEN_WARNINGS = 8;
const MAX_WARNING_HISTORY = 16;
const MAX_WARNING_OUTBOX = 32;

function clip(value, max = MAX_TEXT) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

function redact(text) {
  return String(text == null ? "" : text)
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,})\b/g, "[REDACTED]")
    .replace(/(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[EMAIL]");
}

function cleanText(value, max) {
  return redact(clip(value, max));
}

function stableValue(value, depth = 0) {
  if (depth > 4) return "[depth]";
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return cleanText(value, MAX_STEP_TEXT);
  if (Array.isArray(value)) return value.slice(0, 8).map((v) => stableValue(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort().slice(0, 16)) {
      if (/^(token|secret|password|authorization|api_?key|cookie)$/i.test(key)) { out[key] = "[REDACTED]"; continue; }
      out[key] = stableValue(value[key], depth + 1);
    }
    return out;
  }
  return cleanText(value, MAX_STEP_TEXT);
}

function stableStringify(value) {
  return JSON.stringify(stableValue(value));
}

function pickArguments(args) {
  if (args == null) return null;
  if (typeof args === "string") return args;
  const obj = args && typeof args === "object" ? args : {};
  const picked = {};
  for (const key of ["command", "cmd", "filePath", "file_path", "path", "code", "pattern", "query", "script", "workdir", "cwd"]) {
    if (obj[key] !== undefined) picked[key] = obj[key];
  }
  if (Object.keys(picked).length === 0) {
    for (const key of Object.keys(obj).sort().slice(0, 12)) {
      if (/token|secret|password|authorization|api_?key|cookie/i.test(key)) continue;
      picked[key] = obj[key];
    }
  }
  return picked;
}

function normalizeFull(value) {
  return redact(String(value == null ? "" : value).replace(/\s+/g, " ").trim());
}

function fullValue(value, depth = 0) {
  if (depth > 4) return "[depth]";
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return normalizeFull(value);
  if (Array.isArray(value)) return value.slice(0, 8).map((v) => fullValue(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort().slice(0, 16)) {
      if (/^(token|secret|password|authorization|api_?key|cookie)$/i.test(key)) { out[key] = "[REDACTED]"; continue; }
      out[key] = fullValue(value[key], depth + 1);
    }
    return out;
  }
  return normalizeFull(value);
}

function digestText(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex").slice(0, 16);
}

function argumentSignature(args) {
  const picked = pickArguments(args);
  if (picked === null) return "";
  const full = typeof picked === "string" ? normalizeFull(picked) : JSON.stringify(fullValue(picked));
  const shown = typeof picked === "string" ? clip(picked, MAX_STEP_TEXT) : clip(stableStringify(picked), MAX_STEP_TEXT);
  // The display stays bounded; the fingerprint keeps long commands distinct.
  return cleanText(shown, MAX_STEP_TEXT) + "#" + digestText(full);
}

function errorExcerpt(output) {
  let text = "";
  if (typeof output === "string") text = output;
  else if (output && typeof output === "object") {
    text = String(output.error || output.output || output.text || output.message || "");
    if (!text && Array.isArray(output.content)) {
      text = output.content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join(" ");
    }
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const interesting = lines.filter((line) => /error|fail|exception|traceback|denied|timeout|timed out|not found|✖|exit code [1-9]/i.test(line));
  return cleanText((interesting.length ? interesting : lines).slice(-3).join(" | "), MAX_STEP_TEXT);
}

function createTaskGuard(options = {}) {
  const maxSteps = Math.min(60, Math.max(4, Number(options.maxSteps) || DEFAULT_MAX_STEPS));
  const state = {
    objective: cleanText(options.objective || "", MAX_OBJECTIVE),
    constraints: [],
    criteria: [],
    steps: [],
    seen: [],
    advisories: [],
    epoch: 0,
    progressCount: 0,
    failureStreak: 0,
    lastFailureKey: null,
    totalSteps: 0,
    decisions: 0,
    warningSeq: 0,
    warnings: [],
    warningHistory: [],
    warningOutbox: [],
    lastDetectedId: null,
    lastDelivered: null,
  };
  for (const c of (options.constraints || []).slice(0, 12)) {
    const text = cleanText(c, 200);
    if (text && !state.constraints.includes(text)) state.constraints.push(text);
  }
  for (const c of (options.criteria || []).slice(0, 20)) {
    const text = cleanText(c, 200);
    if (text && !state.criteria.includes(text)) state.criteria.push(text);
  }
  return state;
}

/** Set (or redirect) the objective. A changed objective is a new task scope. */
function setObjective(state, text, options = {}) {
  const next = cleanText(text, MAX_OBJECTIVE);
  const changed = next !== state.objective;
  state.objective = next;
  if (options.constraints) {
    state.constraints = Array.from(new Set(options.constraints.slice(0, 12).map((x) => cleanText(x, 200)).filter(Boolean)));
  }
  if (options.criteria) {
    state.criteria = Array.from(new Set(options.criteria.slice(0, 20).map((x) => cleanText(x, 200)).filter(Boolean)));
  }
  if (changed) resetProgress(state);
  return { changed };
}

/** Full task reset: forget loop/cycle history and suppression, keep the new objective. */
function resetTask(state, options = {}) {
  state.objective = cleanText(options.objective || "", MAX_OBJECTIVE);
  state.constraints = Array.from(new Set((options.constraints || []).slice(0, 12).map((x) => cleanText(x, 200)).filter(Boolean)));
  state.criteria = Array.from(new Set((options.criteria || []).slice(0, 20).map((x) => cleanText(x, 200)).filter(Boolean)));
  resetProgress(state);
  state.advisories = [];
  state.epoch += 1;
  state.totalSteps = 0;
}

function resetProgress(state) {
  closeOpenWarnings(state, "objective_changed");
  state.warningHistory = [];
  state.lastDelivered = null;
  state.lastDetectedId = null;
  state.steps = [];
  state.seen = [];
  state.advisories = [];
  state.failureStreak = 0;
  state.lastFailureKey = null;
  state.epoch += 1;
}

function actionBase(tool, args) {
  const name = cleanText(tool || "tool", 40).toLowerCase();
  return cleanText(name + "|" + argumentSignature(args), 320);
}

function observationKey(obs) {
  const tool = cleanText(obs.tool || "tool", 40).toLowerCase();
  const args = argumentSignature(obs.args);
  const ok = obs.ok !== false;
  const err = ok ? "" : errorExcerpt(obs.output);
  return cleanText([tool, args, ok ? "ok" : "error", err].join("|"), 320);
}

function warningSignature(type, baseKeys) {
  return cleanText(type, 80) + "#" + digestText(type + "|" + baseKeys.slice().sort().join("\n"));
}

function pushWarningOutbox(state, event) {
  state.warningOutbox.push({ ...event, step: state.totalSteps });
  if (state.warningOutbox.length > MAX_WARNING_OUTBOX) {
    state.warningOutbox.splice(0, state.warningOutbox.length - MAX_WARNING_OUTBOX);
  }
}

function findPriorWarning(state, signature) {
  for (let i = state.warnings.length - 1; i >= 0; i -= 1) {
    if (state.warnings[i].signature === signature) return { warning: state.warnings[i], active: true };
  }
  for (let i = state.warningHistory.length - 1; i >= 0; i -= 1) {
    if (state.warningHistory[i].signature === signature) return { warning: state.warningHistory[i], active: false };
  }
  return null;
}

function closeWarning(state, warning, status, reason = null) {
  const index = state.warnings.indexOf(warning);
  if (index === -1) return null;
  state.warnings.splice(index, 1);
  warning.status = status;
  warning.reason = reason;
  warning.closedStep = state.totalSteps;
  state.warningHistory.push({
    id: warning.id,
    signature: warning.signature,
    type: warning.type,
    source: warning.source,
    status,
    reason,
    detectedStep: warning.detectedStep,
    deliveredStep: warning.deliveredStep,
    closedStep: state.totalSteps,
    recurrentOf: warning.recurrentOf || null,
  });
  if (state.warningHistory.length > MAX_WARNING_HISTORY) {
    state.warningHistory.splice(0, state.warningHistory.length - MAX_WARNING_HISTORY);
  }
  pushWarningOutbox(state, {
    kind: "outcome",
    id: warning.id,
    status,
    reason,
    warningType: warning.type,
    source: warning.source,
    windowSteps: warning.windowSteps,
    changedApproach: !!warning.changedApproach,
  });
  return warning;
}

/** Record a detected anomaly. No raw command or prompt text is stored in the event. */
function recordDetection(state, info = {}) {
  const type = cleanText(info.type || "warning", 80);
  const baseKeys = Array.from(new Set((info.baseKeys || []).map((x) => cleanText(x, 320)).filter(Boolean))).slice(0, 6);
  const signature = warningSignature(type, baseKeys);
  const prior = findPriorWarning(state, signature);
  let recurrentOf = null;
  if (prior) {
    recurrentOf = prior.warning.id;
    if (prior.active) {
      const wasDelivered = !!prior.warning.deliveredStep;
      closeWarning(state, prior.warning, wasDelivered ? "recurrence" : "inconclusive", wasDelivered ? "same_anomaly_warned_again" : "superseded_before_delivery");
    }
  }
  if (state.warnings.length >= MAX_OPEN_WARNINGS) closeWarning(state, state.warnings[0], "inconclusive", "too_many_open_warnings");
  const warning = {
    id: "w" + (state.warningSeq += 1),
    type,
    source: cleanText(info.source || "local", 20),
    tool: info.tool ? cleanText(info.tool, 40).toLowerCase() : null,
    baseKeys,
    signature,
    detectedStep: state.totalSteps,
    deliveredStep: null,
    remaining: 0,
    windowSteps: RECOVERY_WINDOW_STEPS,
    changedApproach: false,
    repeatAnomaly: 0,
    status: "detected",
    recurrentOf,
  };
  state.warnings.push(warning);
  state.lastDetectedId = warning.id;
  return warning;
}

function lastDetection(state) {
  return state.warnings.find((w) => w.id === state.lastDetectedId) || null;
}

/** Mark a warning as actually injected into model context. */
function markWarningDelivered(state, id) {
  const warning = state.warnings.find((w) => w.id === id && w.status === "detected");
  if (!warning) return null;
  warning.status = "delivered";
  warning.deliveredStep = state.totalSteps;
  warning.remaining = RECOVERY_WINDOW_STEPS;
  state.lastDelivered = { id: warning.id, warningType: warning.type, source: warning.source, step: state.totalSteps };
  pushWarningOutbox(state, {
    kind: "delivered",
    id: warning.id,
    warningType: warning.type,
    source: warning.source,
  });
  return warning;
}

function lastDeliveredWarning(state) {
  return state.lastDelivered || null;
}

const CORRECTIVE_TOOL_RE = /^(?:edit|write|patch|multiedit|apply_patch|notebookedit|str_replace|create_file|delete_file)/i;
const CORRECTIVE_SHELL_RE = /\b(?:sed\s+-i|git\s+(?:apply|checkout|switch|merge|rebase|cherry-pick)|Set-Content|Add-Content|Out-File|New-Item\s+-ItemType\s+File|Remove-Item|Move-Item|Copy-Item|apply_patch|npm\s+(?:install|i)|pnpm\s+(?:install|add)|yarn\s+(?:install|add))\b|(?:^|[^0-9])>{1,2}\s*(?!(?:nul|\$null|\/dev\/null)\b)[^&\s]/i;

/**
 * Positive evidence of a corrective action. A different or read-only success is
 * not a changed approach, and a failed corrective call proves nothing.
 */
function isCorrectiveAction(tool, args, ok = true) {
  if (!ok) return false;
  const name = cleanText(tool || "tool", 40).toLowerCase();
  if (CORRECTIVE_TOOL_RE.test(name)) return true;
  if (!/bash|shell/i.test(name)) return false;
  let command = "";
  if (typeof args === "string") command = args;
  else if (args && typeof args === "object") {
    for (const key of ["command", "cmd", "script"]) {
      if (typeof args[key] === "string") { command = args[key]; break; }
    }
  }
  return !!command && CORRECTIVE_SHELL_RE.test(command);
}

function evaluateDeliveredWarnings(state, obs) {
  const corrective = !!obs.corrective;
  for (const warning of [...state.warnings]) {
    if (warning.status !== "delivered") continue;
    const relevantBase = warning.baseKeys.includes(obs.base);
    if (corrective && !relevantBase) warning.changedApproach = true;
    if (warning.changedApproach && obs.ok && relevantBase) {
      closeWarning(state, warning, "recovered", "changed_approach_then_relevant_success");
      continue;
    }
    if (!warning.changedApproach && relevantBase && (warning.type === "cycle" || !obs.ok)) {
      warning.repeatAnomaly += 1;
      if (warning.repeatAnomaly >= 2) {
        closeWarning(state, warning, "continued_loop", "repeated_anomaly_after_warning");
        continue;
      }
    }
    warning.remaining -= 1;
    if (warning.remaining <= 0) closeWarning(state, warning, "inconclusive", "window_expired");
  }
}

function closeOpenWarnings(state, reason = "session_idle") {
  for (const warning of [...state.warnings]) closeWarning(state, warning, "inconclusive", reason);
}

function drainWarningEvents(state) {
  return state.warningOutbox.splice(0, state.warningOutbox.length);
}

function warningSummary(state) {
  const counts = { detected: 0, delivered: 0, recovered: 0, continued_loop: 0, recurrence: 0, inconclusive: 0 };
  for (const h of state.warningHistory) {
    if (h.status === "recovered") counts.recovered += 1;
    else if (h.status === "continued_loop") counts.continued_loop += 1;
    else if (h.status === "recurrence") counts.recurrence += 1;
    else counts.inconclusive += 1;
    if (h.deliveredStep) counts.delivered += 1;
  }
  counts.open = state.warnings.length;
  counts.detected = state.warningHistory.length + state.warnings.length;
  counts.recurrent = state.warningHistory.filter((h) => h.recurrentOf).length + state.warnings.filter((w) => w.recurrentOf).length;
  return counts;
}

function isCycle(keys) {
  const n = keys.length;
  for (const unit of [2, 3]) {
    const take = unit * 2;
    if (n < take) continue;
    const tail = keys.slice(n - take);
    let same = true;
    for (let i = 0; i < unit; i += 1) {
      if (tail[i] !== tail[i + unit]) { same = false; break; }
    }
    if (same) return unit;
  }
  return 0;
}

/**
 * Observe one completed tool call. Returns an advisory string once per
 * anomaly key per progress epoch, or null. A successful new action counts as
 * progress and clears failure/cycle history, allowing future retries.
 */
function observeToolResult(state, obs = {}) {
  const tool = cleanText(obs.tool || "tool", 40).toLowerCase();
  const ok = obs.ok !== false;
  // Hash the arguments once per observation; actionBase/observationKey keep their public shapes.
  const argsSig = argumentSignature(obs.args);
  const base = cleanText(tool + "|" + argsSig, 320);
  const err = ok ? "" : errorExcerpt(obs.output);
  const key = cleanText([tool, argsSig, ok ? "ok" : "error", err].join("|"), 320);
  const explicitProgress = obs.progress === true;
  const previousKeys = state.steps.filter((s) => s.key === key).length;
  const progressed = explicitProgress || (ok && previousKeys === 0);
  state.totalSteps += 1;
  state.steps.push({ key, base, tool, ok, at: state.totalSteps });
  if (state.steps.length > 24) state.steps.splice(0, state.steps.length - 24);
  state.seen.push(key);
  if (state.seen.length > 12) state.seen.splice(0, state.seen.length - 12);
  if (progressed) {
    state.progressCount += 1;
    state.failureStreak = 0;
    state.lastFailureKey = null;
    // A newer successful action unlocks later advisories for the same failure.
    if (state.advisories.length) state.advisories = [];
    state.seen = [key];
  }

  // Evaluate already-delivered warnings against this post-delivery observation.
  evaluateDeliveredWarnings(state, { key, base, tool, ok, corrective: isCorrectiveAction(tool, obs.args, ok) });

  let type = null;
  let detail = "";
  let cycleUnit = 0;
  if (!ok) {
    if (key === state.lastFailureKey) state.failureStreak += 1;
    else { state.failureStreak = 1; state.lastFailureKey = key; }
    if (state.failureStreak >= 3) {
      type = "repeated_failure";
      detail = `${state.failureStreak} identical failing attempts for ${tool}. Reconsider the diagnosis or approach before retrying; identify what new evidence each attempt would produce.`;
    } else {
      const unit = isCycle(state.seen);
      if (unit) {
        type = "cycle";
        cycleUnit = unit;
        detail = `A repeating ${unit}-step cycle has produced no progress. Stop alternating approaches and gather new evidence or reconsider the plan.`;
      }
    }
  } else {
    const unit = isCycle(state.seen);
    if (unit && state.totalSteps >= unit * 2) {
      type = "cycle";
      cycleUnit = unit;
      detail = `The same ${unit}-step action cycle repeated without new state. Confirm each attempt is changing something before continuing.`;
    }
  }
  if (!type) return null;
  const unit = cycleUnit || 1;
  const baseKeys = type === "cycle"
    ? state.steps.slice(Math.max(0, state.steps.length - unit)).map((s) => s.base)
    : [base];
  const advisoryKey = `${state.epoch}:${type}:${baseKeys.slice().sort().join(",")}`;
  if (state.advisories.includes(advisoryKey)) return null;
  state.advisories.push(advisoryKey);
  if (state.advisories.length > 20) state.advisories.splice(0, state.advisories.length - 20);
  recordDetection(state, { type, source: obs.source || "local", tool, baseKeys });
  const objective = state.objective ? ` Objective: ${cleanText(state.objective, 200)}` : "";
  return `[Second Judge Task Guard] ${detail}${objective} This is advisory; continue based on evidence, not repeated warnings.`;
}

function buildProgressSnapshot(state) {
  return {
    objective: cleanText(state.objective, MAX_OBJECTIVE),
    constraints: state.constraints.slice(0, 12),
    criteria: state.criteria.slice(0, 20),
    progress_count: state.progressCount,
    total_observed_steps: state.totalSteps,
    recent_steps: state.steps.slice(-6).map((s) => ({
      tool: s.tool,
      ok: s.ok,
      signature: cleanText(s.base, 140) + "#" + digestText(s.key).slice(0, 12),
    })),
  };
}

/** Milestones/anomalies eligible for a model check; callers keep their own budget. */
function shouldRequestDriftCheck(state) {
  if (!state.objective) return false;
  const n = state.totalSteps;
  if (n === 0) return false;
  return n === 5 || n === 12 || n === 24 || n === 40;
}

function noteDecisionCheck(state) {
  state.decisions += 1;
}

/** Bounded JSON task definition loader; no file reads happen unless called. */
function parseTaskDefinition(text) {
  const parsed = JSON.parse(String(text || "{}"));
  if (!parsed || typeof parsed !== "object") throw new Error("Task definition must be an object");
  return {
    objective: typeof parsed.objective === "string" ? parsed.objective : "",
    constraints: Array.isArray(parsed.constraints) ? parsed.constraints.filter((x) => typeof x === "string") : [],
    criteria: Array.isArray(parsed.criteria) ? parsed.criteria.filter((x) => typeof x === "string") : [],
  };
}

module.exports = {
  clip,
  redact,
  cleanText,
  argumentSignature,
  isCorrectiveAction,
  errorExcerpt,
  createTaskGuard,
  setObjective,
  resetTask,
  observeToolResult,
  buildProgressSnapshot,
  shouldRequestDriftCheck,
  noteDecisionCheck,
  parseTaskDefinition,
  observationKey,
  actionBase,
  isCycle,
  RECOVERY_WINDOW_STEPS,
  recordDetection,
  lastDetection,
  markWarningDelivered,
  lastDeliveredWarning,
  closeOpenWarnings,
  drainWarningEvents,
  warningSummary,
};
