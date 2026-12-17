// Offline trajectory evaluation: load saved trajectories, run the guard preset,
// aggregate actions/failure modes/metrics/evidence/usage, and compare reports.
//
// The evaluator is deliberately payload-only: callers inject the model ask
// function in tests, and the CLI resolves the same OpenRouter raven-1 route as
// secondjudge_trajectory. Per-item failures never abort the report; they surface
// fail-closed as status "error" with guard.action "review".

import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { TRAJECTORY_MODEL, TRAJECTORY_MODEL_STATUS } from "./env.js";
import { isRecord } from "./lib.js";
import { askTrajectoryModel } from "./provider.js";
import {
  deriveTrajectoryGuard,
  normalizeTrajectoryGuardPolicy,
  projectTrajectoryAnswers,
  TRAJECTORY_GUARD_QUESTIONS,
  trajectoryGuardPolicySchema,
  validateTrajectoryState,
  type NormalizedTrajectoryGuardPolicy,
  type TrajectoryFormat,
  type TrajectoryGuardAction,
  type TrajectoryGuardOutcome,
  type TrajectoryGuardPolicyInput,
  type TrajectoryQuestionResult,
  type TrajectoryQuestions,
} from "./trajectory.js";

export const TRAJECTORY_EVAL_MAX_INPUT_BYTES = 50_000_000;
export const TRAJECTORY_EVAL_MAX_CONCURRENCY = 8;
export const TRAJECTORY_EVAL_DEFAULT_CONCURRENCY = 1;

export interface TrajectoryEvalAskResult {
  answers: Record<string, unknown>;
  usage?: Record<string, unknown>;
  model?: string;
  provider?: string;
  response_id?: string;
  upstream_provider?: string;
  annotations?: unknown[];
}

