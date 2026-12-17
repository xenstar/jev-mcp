#!/usr/bin/env node
// Second Judge completion gate for Codex hooks.
//
// This is the Codex counterpart of examples/opencode-gate/secondjudge-gate.js:
// PreToolUse denies Backlog.md Done transitions without an accepted gate
// receipt, PostToolUse tracks edits and secondjudge_* calls per session and
// injects the Definition of Done gate item after `backlog init`,
// UserPromptSubmit reminds the agent when edits are unjudged, and Stop shows
// an advisory reminder by default (or blocks with SECONDJUDGE_GATE_STRICT=1).
//
// Hooks fail open: unexpected errors leave stdout empty and exit 0 so Codex's
// own flow continues. Only an explicit missing-receipt Done edit is denied.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DOD_ITEM =
  "secondjudge_gate returned auto accept on the final diff, test output, and claims; receipt recorded in notes.";
export const RECEIPT_RE =
  /(?:\bSecond Judge:\s*✅\s*(?:Accepted|Checked and approved|Passed)\b[^\r\n]*\bsecondjudge_gate\b|\bSecondJudge:\s*secondjudge_gate\b[^\r\n]*\|\s*(?:✅\s*)?accepted\b)/i;
export const REMINDER =
  "[Second Judge] Files or commands changed since the last secondjudge_* call. Before your final answer run secondjudge_gate (patch) or secondjudge_verify (claims), and end with a short plain-language receipt, e.g.: " +
  "🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)";

export const SHELL_TOOL_RE = /^(?:Bash|Shell|exec_command|exec|local_shell|powershell)$/i;
export const MUTATING_TOOL_RE = /^(?:Edit|Write|Patch|MultiEdit|NotebookEdit|apply_patch)$/i;
export const MUTATING_BASH_RE =
  /(Set-Content|Add-Content|Out-File|New-Item\s+-ItemType\s+File|Remove-Item|Move-Item|Copy-Item|(^|[^0-9])>{1,2}\s*[^&]|sed\s+-i|git\s+(commit|merge|rebase|reset|checkout|switch|cherry-pick)|npm\s+(install|i|run\s+build)|pnpm\s+(install|add|run\s+build)|yarn\s+(install|add)|apply_patch|backlog\s+task\s+(create|edit))/i;
// Only tools that actually adjudicate the work clear the unjudged flag.
// Utility primitives (find, classify, rerank, extract, probability, audit,
// compare, decide, screen, trajectory) may count as Second Judge usage but
// must not make an edited worktree look judged.
export const ADJUDICATIVE_TOOL_RE = /(?:^|[._:\/-])(?:secondjudge[_-])?(?:gate|verify|review)$/i;
// Codex's tool event names concatenate the MCP namespace and tool name, e.g.
// "mcp__secondjudge" + "secondjudge_gate" => "mcp__secondjudgesecondjudge_gate".
const MCP_SERVER_PREFIX_RE = /^mcp__second[-_]?judge(?:__)?/i;

const AUDIT_MAX_BYTES = 5 * 1024 * 1024;

export function gateHome(env = process.env) {
  const custom = typeof env.SECONDJUDGE_GATE_HOME === "string" ? env.SECONDJUDGE_GATE_HOME.trim() : "";
  return custom ? path.resolve(custom) : path.join(os.homedir(), ".codex");
}

export function auditFile(env = process.env) {
  return path.join(gateHome(env), "secondjudge-audit.jsonl");
}

export function sessionFile(sessionId, env = process.env) {
  const key = String(sessionId || "default").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "default";
  return path.join(gateHome(env), "secondjudge-gate", "sessions", key + ".json");
}

export function audit(record, env = process.env) {
  try {
    const file = auditFile(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size >= AUDIT_MAX_BYTES) {
        const backup = file + ".1";
        try {
          fs.unlinkSync(backup);
        } catch {}
        fs.renameSync(file, backup);
      }
    } catch {}
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n", "utf8");
  } catch {}
}

export function readAudit(env = process.env) {
  try {
    return fs
      .readFileSync(auditFile(env), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function emptyState() {
  return { dirty: false, judgedSinceDirty: false, judgeCalls: 0, dirtyEvents: 0 };
}

export function loadState(sessionId, env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionFile(sessionId, env), "utf8"));
    return {
      dirty: raw.dirty === true,
      judgedSinceDirty: raw.judgedSinceDirty === true,
      judgeCalls: Number.isFinite(raw.judgeCalls) ? raw.judgeCalls : 0,
      dirtyEvents: Number.isFinite(raw.dirtyEvents) ? raw.dirtyEvents : 0,
    };
  } catch {
    return emptyState();
  }
}

