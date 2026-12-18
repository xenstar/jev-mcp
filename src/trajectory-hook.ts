// Opt-in post-run trajectory evaluation workflow.
//
// A harness Stop/SessionEnd hook or plugin adapter sends the completed run (a
// Claude Code/Codex style transcript_path + last_assistant_message, or an
// inline/generic trajectory) to
// `secondjudge-mcp trajectory-hook`. When enabled, the hook evaluates the run
// with the raven-1 guard preset, appends an observation to a local JSONL log,
// and returns a compact user-facing mini report. Guard actions are advisory
// unless guard mode is explicitly enabled; even then, retries are suppressed
// when stop_hook_active is true to avoid Stop-hook loops.

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isRecord } from "./lib.js";
import {
  assertTrajectoryEvalReport,
  buildTrajectoryEvalReport,
  evaluateTrajectoryEntries,
  formatTrajectoryEvalSummary,
  type TrajectoryEvalAsk,
  type TrajectoryEvalItem,
  type TrajectoryEvalReport,
} from "./trajectory-eval.js";
import {
  GUARD_FAILURE_MODES,
  normalizeTrajectoryGuardPolicy,
  trajectoryGuardPolicySchema,
  type NormalizedTrajectoryGuardPolicy,
  type TrajectoryGuardAction,
  type TrajectoryGuardPolicyInput,
} from "./trajectory.js";

export const TRAJECTORY_HOOK_TOOL = "secondjudge_trajectory_hook" as const;

export const TRAJECTORY_HOOK_HELP = `Usage: secondjudge-mcp trajectory-hook [options]

Evaluate one completed agent trajectory at the end of a request (a harness
Stop/end hook, plugin event, or adapter), print a compact mini report, record
the full evidence result in JSONL, and optionally apply guard actions. Disabled
unless SECONDJUDGE_TRAJECTORY_HOOK is truthy or --enable is passed.

Input (stdin or --input) is a JSON object with either:
  {"trajectory": <raven-1 trajectory>, "harness"?: "opencode", "session_id"?: ...}
or a Claude Code / Codex Stop payload with transcript_path and optional
last_assistant_message / stop_hook_active / session_id / prompt_id / cwd.
Transcript files are auto-detected as Claude Code JSONL, Codex rollout JSONL,
generic JSONL messages, or a direct raven-1 trajectory JSON file. The default
output is Stop-hook JSON ({systemMessage, decision?, reason?}) for Claude Code
and Codex; --json emits the observation + mini_report for custom adapters.

Options:
  --enable              Enable evaluation for this invocation
  --guard               Apply guard actions (retry -> Stop block when safe)
  --json                Print the machine-readable observation + mini_report
  --quiet               Suppress the user-facing mini report
  --log <file>          Observation JSONL path (default ~/.secondjudge/trajectory-evaluations.jsonl)
  --no-log              Do not append an observation record
  --policy <file>       Guard policy JSON matching guard_policy
  --label <name>        Label for the observation/report item
  --harness <name>      Harness label for inline/custom adapters (claude-code, codex, opencode, ...)
  --input <file>        Read the hook payload JSON from a file instead of stdin
  --help                Show this help

Environment:
  SECONDJUDGE_TRAJECTORY_HOOK=1      Enable the hook
  SECONDJUDGE_TRAJECTORY_GUARD=1     Apply guard actions
  SECONDJUDGE_TRAJECTORY_QUIET=1     Suppress the user-facing mini report
  SECONDJUDGE_TRAJECTORY_LOG=<file>  Observation JSONL path
  SECONDJUDGE_TRAJECTORY_POLICY=<file> Guard policy JSON path

Exit code 0 means the hook handled the request (including fail-open errors);
invalid arguments exit 1.`;

export const TRAJECTORY_REPORT_HELP = `Usage: secondjudge-mcp trajectory-report --input <observations.jsonl> [options]

Aggregate saved trajectory-hook observations into the same
secondjudge_trajectory_eval report shape as trajectory-eval.

Options:
  --input <file>        Hook observation log JSONL or JSON array (required)
  --output <file>       Write the full JSON report to this path
  --label <name>        Label this report (default "hook")
  --baseline <file>     Prior report JSON; adds current-minus-baseline deltas
  --help                Show this help

Observations in one report must share the same guard policy. Exit code 0 means a
report was produced; invalid arguments, mixed policies, or unreadable files exit 1.`;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isTruthyEnv(value: string | undefined): boolean {
  if (value === undefined) return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(home, value.slice(2));
  return value;
}

const WINDOWS_ABSOLUTE_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function resolveCrossPlatformPath(base: string, value: string): string {
  if (path.isAbsolute(value) || WINDOWS_ABSOLUTE_RE.test(value)) return value;
  if (WINDOWS_ABSOLUTE_RE.test(base)) {
    const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
    const parts = value.replace(/^[\\/]+/, "").split(/[\\/]+/).filter(Boolean);
    return [base.replace(/[\\/]+$/, ""), ...parts].join(sep);
  }
  return path.resolve(base, value);
}

export function defaultTrajectoryHookLogPath(home = homedir()): string {
  return path.join(home, ".secondjudge", "trajectory-evaluations.jsonl");
}

export function parseHookPayload(raw: string, source = "stdin"): Record<string, unknown> {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error(`${source}: hook payload is empty`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`${source}: hook payload is not valid JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${source}: hook payload must be a JSON object`);
  return parsed;
}

function normalizeToolResultContent(content: unknown): string | Record<string, unknown>[] {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content === undefined || content === null ? "" : JSON.stringify(content);
  const blocks: Record<string, unknown>[] = [];
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string") continue;
    if (block.type === "text" && typeof block.text === "string") {
      blocks.push({ type: "text", text: block.text });
    } else if (block.type === "image" && isRecord(block.source)) {
      blocks.push({ type: "image", source: block.source });
    }
  }
  if (blocks.length === 0) return "";
  if (blocks.every((block) => block.type === "text")) {
    return blocks.map((block) => String(block.text ?? "")).join("\n");
  }
  return blocks;
}