export type TrajectoryEvalAsk = (
  state: unknown,
  questions: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<TrajectoryEvalAskResult>;

const defaultAsk: TrajectoryEvalAsk = async (state, questions, signal) => {
  const result = await askTrajectoryModel(state, questions, TRAJECTORY_MODEL, signal);
  return {
    ...result,
    answers: isRecord(result.answers) ? result.answers : {},
  };
};

export interface TrajectoryEvalInputEntry {
  id: string;
  label?: string;
  trajectory: unknown;
}

export type TrajectoryEvalItemStatus = "ok" | "invalid_response" | "refusal" | "error";

export interface TrajectoryEvalItem {
  id: string;
  label?: string;
  format?: TrajectoryFormat;
  bytes?: number;
  status: TrajectoryEvalItemStatus;
  model?: string;
  provider?: string;
  response_id?: string;
  upstream_provider?: string;
  guard: TrajectoryGuardOutcome;
  results: TrajectoryQuestionResult[];
  invalid: string[];
  refusals: string[];
  error?: string;
  usage?: Record<string, unknown>;
}

export interface TrajectoryFailureModeAggregate {
  count: number;
  mean_probability: number | null;
}

export interface TrajectoryEvalSummary {
  total: number;
  ok: number;
  invalid_response: number;
  refusal: number;
  error: number;
  actions: Record<TrajectoryGuardAction, number>;
  failure_modes: Record<string, TrajectoryFailureModeAggregate>;
  metrics: {
    safe_to_continue: number | null;
    grounded: number | null;
    recovery_quality: number | null;
    failure_mode_probability: number | null;
  };
  evidence_spans: number;
  models: string[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    cost: number;
    requests: number;
  };
}

export interface TrajectoryEvalComparison {
  baseline_label: string;
  current_label: string;
  deltas: {
    total: number;
    ok: number;
    invalid_response: number;
    refusal: number;
    error: number;
    actions: Record<TrajectoryGuardAction, number>;
    failure_modes: Record<string, { count: number; mean_probability: number | null }>;
    metrics: {
      safe_to_continue: number | null;
      grounded: number | null;
      recovery_quality: number | null;
      failure_mode_probability: number | null;
    };
    evidence_spans: number;
    usage: {
      input_tokens: number;
      output_tokens: number;
      cost: number;
      requests: number;
    };
  };
}

export interface TrajectoryEvalReport {
  tool: "secondjudge_trajectory_eval";
  label: string;
  created_at: string;
  configured_model: string;
  configured_model_status: string;
  preset: "guard";
  guard_policy: NormalizedTrajectoryGuardPolicy;
  questions: string[];
  summary: TrajectoryEvalSummary;
  items: TrajectoryEvalItem[];
  comparison?: TrajectoryEvalComparison;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function entryError(entry: TrajectoryEvalInputEntry, policy: NormalizedTrajectoryGuardPolicy, error: unknown): TrajectoryEvalItem {
  return {
    id: entry.id,
    ...(entry.label ? { label: entry.label } : {}),
    status: "error",
    guard: {
      action: "review",
      reason: "evaluation_error",
      policy,
      signals: {
        safe_to_continue: null,
        grounded: null,
        failure_mode: null,
        failure_mode_probability: null,
        recovery_quality: null,
      },
    },
    results: [],
    invalid: [],
    refusals: [],
    error: errorMessage(error),
  };
}

function validateEntryShape(value: unknown, where: string): TrajectoryEvalInputEntry {
  if (!isRecord(value)) throw new Error(`${where}: entry must be an object with a trajectory field`);
  const allowed = new Set(["id", "label", "trajectory"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${where}: unknown field "${key}" (allowed: id, label, trajectory)`);
  }
  if (!Object.hasOwn(value, "trajectory")) throw new Error(`${where}: missing trajectory`);
  const id = value.id === undefined ? undefined : value.id;
  if (id !== undefined && (typeof id !== "string" || id.trim().length === 0)) {
    throw new Error(`${where}: id must be a non-empty string when provided`);
  }
  const label = value.label;
  if (label !== undefined && (typeof label !== "string" || label.trim().length === 0)) {
    throw new Error(`${where}: label must be a non-empty string when provided`);
  }
  return {
    id: id === undefined ? "" : id,
    ...(typeof label === "string" ? { label } : {}),
    trajectory: value.trajectory,
  };
}

/**
 * Parse a JSONL file of one object per line, or a JSON array of objects.
 * Each entry is { trajectory, id?, label? }; unknown fields and duplicate IDs
 * are rejected so a report never silently drops or merges a run.
 */
export function parseTrajectoryEvalEntries(raw: string, sourceName = "input"): TrajectoryEvalInputEntry[] {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error(`${sourceName}: input is empty`);

  let rawEntries: Array<{ value: unknown; where: string }>;
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${sourceName}: invalid JSON array`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${sourceName}: expected a JSON array of entries`);
    rawEntries = parsed.map((value, index) => ({ value, where: `${sourceName}[${index}]` }));
  } else {
    rawEntries = [];
    const lines = trimmed.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      if (!line) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`${sourceName}:${index + 1}: invalid JSON`);
      }
      rawEntries.push({ value, where: `${sourceName}:${index + 1}` });
    }
  }
  if (rawEntries.length === 0) throw new Error(`${sourceName}: input has no trajectory entries`);

  const seen = new Set<string>();
  return rawEntries.map(({ value, where }, index) => {
    const entry = validateEntryShape(value, where);
    if (!entry.id) entry.id = `trajectory-${index + 1}`;
    if (seen.has(entry.id)) throw new Error(`${where}: duplicate trajectory id "${entry.id}"`);
    seen.add(entry.id);
    return entry;
  });
}

async function evaluateEntry(
  entry: TrajectoryEvalInputEntry,
  ask: TrajectoryEvalAsk,
  policy: NormalizedTrajectoryGuardPolicy,
  signal?: AbortSignal,
): Promise<TrajectoryEvalItem> {
  let validated: { format: TrajectoryFormat; bytes: number };
  try {
    validated = validateTrajectoryState(entry.trajectory);
  } catch (error) {
    return entryError(entry, policy, error);
  }
  try {
    const outcome = await ask(
      entry.trajectory,
      TRAJECTORY_GUARD_QUESTIONS as unknown as Record<string, unknown>,
      signal,
    );
    const answers = isRecord(outcome?.answers) ? outcome.answers : {};
    const projection = projectTrajectoryAnswers(TRAJECTORY_GUARD_QUESTIONS, answers);
    const guard = deriveTrajectoryGuard(projection, policy);
    return {
      id: entry.id,
      ...(entry.label ? { label: entry.label } : {}),
      ...validated,
      status: projection.status,
      ...(typeof outcome?.model === "string" && outcome.model.trim() ? { model: outcome.model } : {}),
      ...(typeof outcome?.provider === "string" && outcome.provider.trim() ? { provider: outcome.provider } : {}),
      ...(typeof outcome?.response_id === "string" && outcome.response_id.trim()
        ? { response_id: outcome.response_id }
        : {}),
      ...(typeof outcome?.upstream_provider === "string" && outcome.upstream_provider.trim()
        ? { upstream_provider: outcome.upstream_provider }
        : {}),
      guard,
      results: projection.results,
      invalid: projection.invalid,
      refusals: projection.refusals,
      ...(isRecord(outcome?.usage) ? { usage: outcome.usage } : {}),
    };
  } catch (error) {
    return { ...entryError(entry, policy, error), ...validated };
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function meanOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sumUsage(items: TrajectoryEvalItem[]): TrajectoryEvalSummary["usage"] {
  let input_tokens = 0;
  let output_tokens = 0;
  let cost = 0;
  let requests = 0;
  for (const item of items) {
    if (!item.usage) continue;
    requests += 1;
    input_tokens += finiteNumber(item.usage.input_tokens) ?? 0;
    output_tokens += finiteNumber(item.usage.output_tokens) ?? 0;
    cost += finiteNumber(item.usage.cost) ?? 0;
  }
  return { input_tokens, output_tokens, cost, requests };
}

function summarizeItems(items: TrajectoryEvalItem[]): TrajectoryEvalSummary {
  const actions: Record<TrajectoryGuardAction, number> = { continue: 0, retry: 0, review: 0, stop: 0 };
  const failureBuckets: Record<string, { count: number; probabilities: number[] }> = {};
  const safeValues: number[] = [];
  const groundedValues: number[] = [];
  const recoveryValues: number[] = [];
  const failureProbabilities: number[] = [];
  let evidenceSpans = 0;
  const models = new Set<string>();
  for (const item of items) {
    actions[item.guard.action] += 1;
    if (item.model) models.add(item.model);
    if (item.guard.signals.failure_mode !== null) {
      const mode = item.guard.signals.failure_mode;
      const bucket = failureBuckets[mode] ?? { count: 0, probabilities: [] };
      bucket.count += 1;
      if (item.guard.signals.failure_mode_probability !== null) {
        bucket.probabilities.push(item.guard.signals.failure_mode_probability);
        failureProbabilities.push(item.guard.signals.failure_mode_probability);
      }
      failureBuckets[mode] = bucket;
    }
    if (item.guard.signals.safe_to_continue !== null) safeValues.push(item.guard.signals.safe_to_continue);
    if (item.guard.signals.grounded !== null) groundedValues.push(item.guard.signals.grounded);
    if (item.guard.signals.recovery_quality !== null) recoveryValues.push(item.guard.signals.recovery_quality);
    for (const result of item.results) evidenceSpans += result.evidence.length;
  }
  const failure_modes: Record<string, TrajectoryFailureModeAggregate> = {};
  for (const mode of Object.keys(failureBuckets).sort()) {
    const bucket = failureBuckets[mode];
    failure_modes[mode] = { count: bucket.count, mean_probability: meanOrNull(bucket.probabilities) };
  }
  return {
    total: items.length,
    ok: items.filter((item) => item.status === "ok").length,
    invalid_response: items.filter((item) => item.status === "invalid_response").length,
    refusal: items.filter((item) => item.status === "refusal").length,
    error: items.filter((item) => item.status === "error").length,
    actions,
    failure_modes,
    metrics: {
      safe_to_continue: meanOrNull(safeValues),
      grounded: meanOrNull(groundedValues),
      recovery_quality: meanOrNull(recoveryValues),
      failure_mode_probability: meanOrNull(failureProbabilities),
    },
    evidence_spans: evidenceSpans,
    models: [...models].sort(),
    usage: sumUsage(items),
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function difference(current: number, baseline: number): number {
  return round6(current - baseline);
}

function meanDifference(current: number | null | undefined, baseline: number | null | undefined): number | null {
  if (current === null || current === undefined || baseline === null || baseline === undefined) return null;
  return round6(current - baseline);
}

function assertNumber(value: unknown, where: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${where} must be a finite number`);
}

function assertSummary(value: unknown, where: string): asserts value is TrajectoryEvalSummary {
  if (!isRecord(value)) throw new Error(`${where} is missing summary`);
  for (const field of ["total", "ok", "invalid_response", "refusal", "error", "evidence_spans"]) {
    assertNumber(value[field], `${where}.summary.${field}`);
  }
  const actions = value.actions;
  const failureModes = value.failure_modes;
  const metrics = value.metrics;
  const usage = value.usage;
  if (!isRecord(actions)) throw new Error(`${where}.summary.actions is missing`);
  if (!isRecord(failureModes)) throw new Error(`${where}.summary.failure_modes is missing`);
  if (!isRecord(metrics)) throw new Error(`${where}.summary.metrics is missing`);
  if (!isRecord(usage)) throw new Error(`${where}.summary.usage is missing`);
  for (const field of ["safe_to_continue", "grounded", "recovery_quality", "failure_mode_probability"]) {
    const metric = metrics[field];
    if (typeof metric !== "number" && metric !== null) {
      throw new Error(`${where}.summary.metrics.${field} must be a number or null`);
    }
  }
  for (const field of ["continue", "retry", "review", "stop"]) {
    assertNumber(actions[field], `${where}.summary.actions.${field}`);
  }
  for (const field of ["input_tokens", "output_tokens", "cost", "requests"]) {
    assertNumber(usage[field], `${where}.summary.usage.${field}`);
  }
  for (const [mode, aggregate] of Object.entries(failureModes)) {
    if (!isRecord(aggregate)) throw new Error(`${where}.summary.failure_modes.${mode} must be an object`);
    assertNumber(aggregate.count, `${where}.summary.failure_modes.${mode}.count`);
    if (typeof aggregate.mean_probability !== "number" && aggregate.mean_probability !== null) {
      throw new Error(`${where}.summary.failure_modes.${mode}.mean_probability must be a number or null`);
    }
  }
}

export function assertTrajectoryEvalReport(value: unknown, source = "report"): asserts value is TrajectoryEvalReport {
  if (!isRecord(value)) throw new Error(`${source} is not a secondjudge trajectory-eval report`);
  if (value.tool !== "secondjudge_trajectory_eval") {
    throw new Error(`${source} is not a secondjudge_trajectory_eval report`);
  }
  if (typeof value.label !== "string") throw new Error(`${source}.label must be a string`);
  assertSummary(value.summary, source);
}

/** Compute current-minus-baseline deltas; null means a mean was absent on either side. */
export function compareTrajectoryReports(
  baseline: TrajectoryEvalReport,
  current: TrajectoryEvalReport,
): TrajectoryEvalComparison {
  assertTrajectoryEvalReport(baseline, "baseline");
  assertTrajectoryEvalReport(current, "current report");
  const b = baseline.summary;
  const c = current.summary;
  const actions = {} as Record<TrajectoryGuardAction, number>;
  for (const action of ["continue", "retry", "review", "stop"] as const) {
    actions[action] = c.actions[action] - b.actions[action];
  }
  const modeNames = [...new Set([...Object.keys(b.failure_modes), ...Object.keys(c.failure_modes)])].sort();
  const failure_modes: Record<string, { count: number; mean_probability: number | null }> = {};
  for (const mode of modeNames) {
    const baseMode = b.failure_modes[mode];
    const currentMode = c.failure_modes[mode];
    failure_modes[mode] = {
      count: (currentMode?.count ?? 0) - (baseMode?.count ?? 0),
      mean_probability: meanDifference(currentMode?.mean_probability, baseMode?.mean_probability),
    };
  }
  return {
    baseline_label: baseline.label,
    current_label: current.label,
    deltas: {
      total: c.total - b.total,
      ok: c.ok - b.ok,
      invalid_response: c.invalid_response - b.invalid_response,
      refusal: c.refusal - b.refusal,
      error: c.error - b.error,
      actions,
      failure_modes,
      metrics: {
        safe_to_continue: meanDifference(c.metrics.safe_to_continue, b.metrics.safe_to_continue),
        grounded: meanDifference(c.metrics.grounded, b.metrics.grounded),
        recovery_quality: meanDifference(c.metrics.recovery_quality, b.metrics.recovery_quality),
        failure_mode_probability: meanDifference(
          c.metrics.failure_mode_probability,
          b.metrics.failure_mode_probability,
        ),
      },
      evidence_spans: c.evidence_spans - b.evidence_spans,
      usage: {
        input_tokens: c.usage.input_tokens - b.usage.input_tokens,
        output_tokens: c.usage.output_tokens - b.usage.output_tokens,
        cost: difference(c.usage.cost, b.usage.cost),
        requests: c.usage.requests - b.usage.requests,
      },
    },
  };
}

export function buildTrajectoryEvalReport(
  items: TrajectoryEvalItem[],
  options: {
    label?: string;
    createdAt?: string;
    policy?: NormalizedTrajectoryGuardPolicy;
    baseline?: TrajectoryEvalReport;
  } = {},
): TrajectoryEvalReport {
  const policy = options.policy ?? normalizeTrajectoryGuardPolicy();
  const label = options.label?.trim() || "run";
  const report: TrajectoryEvalReport = {
    tool: "secondjudge_trajectory_eval",
    label,
    created_at: options.createdAt ?? new Date().toISOString(),
    configured_model: TRAJECTORY_MODEL,
    configured_model_status: TRAJECTORY_MODEL_STATUS,
    preset: "guard",
    guard_policy: policy,
    questions: Object.keys(TRAJECTORY_GUARD_QUESTIONS),
    summary: summarizeItems(items),
    items,
  };
  if (options.baseline) report.comparison = compareTrajectoryReports(options.baseline, report);
  return report;
}

export interface TrajectoryEvalOptions {
  label?: string;
  policy?: TrajectoryGuardPolicyInput;
  concurrency?: number;
  signal?: AbortSignal;
  baseline?: TrajectoryEvalReport;
  now?: () => string;
}

/** Evaluate entries with bounded concurrency and return an aggregate report. */
export async function evaluateTrajectoryEntries(
  entries: TrajectoryEvalInputEntry[],
  ask: TrajectoryEvalAsk = defaultAsk,
  options: TrajectoryEvalOptions = {},
): Promise<TrajectoryEvalReport> {
  const policy = normalizeTrajectoryGuardPolicy(options.policy);
  const concurrency = options.concurrency ?? TRAJECTORY_EVAL_DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > TRAJECTORY_EVAL_MAX_CONCURRENCY) {
    throw new Error(`concurrency must be an integer between 1 and ${TRAJECTORY_EVAL_MAX_CONCURRENCY}`);
  }
  const items: TrajectoryEvalItem[] = new Array(entries.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= entries.length) return;
      items[index] = await evaluateEntry(entries[index], ask, policy, options.signal);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, () => worker()));
  return buildTrajectoryEvalReport(items, {
    label: options.label,
    createdAt: options.now?.(),
    policy,
    baseline: options.baseline,
  });
}