export function saveState(sessionId, state, env = process.env) {
  const file = sessionFile(sessionId, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state), "utf8");
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function readConfigDir(cwd) {
  const candidates = [
    path.join(cwd, "backlog.config.yml"),
    path.join(cwd, "backlog", "config.yml"),
    path.join(cwd, ".backlog", "config.yml"),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, "utf8");
      const match = text.match(/^backlog_directory:\s*["']?([^"'\r\n#]+)/m);
      if (match && match[1]) return match[1].trim();
    } catch {}
  }
  return null;
}

export function findBacklogConfigFiles(cwd) {
  const dirs = new Set(["backlog", ".backlog"]);
  const configured = readConfigDir(cwd);
  if (configured) dirs.add(configured);
  const files = [path.join(cwd, "backlog.config.yml")];
  for (const dir of dirs) {
    files.push(path.join(cwd, dir, "config.yml"));
    files.push(path.join(cwd, dir, "config.yaml"));
  }
  return files;
}

export function findTaskFile(cwd, id) {
  const dirs = new Set(["backlog", ".backlog"]);
  const configured = readConfigDir(cwd);
  if (configured) dirs.add(configured);
  const re = new RegExp("^" + escapeRegExp(id) + "(?:\\s+-|\\s|\\.md)", "i");
  const stack = [];
  for (const dir of dirs) stack.push(path.join(cwd, dir, "tasks"));
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md") && re.test(entry.name)) {
        return { file: full, content: fs.readFileSync(full, "utf8") };
      }
    }
  }
  return null;
}

export function parseStatusChange(command) {
  if (!/\bbacklog(?:\.ps1|\.cmd|\.exe)?\s+task\s+edit\b/i.test(command)) return null;
  const match = command.match(/(?:^|\s)(?:-s|--status)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i);
  if (!match) return null;
  const status = (match[1] || match[2] || match[3] || "").trim();
  if (status.toLowerCase() !== "done") return null;
  const ids = Array.from(new Set(command.match(/\b[A-Za-z][A-Za-z0-9]*-\d+(?:\.\d+)*\b/g) || []));
  return { status, ids };
}

export function injectDod(cwd) {
  for (const file of findBacklogConfigFiles(cwd)) {
    try {
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      if (/^definition_of_done:/m.test(text)) return file;
      const prefix = text.endsWith("\n") ? "" : "\n";
      const block = prefix + "definition_of_done:\n  - \"" + DOD_ITEM + "\"\n";
      fs.writeFileSync(file, text + block, "utf8");
      return file;
    } catch {}
  }
  return null;
}

export function commandFromInput(input) {
  if (typeof input === "string") return input;
  if (Array.isArray(input)) return input.map(String).join(" ");
  if (!input || typeof input !== "object") return "";
  const value = input.command ?? input.cmd ?? input.script ?? input.command_line ?? input.commandLine;
  if (Array.isArray(value)) return value.map(String).join(" ");
  return value == null ? "" : String(value);
}

function rawToolName(payload) {
  return String(payload.tool_name ?? payload.toolName ?? "");
}

function bareToolName(payload) {
  return rawToolName(payload).replace(/^functions\./i, "");
}

export function sessionId(payload) {
  return String(payload.session_id ?? payload.sessionId ?? "default");
}

export function cwdOf(payload) {
  return payload.cwd || payload.workdir || payload.directory || process.cwd();
}

export function isAdjudicativeSecondJudgeCall(payload = {}) {
  if (!isSecondJudgeCall(payload)) return false;
  const raw = rawToolName(payload);
  const withoutMcpServer = raw.replace(MCP_SERVER_PREFIX_RE, "");
  return ADJUDICATIVE_TOOL_RE.test(withoutMcpServer);
}

function payloadInput(payload) {
  return payload.tool_input ?? payload.toolInput ?? payload.args ?? null;
}

function isSecondJudgeCall(payload) {
  const raw = rawToolName(payload);
  const bare = bareToolName(payload).toLowerCase();
  return /secondjudge/i.test(raw) || /^secondjudge_/i.test(bare);
}

export function strictEnabled(env = process.env) {
  const value = String(env.SECONDJUDGE_GATE_STRICT ?? "").trim().toLowerCase();
  return value === "1" || value === "true";
}