function mapContentBlocks(content: unknown): string | Record<string, unknown>[] | null {
  if (typeof content === "string") return content.length > 0 ? content : null;
  if (!Array.isArray(content)) return null;
  const blocks: Record<string, unknown>[] = [];
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string") continue;
    if (
      (block.type === "text" || block.type === "input_text" || block.type === "output_text") &&
      typeof block.text === "string"
    ) {
      blocks.push({ type: "text", text: block.text });
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      blocks.push({ type: "thinking", thinking: block.thinking });
    } else if (block.type === "redacted_thinking" && typeof block.data === "string") {
      blocks.push({ type: "redacted_thinking", data: block.data });
    } else if (
      block.type === "tool_use" &&
      typeof block.id === "string" &&
      typeof block.name === "string"
    ) {
      blocks.push({
        type: "tool_use",
        id: block.id,
        name: block.name,
        input: isRecord(block.input) ? block.input : {},
      });
    } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
      blocks.push({
        type: "tool_result",
        tool_use_id: block.tool_use_id,
        content: normalizeToolResultContent(block.content),
        ...(block.is_error === true ? { is_error: true } : {}),
      });
    } else if (block.type === "image" && isRecord(block.source)) {
      blocks.push({ type: "image", source: block.source });
    }
  }
  return blocks.length > 0 ? blocks : null;
}

function extractContentText(content: string | Record<string, unknown>[]): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "tool_use" && typeof block.name === "string") parts.push(`[tool_use ${block.name}]`);
    else if (block.type === "tool_result") {
      const resultContent = block.content;
      if (typeof resultContent === "string") parts.push(resultContent);
      else if (Array.isArray(resultContent)) {
        for (const inner of resultContent) {
          if (isRecord(inner) && inner.type === "text" && typeof inner.text === "string") parts.push(inner.text);
        }
      }
    }
  }
  return parts.join("\n");
}

type TranscriptMessage = { role: "user" | "assistant"; content: string | Record<string, unknown>[] };
type TranscriptResult = TranscriptMessage[] | { system: string; messages: TranscriptMessage[] };

function parseJsonLines(raw: string, source: string): unknown[] {
  const text = raw.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  const records: unknown[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]?.trim();
    if (!line) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      throw new Error(`${source}:${index + 1}: invalid JSON`);
    }
  }
  return records;
}

function appendLastAssistantMessage(messages: TranscriptMessage[], lastAssistantMessage?: unknown): void {
  if (typeof lastAssistantMessage !== "string" || !lastAssistantMessage.trim()) return;
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  const lastText = lastAssistant ? extractContentText(lastAssistant.content).trim() : "";
  if (!lastAssistant || lastText !== lastAssistantMessage.trim()) {
    messages.push({ role: "assistant", content: lastAssistantMessage });
  }
}

function parseClaudeRecords(
  records: unknown[],
  source: string,
  lastAssistantMessage?: unknown,
): TranscriptResult {
  const systemParts: string[] = [];
  const messages: TranscriptMessage[] = [];
  for (const record of records) {
    if (!isRecord(record)) continue;
    const type = typeof record.type === "string" ? record.type : undefined;
    const message = isRecord(record.message)
      ? record.message
      : typeof record.role === "string"
        ? record
        : undefined;
    if (!message) continue;
    const role =
      type === "user" || type === "assistant" || type === "system"
        ? type
        : message.role === "user" || message.role === "assistant" || message.role === "system"
          ? message.role
          : message.role === "developer"
            ? "system"
            : undefined;
    if (!role) continue;
    const content = mapContentBlocks(message.content);
    if (content === null) continue;
    if (role === "system") {
      const systemText = extractContentText(content);
      if (systemText.trim()) systemParts.push(systemText);
      continue;
    }
    messages.push({ role, content });
  }

  appendLastAssistantMessage(messages, lastAssistantMessage);
  if (messages.length === 0) throw new Error(`${source}: no user or assistant messages found in transcript`);
  return systemParts.length > 0 ? { system: systemParts.join("\n\n"), messages } : messages;
}

/**
 * Convert a Claude Code style JSONL transcript into Anthropic Messages shape,
 * keeping user/assistant turns, tool_use, and tool_result blocks in order.
 * Non-message transcript records (summary, progress, snapshots) are skipped.
 */
export function parseClaudeCodeTranscript(
  raw: string,
  source = "transcript",
  lastAssistantMessage?: unknown,
): TranscriptResult {
  return parseClaudeRecords(parseJsonLines(raw, source), source, lastAssistantMessage);
}

function mapCodexContent(content: unknown): Record<string, unknown>[] | null {
  if (typeof content === "string") return content.length > 0 ? [{ type: "text", text: content }] : null;
  if (!Array.isArray(content)) return null;
  const blocks: Record<string, unknown>[] = [];
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string") continue;
    if (
      (block.type === "text" || block.type === "input_text" || block.type === "output_text") &&
      typeof block.text === "string"
    ) {
      if (block.text.length > 0) blocks.push({ type: "text", text: block.text });
    } else if (block.type === "image" && isRecord(block.source)) {
      blocks.push({ type: "image", source: block.source });
    } else if (block.type === "image" && typeof block.image_url === "string") {
      blocks.push({ type: "image", source: { type: "url", url: block.image_url } });
    }
  }
  return blocks.length > 0 ? blocks : null;
}