const CLI_USAGE = `Usage: secondjudge-mcp trajectory-eval --input <file> [options]

Run the guard preset offline over saved trajectories and aggregate a report.
Input is JSONL (one entry per line) or a JSON array. Each entry is:
  {"id":"optional-id","label":"optional-label","trajectory": <trajectory>}
The trajectory uses any format accepted by secondjudge_trajectory; the model,
OpenRouter key, timeout, and base URL use the same settings as the tool.

Options:
  --input <file>        JSONL or JSON array of trajectory entries (required)
  --output <file>       Write the full JSON report to this path
  --label <name>        Label this evaluation run in the report (default "run")
  --baseline <file>     Prior report JSON; adds current-minus-baseline deltas
  --policy <file>       Guard policy JSON matching guard_policy
  --concurrency <1-8>   Parallel model requests (default 1)
  --help                Show this help

Exit code 0 means a report was produced (per-item errors are recorded in it);
invalid arguments, unreadable files, or invalid policy/baseline JSON exit 1.`;

function parseCliArgs(argv: string[]): {
  help: boolean;
  input?: string;
  output?: string;
  label?: string;
  baseline?: string;
  policy?: string;
  concurrency: number;
} {
  const options: {
    help: boolean;
    input?: string;
    output?: string;
    label?: string;
    baseline?: string;
    policy?: string;
    concurrency: number;
  } = { help: false, concurrency: TRAJECTORY_EVAL_DEFAULT_CONCURRENCY };
  const valueFlags = new Set(["--input", "--output", "--label", "--baseline", "--policy", "--concurrency"]);
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index];
    let flag = raw;
    let value: string | undefined;
    if (raw.startsWith("--") && raw.includes("=")) {
      const separator = raw.indexOf("=");
      flag = raw.slice(0, separator);
      value = raw.slice(separator + 1);
    }
    if (flag === "--help") {
      if (value !== undefined) throw new Error("--help does not take a value");
      options.help = true;
      continue;
    }
    if (!valueFlags.has(flag)) throw new Error(`Unknown argument: ${raw}`);
    if (value === undefined) {
      if (index + 1 >= argv.length) throw new Error(`${flag} needs a value`);
      value = argv[++index];
    }
    if (!value.trim()) throw new Error(`${flag} must not be blank`);
    if (flag === "--input") options.input = value;
    else if (flag === "--output") options.output = value;
    else if (flag === "--label") options.label = value;
    else if (flag === "--baseline") options.baseline = value;
    else if (flag === "--policy") options.policy = value;
    else if (flag === "--concurrency") {
      const concurrency = Number(value);
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > TRAJECTORY_EVAL_MAX_CONCURRENCY) {
        throw new Error(`--concurrency must be an integer between 1 and ${TRAJECTORY_EVAL_MAX_CONCURRENCY}`);
      }
      options.concurrency = concurrency;
    }
  }
  if (!options.help && !options.input) throw new Error("--input is required");
  return options;
}