export function preToolUse(payload = {}, env = process.env) {
  if (!SHELL_TOOL_RE.test(bareToolName(payload))) return null;
  const command = commandFromInput(payloadInput(payload));
  const change = parseStatusChange(command);
  if (!change || !change.ids.length) return null;
  const cwd = cwdOf(payload);
  const sid = sessionId(payload);
  for (const id of change.ids) {
    const task = findTaskFile(cwd, id);
    if (!task) continue;
    if (!RECEIPT_RE.test(task.content)) {
      audit({ type: "blocked", sessionID: sid, task: id, cwd }, env);
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            "Second Judge gate blocked marking " +
            id +
            " Done. The task has no accepted secondjudge_gate receipt. " +
            "Run secondjudge_gate on the final diff, test output, and claims first. " +
            "Only if it auto-accepts, run: backlog task edit " +
            id +
            ' --append-notes "🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)" and then mark Done. ' +
            "If it does not auto-accept, leave the task In Progress and report the unresolved items.",
        },
      };
    }
  }
  return null;
}

export function postToolUse(payload = {}, env = process.env) {
  const sid = sessionId(payload);
  const rawTool = rawToolName(payload);

  if (isSecondJudgeCall(payload)) {
    const state = loadState(sid, env);
    const adjudicative = isAdjudicativeSecondJudgeCall(payload);
    state.judgeCalls += 1;
    if (adjudicative) state.judgedSinceDirty = true;
    saveState(sid, state, env);
    audit({ type: "judge_call", sessionID: sid, tool: rawTool, adjudicative }, env);
    return null;
  }

  const tool = bareToolName(payload);
  const command = commandFromInput(payloadInput(payload));
  const cwd = cwdOf(payload);

  if (SHELL_TOOL_RE.test(tool) && /\bbacklog(?:\.ps1|\.cmd|\.exe)?\s+init\b/i.test(command)) {
    const file = injectDod(cwd);
    if (file) audit({ type: "dod_injected", sessionID: sid, file }, env);
  }

  let dirty = MUTATING_TOOL_RE.test(tool);
  if (!dirty && SHELL_TOOL_RE.test(tool) && command && MUTATING_BASH_RE.test(command)) dirty = true;
  if (dirty) {
    const state = loadState(sid, env);
    state.dirty = true;
    state.dirtyEvents += 1;
    state.judgedSinceDirty = false;
    saveState(sid, state, env);
  }
  return null;
}

export function userPromptSubmit(payload = {}, env = process.env) {
  const state = loadState(sessionId(payload), env);
  if (!(state.dirty && !state.judgedSinceDirty)) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: REMINDER,
    },
  };
}

export function stopHook(payload = {}, env = process.env) {
  const sid = sessionId(payload);
  const state = loadState(sid, env);
  const pending = state.dirty && !state.judgedSinceDirty;
  const stopHookActive = payload.stop_hook_active === true;
  const strict = strictEnabled(env);
  const record = {
    type: "stop",
    sessionID: sid,
    dirty: state.dirty,
    judgedSinceDirty: state.judgedSinceDirty,
    judgeCalls: state.judgeCalls,
    dirtyEvents: state.dirtyEvents,
    unjudged: pending,
    mode: strict ? "strict" : "advisory",
    stopHookActive,
  };
  if (!pending) {
    audit(record, env);
    return null;
  }
  const text =
    REMINDER + " If the work is not finished, report what remains instead of claiming completion.";
  if (strict && !stopHookActive) {
    audit({ ...record, action: "block" }, env);
    return { decision: "block", reason: text };
  }
  audit({ ...record, action: stopHookActive ? "advisory_stop_hook_active" : "advisory" }, env);
  return { systemMessage: text };
}

export function runHook(mode, payload = {}, env = process.env) {
  switch (mode) {
    case "pre-tool-use":
      return preToolUse(payload, env);
    case "post-tool-use":
      return postToolUse(payload, env);
    case "user-prompt-submit":
      return userPromptSubmit(payload, env);
    case "stop":
      return stopHook(payload, env);
    default:
      return null;
  }
}

async function readStdin(stream = process.stdin) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  const mode = String(process.argv[2] || "");
  const valid = new Set(["pre-tool-use", "post-tool-use", "user-prompt-submit", "stop"]);
  if (!valid.has(mode)) return;
  try {
    const raw = await readStdin();
    let payload = {};
    if (raw.trim() !== "") {
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("hook payload must be a JSON object");
        }
        payload = parsed;
      } catch (error) {
        audit({ type: "error", mode, message: "invalid hook payload" }, process.env);
        return;
      }
    }
    const output = runHook(mode, payload, process.env);
    if (output) process.stdout.write(JSON.stringify(output) + "\n");
  } catch (error) {
    audit({ type: "error", mode, message: error && error.message ? error.message : String(error) }, process.env);
  }
}

function isDirectRun() {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const a = path.resolve(entry);
    const b = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main()
    .catch(() => {})
    .finally(() => {
      process.exitCode = 0;
    });
}