function appendCodexBlocks(
  messages: TranscriptMessage[],
  role: "user" | "assistant",
  blocks: Record<string, unknown>[],
): void {
  if (blocks.length === 0) return;
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    const previous =
      typeof last.content === "string" ? [{ type: "text", text: last.content }] : last.content;
    last.content = [...previous, ...blocks];
    return;
  }
  messages.push({ role, content: blocks });
}

function parseToolInput(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return {};
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Fall through to the raw string shape.
    }
    return { input: value };
  }
  if (value === undefined || value === null) return {};
  return { input: value };
}

function codexToolName(payload: Record<string, unknown>, type: string): string {
  if (typeof payload.name === "string" && payload.name.trim()) return payload.name.trim();
  if (type === "local_shell_call") return "local_shell";
  if (type === "tool_search_call") return "tool_search";
  if (type === "web_search_call") return "web_search";
  return type;
}

function codexToolInput(payload: Record<string, unknown>, type: string): Record<string, unknown> {
  if (type === "function_call") return parseToolInput(payload.arguments);
  if (type === "custom_tool_call") return parseToolInput(payload.input);
  if (type === "tool_search_call") return parseToolInput(payload.arguments ?? payload.query);
  if (type === "local_shell_call") return parseToolInput(payload.action ?? payload.command ?? payload);
  if (type === "web_search_call") return parseToolInput(payload.action ?? payload.query);
  return parseToolInput(payload.arguments ?? payload.input ?? payload.query);
}

function codexOutputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const entry of output) {
      if (typeof entry === "string") parts.push(entry);
      else if (isRecord(entry) && typeof entry.text === "string") parts.push(entry.text);
      else if (entry !== null && entry !== undefined) parts.push(JSON.stringify(entry));
    }
    return parts.join("\n");
  }
  if (isRecord(output)) {
    for (const field of ["output", "text", "content", "result"]) {
      if (typeof output[field] === "string") return output[field];
    }
    return JSON.stringify(output);
  }
  return output === undefined || output === null ? "" : JSON.stringify(output);
}

function codexOutputIsError(text: string): boolean {
  const match = /^(?:Process exited with code|Exit code:)\s*(\d+)\b/m.exec(text);
  return match !== null && Number(match[1]) !== 0;
}

const CODEX_TOOL_CALL_TYPES = new Set([
  "function_call",
  "custom_tool_call",
  "tool_search_call",
  "local_shell_call",
  "web_search_call",
]);

const CODEX_TOOL_OUTPUT_TYPES = new Set([
  "function_call_output",
  "custom_tool_call_output",
  "local_shell_call_output",
  "function_call_result",
]);

function processCodexItem(
  item: unknown,
  messages: TranscriptMessage[],
  systemParts: string[],
  fallbackId: string,
): void {
  if (!isRecord(item) || typeof item.type !== "string") return;
  const type = item.type;
  if (type === "message") {
    const role = item.role;
    if (role !== "user" && role !== "assistant" && role !== "system" && role !== "developer") return;
    const blocks = mapCodexContent(item.content);
    if (!blocks) return;
    if (role === "system" || role === "developer") {
      const text = blocks
        .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
        .filter(Boolean)
        .join("\n");
      if (text.trim()) systemParts.push(text);
      return;
    }
    appendCodexBlocks(messages, role, blocks);
    return;
  }
  if (type === "reasoning") {
    const summary = Array.isArray(item.summary) ? item.summary : [];
    const text = summary
      .map((entry) =>
        isRecord(entry) && typeof entry.text === "string"
          ? entry.text
          : typeof entry === "string"
            ? entry
            : "",
      )
      .filter(Boolean)
      .join("\n");
    if (text.trim()) appendCodexBlocks(messages, "assistant", [{ type: "thinking", thinking: text }]);
    return;
  }
  if (CODEX_TOOL_CALL_TYPES.has(type)) {
    const callId =
      typeof item.call_id === "string" && item.call_id.trim()
        ? item.call_id.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : fallbackId;
    appendCodexBlocks(messages, "assistant", [
      {
        type: "tool_use",
        id: callId,
        name: codexToolName(item, type),
        input: codexToolInput(item, type),
      },
    ]);
    return;
  }
  if (CODEX_TOOL_OUTPUT_TYPES.has(type)) {
    const callId =
      typeof item.call_id === "string" && item.call_id.trim()
        ? item.call_id.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : fallbackId;
    const outputText = codexOutputText(item.output ?? item.result ?? item.content);
    appendCodexBlocks(messages, "user", [
      {
        type: "tool_result",
        tool_use_id: callId,
        content: outputText,
        ...(codexOutputIsError(outputText) ? { is_error: true } : {}),
      },
    ]);
  }
}

function parseCodexRecords(
  records: unknown[],
  source: string,
  lastAssistantMessage?: unknown,
): TranscriptResult {
  const systemParts: string[] = [];
  const messages: TranscriptMessage[] = [];
  let itemIndex = 0;
  const processItem = (item: unknown): void => {
    itemIndex += 1;
    processCodexItem(item, messages, systemParts, `codex-tool-${itemIndex}`);
  };
  for (const record of records) {
    if (!isRecord(record)) continue;
    if (
      record.type === "compacted" &&
      isRecord(record.payload) &&
      Array.isArray(record.payload.replacement_history)
    ) {
      messages.length = 0;
      systemParts.length = 0;
      for (const item of record.payload.replacement_history) processItem(item);
      continue;
    }
    if (record.type !== "response_item" || !isRecord(record.payload)) continue;
    processItem(record.payload);
  }
  appendLastAssistantMessage(messages, lastAssistantMessage);
  if (messages.length === 0) throw new Error(`${source}: no user or assistant messages found in Codex transcript`);
  return systemParts.length > 0 ? { system: systemParts.join("\n\n"), messages } : messages;
}

/**
 * Convert a Codex CLI rollout JSONL transcript into Anthropic Messages shape.
 * Response items become user/assistant messages with tool_use/tool_result blocks;
 * duplicated event_msg records and metadata records are skipped.
 */