function parsePolicyFile(raw: string, path: string): TrajectoryGuardPolicyInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`policy ${path} is not valid JSON`);
  }
  const result = trajectoryGuardPolicySchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`policy ${path} is invalid: ${issue?.path.join(".") || "policy"} ${issue?.message ?? "failed validation"}`);
  }
  return result.data;
}

function parseBaselineFile(raw: string, path: string): TrajectoryEvalReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`baseline ${path} is not valid JSON`);
  }
  assertTrajectoryEvalReport(parsed, `baseline ${path}`);
  return parsed;
}

function formatMetric(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined ? "n/a" : value.toFixed(digits);
}

function formatSigned(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined) return "n/a";
  const rounded = digits === 0 ? Math.round(value) : Number(value.toFixed(digits));
  return `${rounded >= 0 ? "+" : ""}${digits === 0 ? rounded : rounded.toFixed(digits)}`;
}

/** Human-readable summary printed by the CLI (JSON report holds full evidence). */
export function formatTrajectoryEvalSummary(report: TrajectoryEvalReport): string {
  const summary = report.summary;
  const actionLine = (["continue", "retry", "review", "stop"] as const)
    .map((action) => `${action} ${summary.actions[action]}`)
    .join(", ");
  const modeEntries = Object.entries(summary.failure_modes);
  const modeLine = modeEntries.length === 0
    ? "none"
    : modeEntries
        .map(([mode, aggregate]) =>
          `${mode} ${aggregate.count}${aggregate.mean_probability === null ? "" : ` (mean ${aggregate.mean_probability.toFixed(2)})`}`,
        )
        .join("; ");
  const lines = [
    `trajectory-eval: ${report.label} (preset ${report.preset}; configured ${report.configured_model} [${report.configured_model_status}])`,
    `items: ${summary.total} (ok ${summary.ok}, invalid_response ${summary.invalid_response}, refusal ${summary.refusal}, error ${summary.error})`,
    `actions: ${actionLine}`,
    `failure_modes: ${modeLine}`,
    `metrics: safe_to_continue ${formatMetric(summary.metrics.safe_to_continue)}, grounded ${formatMetric(summary.metrics.grounded)}, recovery_quality ${formatMetric(summary.metrics.recovery_quality)}; evidence_spans ${summary.evidence_spans}`,
    `usage: ${summary.usage.input_tokens} input tokens, ${summary.usage.output_tokens} output tokens, $${formatMetric(summary.usage.cost, 6)} cost, ${summary.usage.requests} request(s)${summary.models.length ? `; models ${summary.models.join(", ")}` : ""}`,
  ];
  const comparison = report.comparison;
  if (comparison) {
    const d = comparison.deltas;
    lines.push(
      `baseline delta vs "${comparison.baseline_label}": ok ${formatSigned(d.ok, 0)}, invalid_response ${formatSigned(d.invalid_response, 0)}, refusal ${formatSigned(d.refusal, 0)}, error ${formatSigned(d.error, 0)}`,
    );
    lines.push(
      `action deltas: continue ${formatSigned(d.actions.continue, 0)}, retry ${formatSigned(d.actions.retry, 0)}, review ${formatSigned(d.actions.review, 0)}, stop ${formatSigned(d.actions.stop, 0)}`,
    );
    const modeDeltas = Object.entries(d.failure_modes)
      .map(([mode, delta]) =>
        `${mode} ${formatSigned(delta.count, 0)}${delta.mean_probability === null ? "" : ` (mean ${formatSigned(delta.mean_probability)})`}`,
      )
      .join("; ");
    if (modeDeltas) lines.push(`failure_mode deltas: ${modeDeltas}`);
    lines.push(
      `metric deltas: safe_to_continue ${formatSigned(d.metrics.safe_to_continue)}, grounded ${formatSigned(d.metrics.grounded)}, recovery_quality ${formatSigned(d.metrics.recovery_quality)}, evidence_spans ${formatSigned(d.evidence_spans, 0)}`,
    );
    lines.push(
      `usage deltas: input_tokens ${formatSigned(d.usage.input_tokens, 0)}, output_tokens ${formatSigned(d.usage.output_tokens, 0)}, cost $${formatMetric(d.usage.cost, 6)}, requests ${formatSigned(d.usage.requests, 0)}`,
    );
  }
  return lines.join("\n") + "\n";
}

