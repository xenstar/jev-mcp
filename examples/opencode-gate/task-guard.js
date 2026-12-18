/**
 * Lightweight, dependency-free local Task Guard state for the OpenCode pilot.
 * No timers, polling, network calls, or transcript storage. Every string and
 * observation list is bounded; a caller may drop the returned state at any time.
 */
"use strict";

const MAX_TEXT = 500;
const MAX_STEP_TEXT = 180;
const MAX_OBJECTIVE = 800;
const DEFAULT_MAX_STEPS = 24;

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

function argumentSignature(args) {
  if (args == null) return "";
  if (typeof args === "string") return cleanText(args, MAX_STEP_TEXT);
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
  return cleanText(stableStringify(picked), MAX_STEP_TEXT);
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
  state.steps = [];
  state.seen = [];
  state.advisories = [];
  state.failureStreak = 0;
  state.lastFailureKey = null;
  state.epoch += 1;
}

function observationKey(obs) {
  const tool = cleanText(obs.tool || "tool", 40).toLowerCase();
  const args = argumentSignature(obs.args);
  const ok = obs.ok !== false;
  const err = ok ? "" : errorExcerpt(obs.output);
  return cleanText([tool, args, ok ? "ok" : "error", err].join("|"), 320);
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
  const key = observationKey(obs);
  const ok = obs.ok !== false;
  const explicitProgress = obs.progress === true;
  const previousKeys = state.steps.filter((s) => s.key === key).length;
  const progressed = explicitProgress || (ok && previousKeys === 0);
  state.totalSteps += 1;
  state.steps.push({ key, tool, ok, at: state.totalSteps });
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

  let type = null;
  let detail = "";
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
        detail = `A repeating ${unit}-step cycle has produced no progress. Stop alternating approaches and gather new evidence or reconsider the plan.`;
      }
    }
  } else {
    const unit = isCycle(state.seen);
    if (unit && state.totalSteps >= unit * 2) {
      type = "cycle";
      detail = `The same ${unit}-step action cycle repeated without new state. Confirm each attempt is changing something before continuing.`;
    }
  }
  if (!type) return null;
  const advisoryKey = `${state.epoch}:${type}:${key}`;
  if (state.advisories.includes(advisoryKey)) return null;
  state.advisories.push(advisoryKey);
  if (state.advisories.length > 20) state.advisories.splice(0, state.advisories.length - 20);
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
    recent_steps: state.steps.slice(-6).map((s) => ({ tool: s.tool, ok: s.ok, signature: cleanText(s.key, 160) })),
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
  isCycle,
};