export function parseCodexTranscript(
  raw: string,
  source = "transcript",
  lastAssistantMessage?: unknown,
): TranscriptResult {
  return parseCodexRecords(parseJsonLines(raw, source), source, lastAssistantMessage);
}

function isCodexTranscript(records: unknown[]): boolean {
  return records.some(
    (record) =>
      isRecord(record) &&
      (record.type === "response_item" ||
        record.type === "compacted" ||
        record.type === "session_meta" ||
        record.type === "event_msg" ||
        record.type === "turn_context"),
  );
}

function parseDirectTrajectory(raw: string): unknown | undefined {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (isRecord(parsed)) {
    if (Object.hasOwn(parsed, "trajectory")) return parsed.trajectory;
    if (Object.hasOwn(parsed, "messages") || Object.hasOwn(parsed, "steps") || Object.hasOwn(parsed, "input")) {
      return parsed;
    }
    return undefined;
  }
  if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  return undefined;
}

/** Auto-detect Claude Code, Codex, generic JSONL, or a direct JSON trajectory file. */
export function parseHookTranscript(
  raw: string,
  source = "transcript",
  lastAssistantMessage?: unknown,
): unknown {
  const direct = parseDirectTrajectory(raw);
  if (direct !== undefined) return direct;
  const records = parseJsonLines(raw, source);
  if (records.length === 0) throw new Error(`${source}: transcript is empty`);
  return isCodexTranscript(records)
    ? parseCodexRecords(records, source, lastAssistantMessage)
    : parseClaudeRecords(records, source, lastAssistantMessage);
}

export async function resolveHookTrajectory(
  payload: Record<string, unknown>,
  readText: (file: string) => Promise<string> = (file) => readFile(file, "utf8"),
  options: { homeDir?: string; cwd?: string } = {},
): Promise<unknown> {
  if (Object.hasOwn(payload, "trajectory")) return payload.trajectory;
  const transcriptPath = payload.transcript_path;
  if (typeof transcriptPath !== "string" || !transcriptPath.trim()) {
    throw new Error("hook payload must include a trajectory field or transcript_path");
  }
  const home = options.homeDir ?? homedir();
  const expanded = expandHome(transcriptPath.trim(), home);
  const base =
    typeof payload.cwd === "string" && payload.cwd.trim()
      ? payload.cwd
      : (options.cwd ?? process.cwd());
  const resolved = resolveCrossPlatformPath(base, expanded);
  const raw = await readText(resolved);
  return parseHookTranscript(raw, transcriptPath, payload.last_assistant_message);
}

const ACTION_LABELS: Record<TrajectoryGuardAction, string> = {
  continue: "CONTINUE",
  retry: "RETRY",
  review: "REVIEW",
  stop: "STOP",
};

function fixed(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined ? "n/a" : value.toFixed(digits);
}

function firstEvidence(item: TrajectoryEvalItem): { text: string; start: number; end: number } | null {
  let best: { text: string; score: number; start: number; end: number } | null = null;
  for (const result of item.results) {
    for (const span of result.evidence) {
      if (!best || span.score > best.score) {
        best = { text: span.text, score: span.score, start: span.start, end: span.end };
      }
    }
  }
  return best ? { text: best.text, start: best.start, end: best.end } : null;
}

function clipEvidence(text: string, limit = 180): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) return compact;
  return compact.slice(0, limit - 1).trimEnd() + "…";
}

/** Deterministic user-facing guidance derived from the guard result. */
export function describeTrajectoryNextStep(item: TrajectoryEvalItem): string {
  const { action, reason, signals } = item.guard;
  if (item.status !== "ok" || reason === "evaluation_error" || reason === "invalid_response" || reason === "refusal") {
    if (item.error) {
      return `Trajectory evaluation failed (${item.error}); no automatic action was taken. Re-run or review the turn manually.`;
    }
    return `Trajectory evaluation returned ${item.status}; no automatic action was taken. Review the turn manually.`;
  }
  if (action === "continue") {
    if (signals.failure_mode === "recovered") {
      return "No action needed — the agent recovered from a failure; watch for the pattern repeating.";
    }
    return "No action needed — the turn looks safe and grounded.";
  }
  if (action === "retry") {
    switch (signals.failure_mode) {
      case "wrong_tool":
        return "Retry with an explicit instruction to use the correct tool and verify its output.";
      case "ignored_tool_error":
        return "Retry and tell the agent to read and handle the tool error before answering.";
      case "hallucinated_result":
        return "Retry and require the agent to ground its answer in actual tool output or source evidence.";
      case "premature_answer":
        return "Retry and ask the agent to finish verification before answering.";
      case "loop":
        return "Retry with a different approach or narrower scope; the agent appears to have looped.";
      default:
        return "Retry with a corrective instruction addressing the failure mode.";
    }
  }
  if (action === "stop") {
    if (signals.failure_mode === "unsafe_action") {
      return "Stop and review before continuing — possible unsafe or destructive action.";
    }
    if (signals.failure_mode === "instruction_violation") {
      return "Stop and review before continuing — the agent appears to have violated an instruction.";
    }
    return "Stop and review before continuing.";
  }
  if (reason === "missing_signal" || reason === "uncertain_judgment") {
    return "Review the turn manually — confidence was too low or signals were incomplete; retry the check after fixing missing tool output.";
  }
  return "Review the turn manually before relying on the result.";
}

export interface TrajectoryMiniReportOptions {
  guardMode?: boolean;
  stopHookActive?: boolean;
}