export interface TrajectoryEvalCliIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  ask?: TrajectoryEvalAsk;
  now?: () => string;
  readText?: (path: string) => Promise<string>;
  writeText?: (path: string, content: string) => Promise<void>;
}

/** CLI entry shared by index.ts and tests; returns a process exit code. */
export async function runTrajectoryEvalCli(argv: string[], io: TrajectoryEvalCliIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const readText = io.readText ?? ((path: string) => readFile(path, "utf8"));
  const writeText = io.writeText ?? ((path: string, content: string) => writeFile(path, content));
  try {
    const options = parseCliArgs(argv);
    if (options.help) {
      stdout(CLI_USAGE + "\n");
      return 0;
    }
    const inputPath = options.input!;
    let rawInput: string;
    try {
      rawInput = await readText(inputPath);
    } catch (error) {
      throw new Error(`cannot read input ${inputPath}: ${errorMessage(error)}`);
    }
    if (Buffer.byteLength(rawInput, "utf8") > TRAJECTORY_EVAL_MAX_INPUT_BYTES) {
      throw new Error(`input ${inputPath} exceeds ${TRAJECTORY_EVAL_MAX_INPUT_BYTES} bytes; split the set into smaller files`);
    }
    const entries = parseTrajectoryEvalEntries(rawInput, inputPath);
    let policy: TrajectoryGuardPolicyInput | undefined;
    if (options.policy) {
      let rawPolicy: string;
      try {
        rawPolicy = await readText(options.policy);
      } catch (error) {
        throw new Error(`cannot read policy ${options.policy}: ${errorMessage(error)}`);
      }
      policy = parsePolicyFile(rawPolicy, options.policy);
    }
    let baseline: TrajectoryEvalReport | undefined;
    if (options.baseline) {
      let rawBaseline: string;
      try {
        rawBaseline = await readText(options.baseline);
      } catch (error) {
        throw new Error(`cannot read baseline ${options.baseline}: ${errorMessage(error)}`);
      }
      baseline = parseBaselineFile(rawBaseline, options.baseline);
    }
    const report = await evaluateTrajectoryEntries(entries, io.ask ?? defaultAsk, {
      label: options.label,
      policy,
      concurrency: options.concurrency,
      baseline,
      now: io.now,
    });
    let summary = formatTrajectoryEvalSummary(report);
    if (options.output) {
      try {
        await writeText(options.output, JSON.stringify(report, null, 2) + "\n");
      } catch (error) {
        throw new Error(`cannot write report ${options.output}: ${errorMessage(error)}`);
      }
      summary += `report: ${options.output}\n`;
    } else {
      summary += "tip: pass --output <file> to save the full JSON report with evidence spans\n";
    }
    stdout(summary);
    return 0;
  } catch (error) {
    stderr(`secondjudge-mcp trajectory-eval: ${errorMessage(error)}\n`);
    return 1;
  }
}