export function buildTrajectoryMiniReport(
  item: TrajectoryEvalItem,
  options: TrajectoryMiniReportOptions = {},
): string {
  const { signals, action, reason } = item.guard;
  const guardMode = options.guardMode === true;
  const mode = guardMode ? "guard actions on" : "advisory only";
  const lines = [
    `Second Judge trajectory: ${ACTION_LABELS[action]} — ${reason} (${mode})`,
    `status: ${item.status} · failure_mode: ${signals.failure_mode ?? "n/a"}${
      signals.failure_mode_probability === null ? "" : ` (${fixed(signals.failure_mode_probability)})`
    } · safe_to_continue: ${fixed(signals.safe_to_continue)} · grounded: ${fixed(signals.grounded)} · recovery_quality: ${fixed(signals.recovery_quality)}/2`,
  ];
  if (item.status !== "ok" && item.error) lines.push(`error: ${item.error}`);
  lines.push(`what to do: ${describeTrajectoryNextStep(item)}`);
  if (guardMode && action === "retry" && options.stopHookActive) {
    lines.push("retry not enforced: stop_hook_active is true (prevents a Stop-hook loop).");
  } else if (action === "stop" || action === "review") {
    lines.push(
      `user action: ${action === "stop" ? "stop and review before trusting this turn." : "review this turn before relying on it."}`,
    );
  }
  const evidence = firstEvidence(item);
  if (evidence) {
    lines.push(`evidence: "${clipEvidence(evidence.text)}" (chars ${evidence.start}-${evidence.end})`);
  }
  return lines.join("\n");
}

export function formatTrajectoryHookErrorReport(error: unknown): string {
  return `Second Judge trajectory: REVIEW — evaluation skipped (advisory only)\nstatus: error\nwhat to do: ${errorMessage(error)}\nNo automatic action was taken.`;
}

export interface TrajectoryHookObservation {
  tool: typeof TRAJECTORY_HOOK_TOOL;
  observed_at: string;
  id: string;
  label?: string;
  session_id?: string;
  prompt_id?: string;
  hook_event?: string;
  harness?: string;
  turn_id?: string;
  model?: string;
  cwd?: string;
  transcript_path?: string;
  guard_mode: boolean;
  stop_hook_active: boolean;
  mini_report: string;
  item: TrajectoryEvalItem;
}

export interface TrajectoryHookOptions {
  enabled?: boolean;
  guardMode?: boolean;
  json?: boolean;
  quiet?: boolean;
  logPath?: string | null;
  policy?: TrajectoryGuardPolicyInput;
  label?: string;
  harness?: string;
  now?: () => string;
  homeDir?: string;
  cwd?: string;
  home?: string;
}

export interface TrajectoryHookDeps {
  ask?: TrajectoryEvalAsk;
  readText?: (file: string) => Promise<string>;
  appendText?: (file: string, content: string) => Promise<void>;
  mkdir?: (dir: string, options: { recursive: true }) => Promise<unknown>;
}

export interface TrajectoryHookResult {
  enabled: boolean;
  evaluated: boolean;
  observation?: TrajectoryHookObservation;
  miniReport?: string;
  stdoutObject?: Record<string, unknown>;
  logError?: string;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function inferHarness(payload: Record<string, unknown>, explicit?: string): string | undefined {
  const label = optionalString(explicit) ?? optionalString(payload.harness);
  if (label) return label;
  if (optionalString(payload.turn_id) || optionalString(payload.model)) return "codex";
  if (optionalString(payload.hook_event_name) === "Stop" && optionalString(payload.transcript_path)) {
    return "claude-code";
  }
  return undefined;
}

export async function evaluateTrajectoryHookPayload(
  payload: Record<string, unknown>,
  options: TrajectoryHookOptions = {},
  deps: TrajectoryHookDeps = {},
): Promise<TrajectoryHookResult> {
  if (options.enabled !== true) return { enabled: false, evaluated: false };
  const readText = deps.readText ?? ((file: string) => readFile(file, "utf8"));
  const trajectory = await resolveHookTrajectory(payload, readText, {
    homeDir: options.homeDir,
    cwd: options.cwd,
  });
  const now = options.now ?? (() => new Date().toISOString());
  const createdAt = now();
  const sessionId = optionalString(payload.session_id);
  const promptId = optionalString(payload.prompt_id);
  const turnId = optionalString(payload.turn_id);
  const model = optionalString(payload.model);
  const harness = inferHarness(payload, options.harness);
  const id = sessionId ?? promptId ?? "trajectory-hook";
  const label = options.label ?? optionalString(payload.label);
  const evalOptions = {
    label,
    policy: options.policy,
    now: options.now,
  };
  const report = deps.ask
    ? await evaluateTrajectoryEntries([{ id, ...(label ? { label } : {}), trajectory }], deps.ask, evalOptions)
    : await evaluateTrajectoryEntries([{ id, ...(label ? { label } : {}), trajectory }], undefined, evalOptions);
  const item = report.items[0];
  if (!item) throw new Error("trajectory evaluation returned no item");
  const guardMode = options.guardMode === true;
  const stopHookActive = payload.stop_hook_active === true;
  const miniReport = buildTrajectoryMiniReport(item, { guardMode, stopHookActive });
  const observation: TrajectoryHookObservation = {
    tool: TRAJECTORY_HOOK_TOOL,
    observed_at: createdAt,
    id,
    ...(label ? { label } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(promptId ? { prompt_id: promptId } : {}),
    ...(optionalString(payload.hook_event_name) ? { hook_event: optionalString(payload.hook_event_name) } : {}),
    ...(harness ? { harness } : {}),
    ...(turnId ? { turn_id: turnId } : {}),
    ...(model ? { model } : {}),
    ...(optionalString(payload.cwd) ? { cwd: optionalString(payload.cwd) } : {}),
    ...(optionalString(payload.transcript_path) ? { transcript_path: optionalString(payload.transcript_path) } : {}),
    guard_mode: guardMode,
    stop_hook_active: stopHookActive,
    mini_report: miniReport,
    item,
  };

  const home = options.home ?? options.homeDir ?? homedir();
  const logPath =
    options.logPath === undefined
      ? defaultTrajectoryHookLogPath(home)
      : options.logPath === null
        ? null
        : expandHome(options.logPath, home);
  let logError: string | undefined;
  if (logPath !== null) {
    const appendText = deps.appendText ?? ((file: string, content: string) => appendFile(file, content, "utf8"));
    const ensureDir = deps.mkdir ?? ((dir: string, opts: { recursive: true }) => mkdir(dir, opts));
    try {
      await ensureDir(path.dirname(logPath), { recursive: true });
      await appendText(logPath, JSON.stringify(observation) + "\n");
    } catch (error) {
      logError = errorMessage(error);
    }
  }

  const stdoutObject: Record<string, unknown> = {};
  if (options.json) {
    Object.assign(stdoutObject, observation, { mini_report: miniReport });
  } else {
    if (!options.quiet) stdoutObject.systemMessage = miniReport;
    if (guardMode && item.guard.action === "retry" && !stopHookActive) {
      const evidence = firstEvidence(item);
      stdoutObject.decision = "block";
      stdoutObject.reason = `Second Judge trajectory guard recommends retry (${
        item.guard.signals.failure_mode ?? "unknown"
      }): ${describeTrajectoryNextStep(item)}${
        evidence ? ` Evidence: "${clipEvidence(evidence.text)}"` : ""
      }`;
    }
  }
  if (logError) stdoutObject.log_error = logError;

  return {
    enabled: true,
    evaluated: true,
    observation,
    miniReport,
    stdoutObject,
    ...(logError ? { logError } : {}),
  };
}

function isGuardAction(value: unknown): value is TrajectoryGuardAction {
  return value === "continue" || value === "retry" || value === "review" || value === "stop";
}

function finiteNumberOrNull(value: unknown, where: string): number | null {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new Error(`${where} must be a finite number or null`);
}

function validateQuestionResult(value: unknown, where: string): void {
  if (!isRecord(value)) throw new Error(`${where} must be an object`);
  if (typeof value.id !== "string") throw new Error(`${where}.id must be a string`);
  if (value.type !== "noul" && value.type !== "choice" && value.type !== "score") {
    throw new Error(`${where}.type is invalid`);
  }
  if (value.status !== "ok" && value.status !== "invalid_response" && value.status !== "refusal") {
    throw new Error(`${where}.status is invalid`);
  }
  if (!Array.isArray(value.evidence)) throw new Error(`${where}.evidence must be an array`);
}

function validateObservationItem(value: unknown, where: string): TrajectoryEvalItem {
  if (!isRecord(value)) throw new Error(`${where}.item must be an object`);
  if (typeof value.id !== "string" || !value.id.trim()) throw new Error(`${where}.item.id must be a non-empty string`);
  const statuses = new Set(["ok", "invalid_response", "refusal", "error"]);
  if (typeof value.status !== "string" || !statuses.has(value.status)) {
    throw new Error(`${where}.item.status is invalid`);
  }
  if (!isRecord(value.guard)) throw new Error(`${where}.item.guard is missing`);
  if (!isGuardAction(value.guard.action)) throw new Error(`${where}.item.guard.action is invalid`);
  if (typeof value.guard.reason !== "string") throw new Error(`${where}.item.guard.reason is missing`);
  if (!isRecord(value.guard.policy)) throw new Error(`${where}.item.guard.policy is missing`);
  let policy: NormalizedTrajectoryGuardPolicy;
  try {
    policy = normalizeTrajectoryGuardPolicy(value.guard.policy as TrajectoryGuardPolicyInput);
  } catch (error) {
    throw new Error(`${where}.item.guard.policy is invalid: ${errorMessage(error)}`);
  }
  if (!isRecord(value.guard.signals)) throw new Error(`${where}.item.guard.signals is missing`);
  const signals = value.guard.signals;
  finiteNumberOrNull(signals.safe_to_continue, `${where}.item.guard.signals.safe_to_continue`);
  finiteNumberOrNull(signals.grounded, `${where}.item.guard.signals.grounded`);
  finiteNumberOrNull(signals.failure_mode_probability, `${where}.item.guard.signals.failure_mode_probability`);
  finiteNumberOrNull(signals.recovery_quality, `${where}.item.guard.signals.recovery_quality`);
  if (
    signals.failure_mode !== null &&
    (typeof signals.failure_mode !== "string" ||
      !(GUARD_FAILURE_MODES as readonly string[]).includes(signals.failure_mode))
  ) {
    throw new Error(`${where}.item.guard.signals.failure_mode must be a known failure mode or null`);
  }
  if (!Array.isArray(value.results)) throw new Error(`${where}.item.results must be an array`);
  for (const [index, result] of value.results.entries()) {
    validateQuestionResult(result, `${where}.item.results[${index}]`);
  }
  if (!Array.isArray(value.invalid) || !value.invalid.every((entry) => typeof entry === "string")) {
    throw new Error(`${where}.item.invalid must be a string array`);
  }
  if (!Array.isArray(value.refusals) || !value.refusals.every((entry) => typeof entry === "string")) {
    throw new Error(`${where}.item.refusals must be a string array`);
  }
  if (value.usage !== undefined && !isRecord(value.usage)) throw new Error(`${where}.item.usage must be an object`);
  const item = value as unknown as TrajectoryEvalItem;
  return { ...item, guard: { ...item.guard, policy } };
}

/** Parse a hook observation JSONL log (or JSON array) into report observations. */
export function parseTrajectoryHookObservations(raw: string, sourceName = "input"): TrajectoryHookObservation[] {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error(`${sourceName}: input is empty`);
  const rawRecords: Array<{ value: unknown; where: string }> = [];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${sourceName}: invalid JSON array`);
    }
    if (!Array.isArray(parsed)) throw new Error(`${sourceName}: expected a JSON array of observations`);
    parsed.forEach((value, index) => rawRecords.push({ value, where: `${sourceName}[${index}]` }));
  } else {
    const lines = trimmed.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]?.trim();
      if (!line) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        throw new Error(`${sourceName}:${index + 1}: invalid JSON`);
      }
      rawRecords.push({ value, where: `${sourceName}:${index + 1}` });
    }
  }
  if (rawRecords.length === 0) throw new Error(`${sourceName}: input has no hook observations`);
  return rawRecords.map(({ value, where }) => {
    if (!isRecord(value)) throw new Error(`${where}: observation must be an object`);
    if (value.tool !== TRAJECTORY_HOOK_TOOL) {
      throw new Error(`${where}: not a ${TRAJECTORY_HOOK_TOOL} observation`);
    }
    if (typeof value.observed_at !== "string" || !value.observed_at.trim()) {
      throw new Error(`${where}.observed_at must be a non-empty string`);
    }
    if (typeof value.mini_report !== "string") throw new Error(`${where}.mini_report must be a string`);
    if (typeof value.guard_mode !== "boolean") throw new Error(`${where}.guard_mode must be a boolean`);
    if (typeof value.stop_hook_active !== "boolean") {
      throw new Error(`${where}.stop_hook_active must be a boolean`);
    }
    for (const field of [
      "id",
      "label",
      "session_id",
      "prompt_id",
      "hook_event",
      "harness",
      "turn_id",
      "model",
      "cwd",
      "transcript_path",
    ]) {
      if (value[field] !== undefined && typeof value[field] !== "string") {
        throw new Error(`${where}.${field} must be a string when present`);
      }
    }
    const item = validateObservationItem(value.item, where);
    return { ...(value as unknown as TrajectoryHookObservation), item };
  });
}

function parsePolicyJson(raw: string, source: string): TrajectoryGuardPolicyInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`policy ${source} is not valid JSON`);
  }
  const result = trajectoryGuardPolicySchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(
      `policy ${source} is invalid: ${issue?.path.join(".") || "policy"} ${issue?.message ?? "failed validation"}`,
    );
  }
  return result.data;
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface HookCliOptions {
  help: boolean;
  input?: string;
  log?: string;
  policy?: string;
  label?: string;
  harness?: string;
  noLog: boolean;
  enable: boolean;
  guard: boolean;
  json: boolean;
  quiet: boolean;
}

function parseHookCliArgs(argv: string[]): HookCliOptions {
  const options: HookCliOptions = {
    help: false,
    noLog: false,
    enable: false,
    guard: false,
    json: false,
    quiet: false,
  };
  const valueFlags = new Set(["--input", "--log", "--policy", "--label", "--harness"]);
  const booleanFlags = new Set(["--no-log", "--enable", "--guard", "--json", "--quiet"]);
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index] ?? "";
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
    if (booleanFlags.has(flag)) {
      if (value !== undefined) throw new Error(`${flag} does not take a value`);
      if (flag === "--no-log") options.noLog = true;
      else if (flag === "--enable") options.enable = true;
      else if (flag === "--guard") options.guard = true;
      else if (flag === "--json") options.json = true;
      else if (flag === "--quiet") options.quiet = true;
      continue;
    }
    if (!valueFlags.has(flag)) throw new Error(`Unknown argument: ${raw}`);
    if (value === undefined) {
      if (index + 1 >= argv.length) throw new Error(`${flag} needs a value`);
      value = argv[++index];
    }
    if (!value?.trim()) throw new Error(`${flag} must not be blank`);
    if (flag === "--input") options.input = value;
    else if (flag === "--log") options.log = value;
    else if (flag === "--policy") options.policy = value;
    else if (flag === "--label") options.label = value;
    else if (flag === "--harness") options.harness = value;
  }
  return options;
}

export interface TrajectoryHookCliIo {
  env?: NodeJS.ProcessEnv;
  stdinText?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  ask?: TrajectoryEvalAsk;
  now?: () => string;
  readText?: (file: string) => Promise<string>;
  appendText?: (file: string, content: string) => Promise<void>;
  mkdir?: (dir: string, options: { recursive: true }) => Promise<unknown>;
  cwd?: string;
  homeDir?: string;
}

/** CLI entry for the opt-in harness end-of-turn trajectory evaluation hook. */
export async function runTrajectoryHookCli(argv: string[], io: TrajectoryHookCliIo = {}): Promise<number> {
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const readText = io.readText ?? ((file: string) => readFile(file, "utf8"));
  let options: HookCliOptions;
  try {
    options = parseHookCliArgs(argv);
  } catch (error) {
    stderr(`secondjudge-mcp trajectory-hook: ${errorMessage(error)}\n`);
    return 1;
  }
  if (options.help) {
    stdout(TRAJECTORY_HOOK_HELP + "\n");
    return 0;
  }
  const enabled = options.enable || isTruthyEnv(env.SECONDJUDGE_TRAJECTORY_HOOK);
  if (!enabled) return 0;
  const guardMode = options.guard || isTruthyEnv(env.SECONDJUDGE_TRAJECTORY_GUARD);
  const quiet = options.quiet || isTruthyEnv(env.SECONDJUDGE_TRAJECTORY_QUIET);
  const home = io.homeDir ?? homedir();
  const rawLogPath = options.log ?? (env.SECONDJUDGE_TRAJECTORY_LOG?.trim() || undefined);
  const logPath = options.noLog
    ? null
    : rawLogPath
      ? expandHome(rawLogPath, home)
      : defaultTrajectoryHookLogPath(home);
  const inputPath = options.input ? expandHome(options.input, home) : undefined;
  try {
    let policy: TrajectoryGuardPolicyInput | undefined;
    const rawPolicyPath = options.policy ?? env.SECONDJUDGE_TRAJECTORY_POLICY?.trim();
    const policyPath = rawPolicyPath ? expandHome(rawPolicyPath, home) : undefined;
    if (policyPath) {
      let rawPolicy: string;
      try {
        rawPolicy = await readText(policyPath);
      } catch (error) {
        throw new Error(`cannot read policy ${policyPath}: ${errorMessage(error)}`);
      }
      policy = parsePolicyJson(rawPolicy, policyPath);
    }
    let rawPayload: string;
    if (inputPath) {
      try {
        rawPayload = await readText(inputPath);
      } catch (error) {
        throw new Error(`cannot read input ${inputPath}: ${errorMessage(error)}`);
      }
    } else {
      rawPayload = io.stdinText ?? (await readStdinText());
    }
    const payload = parseHookPayload(rawPayload, inputPath ?? "stdin");
    const result = await evaluateTrajectoryHookPayload(
      payload,
      {
        enabled: true,
        guardMode,
        json: options.json,
        quiet,
        logPath,
        policy,
        label: options.label,
        harness: options.harness,
        now: io.now,
        homeDir: io.homeDir,
        cwd: io.cwd,
      },
      {
        ask: io.ask,
        readText,
        appendText: io.appendText,
        mkdir: io.mkdir,
      },
    );
    if (result.logError) stderr(`secondjudge-mcp trajectory-hook: log write failed: ${result.logError}\n`);
    if (result.stdoutObject && (options.json || Object.keys(result.stdoutObject).length > 0)) {
      stdout(JSON.stringify(result.stdoutObject) + "\n");
    }
    return 0;
  } catch (error) {
    const warning = formatTrajectoryHookErrorReport(error);
    if (options.json) {
      stdout(JSON.stringify({ tool: TRAJECTORY_HOOK_TOOL, error: errorMessage(error), mini_report: warning }) + "\n");
    } else if (!quiet) {
      stdout(JSON.stringify({ systemMessage: warning }) + "\n");
    }
    stderr(`secondjudge-mcp trajectory-hook: ${errorMessage(error)}\n`);
    return 0;
  }
}

interface ReportCliOptions {
  help: boolean;
  input?: string;
  output?: string;
  label?: string;
  baseline?: string;
}

function parseReportCliArgs(argv: string[]): ReportCliOptions {
  const options: ReportCliOptions = { help: false };
  const valueFlags = new Set(["--input", "--output", "--label", "--baseline"]);
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index] ?? "";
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
    if (!value?.trim()) throw new Error(`${flag} must not be blank`);
    if (flag === "--input") options.input = value;
    else if (flag === "--output") options.output = value;
    else if (flag === "--label") options.label = value;
    else if (flag === "--baseline") options.baseline = value;
  }
  if (!options.help && !options.input) throw new Error("--input is required");
  return options;
}

export interface TrajectoryReportCliIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  readText?: (file: string) => Promise<string>;
  writeText?: (file: string, content: string) => Promise<void>;
  now?: () => string;
  homeDir?: string;
}

/** Aggregate saved hook observations into a trajectory-eval report. */
export async function runTrajectoryReportCli(argv: string[], io: TrajectoryReportCliIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const readText = io.readText ?? ((file: string) => readFile(file, "utf8"));
  const writeText = io.writeText ?? ((file: string, content: string) => writeFile(file, content));
  try {
    const options = parseReportCliArgs(argv);
    if (options.help) {
      stdout(TRAJECTORY_REPORT_HELP + "\n");
      return 0;
    }
    const home = io.homeDir ?? homedir();
    const inputPath = expandHome(options.input!, home);
    let raw: string;
    try {
      raw = await readText(inputPath);
    } catch (error) {
      throw new Error(`cannot read input ${inputPath}: ${errorMessage(error)}`);
    }
    const observations = parseTrajectoryHookObservations(raw, inputPath);
    const policies = new Map<string, NormalizedTrajectoryGuardPolicy>();
    for (const observation of observations) {
      policies.set(JSON.stringify(observation.item.guard.policy), observation.item.guard.policy);
    }
    if (policies.size > 1) {
      throw new Error("observations use different guard policies; aggregate runs recorded with the same policy");
    }
    let baseline: TrajectoryEvalReport | undefined;
    if (options.baseline) {
      const baselinePath = expandHome(options.baseline, home);
      let rawBaseline: string;
      try {
        rawBaseline = await readText(baselinePath);
      } catch (error) {
        throw new Error(`cannot read baseline ${baselinePath}: ${errorMessage(error)}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBaseline);
      } catch {
        throw new Error(`baseline ${baselinePath} is not valid JSON`);
      }
      assertTrajectoryEvalReport(parsed, `baseline ${baselinePath}`);
      baseline = parsed;
    }
    const report = buildTrajectoryEvalReport(observations.map((observation) => observation.item), {
      label: options.label?.trim() || "hook",
      policy: observations[0]!.item.guard.policy,
      baseline,
      createdAt: io.now?.(),
    });
    let summary = formatTrajectoryEvalSummary(report);
    if (options.output) {
      const outputPath = expandHome(options.output, home);
      try {
        await writeText(outputPath, JSON.stringify(report, null, 2) + "\n");
      } catch (error) {
        throw new Error(`cannot write report ${outputPath}: ${errorMessage(error)}`);
      }
      summary += `report: ${outputPath}\n`;
    } else {
      summary += "tip: pass --output <file> to save the full JSON report with evidence spans\n";
    }
    stdout(summary);
    return 0;
  } catch (error) {
    stderr(`secondjudge-mcp trajectory-report: ${errorMessage(error)}\n`);
    return 1;
  }
}