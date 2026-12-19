/**
 * Second Judge completion gate for OpenCode 2.x (with legacy 1.x server hooks).
 *
 * 1. tool.execute.before: blocks "backlog task edit <ID> -s Done" unless the task
 *    file contains an accepted gate note. Enhanced mode also verifies the signed receipt.
 * 2. tool.execute.after: after "backlog init", adds the default DoD gate item to
 *    the new project's backlog config; tracks edits vs secondjudge_* calls.
 * 3. experimental.chat.system.transform (and the V2 session "context" hook):
 *    gives one advisory secondjudge_decide reminder before the first tool call
 *    of each user turn, then reminds the model to gate/verify when changes
 *    happened since the last secondjudge_* call.
 * 4. event: resets the per-turn decision reminder on session.idle and writes
 *    session lifecycle records to secondjudge-audit.jsonl for measurement.
 *
 * OpenCode 2.x loads plugins through `setup(ctx)` and passes events such as
 * { tool, sessionID, input, status, result } to ctx.tool.hook("execute.before" /
 * "execute.after"). OpenCode 1.x called the legacy `server` function and the
 * hooks returned below. Both generations share the same core handlers here.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
function loadFreshHelper(modulePath) {
  try {
    const resolved = require.resolve(modulePath);
    if (require.cache) delete require.cache[resolved];
    return require(resolved);
  } catch {
    return null;
  }
}

// OpenCode can hot-reload this gate without restarting its CommonJS cache.
// Evict the helper entries so a reload never pairs new callers with stale APIs.
const TaskGuard = loadFreshHelper("./task-guard.js");
const TaskGuardDecision = loadFreshHelper("./task-guard-decision.js");

const DOD_ITEM = "secondjudge_gate returned auto accept on the final diff, test output, and claims; receipt recorded in notes.";
const RECEIPT_RE = /(?:\bSecond Judge:\s*✅\s*(?:Accepted|Checked and approved|Passed)\b[^\r\n]*\bsecondjudge_gate\b|\bSecondJudge:\s*secondjudge_gate\b[^\r\n]*\|\s*(?:✅\s*)?accepted\b)/i;
const AUDIT_FILE = path.join(os.homedir(), ".config", "opencode", "secondjudge-audit.jsonl");
const PRE_DECISION_REMINDER =
  "[Second Judge] Before committing to a consequential mid-task choice among 2-6 viable approaches, remedies, or next steps, call secondjudge_decide with observed evidence, candidates, priorities, and binding constraints. Routine or deterministic work that leaves one valid option needs no call. Once secondjudge_decide has been consulted, act without repeating this reminder. In OpenCode Code Mode call it as tools.secondjudge.secondjudge_decide via execute; where tools are exposed directly, use secondjudge_decide.";
const COMPLETION_REMINDER =
  "[Second Judge] Files or commands changed since the last secondjudge_* call. Before choosing a consequential next step among 2-6 evidence-backed options, run secondjudge_decide with observed evidence, known priorities, candidate actions, and binding constraints; a deterministic check that leaves one valid option needs no call. Before your final answer run secondjudge_gate (patch) or secondjudge_verify (claims), and end with a short plain-language receipt, e.g.: 🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed). In OpenCode Code Mode call tools.secondjudge.secondjudge_decide, tools.secondjudge.secondjudge_gate, and tools.secondjudge.secondjudge_verify via execute; where tools are exposed directly, use the bare names.";
const DECIDE_TOOL_RE = /secondjudge_decide$/i;
const GATE_TOOL_RE = /secondjudge_gate$/i;
const VERIFY_TOOL_RE = /secondjudge_verify$/i;
const CODE_MODE_JUDGE_RE = /tools\.secondjudge\.secondjudge_/;
const JUDGE_ANY_RE = /secondjudge_(?:decide|gate|verify|review|screen|audit|classify|compare|extract|find|rerank|trace|trajectory|probability|agree|disagree|synthesize)/i;

function envDisabled(name) {
  const raw = String(process.env[name] ?? "").trim().toLowerCase();
  return ["0", "false", "off", "no"].includes(raw);
}

// Task Guard is on by default for every OpenCode session. Set
// SECONDJUDGE_TASK_GUARD=0 to disable it. Model-backed drift checks are on by
// default and capped; set SECONDJUDGE_TASK_GUARD_DRIFT=0 to turn them off.
function taskGuardEnabled() {
  const raw = String(process.env.SECONDJUDGE_TASK_GUARD ?? "").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(raw);
}

function extractUserPrompt(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    let text = "";
    if (typeof m.content === "string") text = m.content;
    else if (Array.isArray(m.content)) {
      text = m.content
        .filter((part) => part && (part.type === "text" || part.type === undefined) && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");
    } else if (typeof m.text === "string") text = m.text;
    text = text.trim();
    if (!text) continue;
    return { id: String(m.id || ""), text };
  }
  return null;
}

// Short follow-ups ("continue", "go ahead") keep the current objective; a new
// substantive user prompt replaces it and starts a fresh progress epoch.
function isFollowUpPrompt(text) {
  const clean = String(text || "").trim().toLowerCase();
  if (!clean) return true;
  if (clean.length <= 24 && /^(continue|go ahead|go on|proceed|ok|okay|yes|yep|thanks|thank you|done|next|do it)[.!?\s]*$/.test(clean)) return true;
  return false;
}

const MAX_PAYLOAD_TEXT = 500000;
const PAYLOAD_SKIP_KEYS = /^(args|input|inputs|code|script|command|prompt|messages|system|source|toolcalls)$/i;

function isJudgePayload(value) {
  return !!value && typeof value === "object" && (value.tool === "secondjudge_gate" || value.tool === "secondjudge_verify");
}

function parseEmbeddedJson(text, scan) {
  if (!text || !text.includes("secondjudge_")) return null;
  let checked = 0;
  for (const open of ["{", "["]) {
    let pos = text.indexOf(open);
    while (pos !== -1 && checked < 64) {
      const stack = [open === "{" ? "}" : "]"];
      let inString = false, escaped = false, end = -1;
      for (let i = pos + 1; i < text.length; i += 1) {
        const ch = text[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') { inString = true; continue; }
        if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
        else if (ch === "}" || ch === "]") {
          if (stack.pop() !== ch) break;
          if (stack.length === 0) { end = i + 1; break; }
        }
      }
      if (end > pos) {
        const fragment = text.slice(pos, end);
        if (fragment.includes("secondjudge_")) {
          checked += 1;
          try {
            const found = parsePayloadCandidate(JSON.parse(fragment), scan, 0);
            if (found) return found;
          } catch { scan.malformed = true; }
        }
        pos = text.indexOf(open, end);
      } else {
        if (text.slice(pos).includes("secondjudge_")) scan.malformed = true;
        break;
      }
    }
  }
  return null;
}

/**
 * Bounded extraction from tool output only (never args/code). Handles direct
 * JSON, MCP content blocks, structuredContent, Code Mode "Logs:" wrappers and
 * JSON arrays that mix payloads with log text. Returns the first complete
 * gate/verify payload, or null without guessing.
 */
function parsePayloadCandidate(value, scan, depth = 0) {
  if (value == null || depth > 8) return null;
  scan.nodes += 1;
  if (scan.nodes > 2000) { scan.malformed = true; return null; }
  if (Array.isArray(value)) {
    for (const part of value.slice(0, 128)) {
      const found = parsePayloadCandidate(part && typeof part === "object" && typeof part.text === "string" && part.type === "text" ? part.text : part, scan, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === "object") {
    if (isJudgePayload(value)) return value;
    if (scan.seen.has(value)) return null;
    scan.seen.add(value);
    for (const key of Object.keys(value)) {
      if (PAYLOAD_SKIP_KEYS.test(key)) continue;
      const child = value[key];
      if (typeof child !== "string" && !Array.isArray(child) && (!child || typeof child !== "object")) continue;
      const found = parsePayloadCandidate(child, scan, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== "string") return null;
  scan.sawText = true;
  let text = value;
  if (text.length > MAX_PAYLOAD_TEXT) { text = text.slice(0, MAX_PAYLOAD_TEXT); scan.truncated = true; }
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!trimmed) return null;
  const jsonLike = /^[\[{"]/.test(trimmed);
  try {
    const parsed = JSON.parse(trimmed);
    const found = parsePayloadCandidate(parsed, scan, depth + 1);
    if (found) return found;
  } catch {
    if (jsonLike) scan.malformed = true;
  }
  if (trimmed.includes("\n") && trimmed.length < 200000) {
    for (const line of trimmed.split(/\r?\n/).slice(0, 400)) {
      const t = line.trim();
      if (!/^[\[{]/.test(t)) continue;
      try {
        const found = parsePayloadCandidate(JSON.parse(t), scan, depth + 1);
        if (found) return found;
      } catch { scan.malformed = true; }
    }
  }
  return parseEmbeddedJson(text, scan);
}

function inspectJudgeResult(output) {
  const scan = { nodes: 0, sawText: false, malformed: false, truncated: false, seen: new WeakSet() };
  let sawOutput = false;
  const roots = [];
  if (typeof output === "string") { sawOutput = !!output.trim(); roots.push(output); }
  else if (Array.isArray(output)) { sawOutput = output.length > 0; roots.push(output); }
  else if (output && typeof output === "object") {
    // The adapter wraps the OpenCode tool result as { args, output, result }.
    // Only result/output/content carry returned data; args is intentionally ignored.
    roots.push(output.result, output.output, output.structuredContent, output.text, output.content, output.value);
    sawOutput = roots.some((v) => v != null && v !== "");
  }
  let payload = null;
  for (const root of roots) {
    if (root == null) continue;
    payload = parsePayloadCandidate(root, scan, 0);
    if (payload) break;
  }
  let diagnostic = null;
  if (!payload) {
    if (!sawOutput) diagnostic = "missing_result_output";
    else if (scan.truncated) diagnostic = "truncated_result_output";
    else if (scan.malformed) diagnostic = "malformed_result_payload";
    else if (!scan.sawText) diagnostic = "unrecognized_result_shape";
    else diagnostic = "no_embedded_judge_payload";
  }
  return { payload, diagnostic, sawOutput, sawText: scan.sawText, truncated: scan.truncated };
}

function extractJudgePayload(output) {
  return inspectJudgeResult(output).payload;
}

/**
 * Only a completed auto-accepted gate, or a verify call whose every claim was
 * verified with auto action, clears the completion reminder. A decide call,
 * malformed/missing output, review/escalate, or unsupported claim never does.
 */
function judgeAcceptance(kind, output) {
  const inspected = inspectJudgeResult(output);
  const payload = inspected.payload;
  if (!payload) return { accepted: false, reason: "missing_or_malformed_result", diagnostic: inspected.diagnostic };
  if (kind === "gate") {
    if (payload.tool !== "secondjudge_gate") return { accepted: false, reason: "wrong_tool_result" };
    if (payload.error) return { accepted: false, reason: "error_result" };
    if (payload.action !== "auto") return { accepted: false, reason: "gate_" + String(payload.action || "incomplete") };
    if (payload.review && payload.review.status === "invalid_response") return { accepted: false, reason: "invalid_review" };
    if (payload.verification && payload.verification.summary && payload.verification.summary.invalid_response > 0) return { accepted: false, reason: "invalid_claim_result" };
    return { accepted: true, reason: "auto_accepted" };
  }
  if (kind === "verify") {
    if (payload.tool !== "secondjudge_verify") return { accepted: false, reason: "wrong_tool_result" };
    if (payload.error) return { accepted: false, reason: "error_result" };
    if (!Array.isArray(payload.results) || payload.results.length === 0) return { accepted: false, reason: "missing_claim_results" };
    const allAccepted = payload.results.every((r) => r && r.verdict === "verified" && r.action === "auto" && r.status !== "invalid_response");
    return allAccepted ? { accepted: true, reason: "all_claims_verified" } : { accepted: false, reason: "unresolved_claim_results" };
  }
  return { accepted: false, reason: "not_a_completion_check" };
}

function toolResultFailed(result) {
  if (!result || typeof result !== "object") return false;
  if (result.ok === false || result.isError === true || result.error) return true;
  if (result.status === "error" || result.status === "failed") return true;
  const meta = result.metadata;
  if (meta && typeof meta === "object") {
    if (meta.status === "error" || meta.status === "failed") return true;
    for (const key of ["exit", "exitCode"]) {
      if (typeof meta[key] === "number" && meta[key] !== 0) return true;
    }
  }
  const out = result.output;
  if (out && typeof out === "object") {
    if (out.ok === false || out.isError === true || out.error) return true;
    for (const key of ["exit", "exitCode"]) {
      if (typeof out[key] === "number" && out[key] !== 0) return true;
    }
  }
  return false;
}

function toolResultText(result) {
  if (!result || typeof result !== "object") return undefined;
  const out = result.output;
  if (typeof out === "string") return out;
  if (out && typeof out === "object" && typeof out.output === "string") return out.output;
  if (Array.isArray(result.content)) {
    const text = result.content.map((part) => (part && typeof part.text === "string" ? part.text : "")).filter(Boolean).join("\n");
    if (text) return text;
  }
  return undefined;
}

function detectJudgeKind(tool, args) {
  if (GATE_TOOL_RE.test(tool)) return "gate";
  if (VERIFY_TOOL_RE.test(tool)) return "verify";
  if (DECIDE_TOOL_RE.test(tool)) return "decide";
  const code = String((args && (args.code || args.script || args.command)) || "");
  if (CODE_MODE_JUDGE_RE.test(code) || JUDGE_ANY_RE.test(code)) {
    if (/tools\.secondjudge\.secondjudge_gate\b|\bsecondjudge_gate\b/.test(code)) return "gate";
    if (/tools\.secondjudge\.secondjudge_verify\b|\bsecondjudge_verify\b/.test(code)) return "verify";
    if (/tools\.secondjudge\.secondjudge_decide\b|\bsecondjudge_decide\b/.test(code)) return "decide";
    return "other";
  }
  if (JUDGE_ANY_RE.test(tool)) return /secondjudge/i.test(tool) ? "other" : null;
  return /secondjudge/i.test(tool) ? "other" : null;
}

function audit(record) {
  try {
    fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true });
    fs.appendFileSync(AUDIT_FILE, JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n");
  } catch {}
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readConfigDir(cwd) {
  const candidates = [
    path.join(cwd, "backlog.config.yml"),
    path.join(cwd, "backlog", "config.yml"),
    path.join(cwd, ".backlog", "config.yml"),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, "utf8");
      const m = text.match(/^backlog_directory:\s*["']?([^"'\r\n#]+)/m);
      if (m && m[1]) return m[1].trim();
    } catch {}
  }
  return null;
}

function findBacklogConfigFiles(cwd) {
  const dirs = new Set(["backlog", ".backlog"]);
  const configured = readConfigDir(cwd);
  if (configured) dirs.add(configured);
  const files = [path.join(cwd, "backlog.config.yml")];
  for (const d of dirs) {
    files.push(path.join(cwd, d, "config.yml"));
    files.push(path.join(cwd, d, "config.yaml"));
  }
  return files;
}

function findTaskFile(cwd, id) {
  const dirs = new Set(["backlog", ".backlog"]);
  const configured = readConfigDir(cwd);
  if (configured) dirs.add(configured);
  const re = new RegExp("^" + escapeRegExp(id) + "(?:\\s+-|\\s|\\.md)", "i");
  const stack = [];
  for (const d of dirs) stack.push(path.join(cwd, d, "tasks"));
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md") && re.test(ent.name)) {
        return { file: full, content: fs.readFileSync(full, "utf8") };
      }
    }
  }
  return null;
}

function parseStatusChange(command) {
  if (!/\bbacklog(?:\.ps1|\.cmd|\.exe)?\s+task\s+edit\b/i.test(command)) return null;
  const m = command.match(/(?:^|\s)(?:-s|--status)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i);
  if (!m) return null;
  const status = (m[1] || m[2] || m[3] || "").trim();
  if (status.toLowerCase() !== "done") return null;
  const ids = Array.from(new Set(command.match(/\b[A-Za-z][A-Za-z0-9]*-\d+\b/g) || []));
  return { status, ids };
}

// Enhanced mode accepts a single literal completion so the verified task and
// directory cannot differ from the ones used by a subsequent shell command.
function enhancedTask(command) {
  const flag = (process.env.SECONDJUDGE_ENHANCED_VERIFICATION || "").trim().toLowerCase();
  if (["", "false", "0"].includes(flag)) return null;
  if (!/(?:^|\s)(?:-s(?:=|\s*)|--status(?:=|\s+))["']?\s*done\b/i.test(command)) return null;
  if (!["true", "1"].includes(flag)) throw new Error("Invalid SECONDJUDGE_ENHANCED_VERIFICATION setting.");
  const match = command.trim().match(/^backlog(?:\.ps1|\.cmd|\.exe)?\s+task\s+edit\s+(["']?)([A-Z][A-Z0-9]*-\d+(?:\.\d+)*)\1\s+(?:-s|--status)(?:=|\s+)(["']?)done\3;?$/i);
  if (!match) throw new Error("Second Judge: run backlog task edit <ID> -s Done as a separate command from the board root.");
  return match[2].toUpperCase();
}

async function verifyApproval(cwd, id) {
  const env = process.env;
  const root = env.SECONDJUDGE_EVIDENCE_ROOT;
  const cli = env.SECONDJUDGE_EVIDENCE_CLI;
  const repo = env.SECONDJUDGE_EVIDENCE_REPO ?? cwd;
  const board = env.SECONDJUDGE_BACKLOG_ROOT ?? repo;
  if (![root, cli, repo, board].every(p => p && path.isAbsolute(p)) ||
      fs.realpathSync(board) !== fs.realpathSync(cwd) || !fs.lstatSync(root).isDirectory()) {
    throw new Error("Check absolute evidence paths and the Backlog working directory.");
  }
  const args = [cli, "evidence", "verify", path.join(root, id), id, "--completion"];
  const result = await require("node:util").promisify(require("node:child_process").execFile)(
    "node", args, { cwd: repo, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 16384 });
  // A successful unrelated CLI invocation must not count as an approval.
  const approval = JSON.parse(result.stdout.trim().split("\n").at(-1));
  if (approval.approved !== true || approval.task !== id) {
    throw new Error("Expected an approved receipt.");
  }
}

function injectDod(cwd) {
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

const MUTATING_TOOL_RE = /^(edit|write|patch|multiedit|apply_patch|notebookedit)/i;
const MUTATING_BASH_RE = /(Set-Content|Add-Content|Out-File|New-Item\s+-ItemType\s+File|Remove-Item|Move-Item|Copy-Item|(^|[^0-9])>{1,2}\s*[^&]|sed\s+-i|git\s+(commit|merge|rebase|reset|checkout|switch|cherry-pick)|npm\s+(install|i|run\s+build)|pnpm\s+(install|add|run\s+build)|yarn\s+(install|add)|apply_patch|backlog\s+task\s+(create|edit))/i;

function commandFromArgs(args) {
  return String((args && (args.command || args.cmd || args.script)) || "");
}

async function SecondJudgeGatePlugin(ctx) {
  const defaultCwd = (ctx && ctx.directory) || process.cwd();
  const sessions = new Map();
  const sessionDirs = new Map();
  let lastActiveSessionId = null;
  let guardWarned = false;

  const getState = (id) => {
    const key = id || "default";
    if (!sessions.has(key)) {
      sessions.set(key, {
        dirty: false,
        judgedSinceDirty: false,
        judgeCalls: 0,
        dirtyEvents: 0,
        decisionCalls: 0,
        decisionConsulted: false,
        decisionReminded: false,
        guard: null,
        guardAdvisories: [],
        guardBudget: null,
        guardDecisionInFlight: false,
      });
    }
    return sessions.get(key);
  };

  const guardActive = () => taskGuardEnabled() && !!TaskGuard;
  const driftActive = () => guardActive() && !envDisabled("SECONDJUDGE_TASK_GUARD_DRIFT") && !!TaskGuardDecision;

  const ensureGuard = (st, sid) => {
    if (!taskGuardEnabled()) return null;
    if (!TaskGuard) {
      if (!guardWarned) { guardWarned = true; audit({ type: "task_guard_unavailable", sessionID: sid, reason: "task-guard.js missing" }); }
      return null;
    }
    if (!st.guard) {
      st.guard = TaskGuard.createTaskGuard({ objective: "", constraints: [], criteria: [] });
    }
    if (driftActive() && !st.guardBudget) {
      const pool = ctx && ctx.taskGuardTransport;
      const liveTransport = (!pool && process.env.OPENROUTER_API_KEY)
        ? TaskGuardDecision.defaultFetchTransport({
            apiKey: process.env.OPENROUTER_API_KEY,
            baseUrl: process.env.SECONDJUDGE_OPENROUTER_BASE_URL || "https://openrouter.ai/api",
            model: process.env.SECONDJUDGE_TASK_GUARD_MODEL || TaskGuardDecision.PINNED_MODEL,
            timeoutMs: Number(process.env.SECONDJUDGE_TASK_GUARD_REQUEST_TIMEOUT_MS) || TaskGuardDecision.DEFAULTS.perRequestTimeoutMs,
          })
        : null;
      if (!st.guardTransport) st.guardTransport = pool || liveTransport;
      st.guardBudget = TaskGuardDecision.createBudget({
        maxRequests: process.env.SECONDJUDGE_TASK_GUARD_MAX_REQUESTS,
        maxTokens: process.env.SECONDJUDGE_TASK_GUARD_MAX_TOKENS,
        maxLatencyMs: process.env.SECONDJUDGE_TASK_GUARD_MAX_LATENCY_MS,
        maxAttempts: process.env.SECONDJUDGE_TASK_GUARD_MAX_ATTEMPTS,
      });
    }
    return st.guard;
  };

  const warningIdFor = (sid, id) => `${sid || "default"}:${id}`;
  const guardHas = (name) => !!(TaskGuard && typeof TaskGuard[name] === "function");

  const flushGuardWarningEvents = (st, sid) => {
    if (!st || !st.guard || !guardHas("drainWarningEvents")) return;
    for (const ev of TaskGuard.drainWarningEvents(st.guard)) {
      const warningId = warningIdFor(sid, ev.id);
      if (ev.kind === "delivered") {
        audit({ type: "task_guard_warning_delivered", sessionID: sid, warningId, warningType: ev.warningType, source: ev.source });
      } else if (ev.kind === "outcome") {
        audit({
          type: "task_guard_warning_outcome",
          sessionID: sid,
          warningId,
          warningType: ev.warningType,
          source: ev.source,
          status: ev.status,
          reason: ev.reason || null,
          windowSteps: ev.windowSteps,
          changedApproach: !!ev.changedApproach,
        });
      }
    }
  };

  const applyPrompt = (st, sid, messages) => {
    if (!st) return;
    const prompt = extractUserPrompt(messages);
    if (!prompt) return;
    const guard = ensureGuard(st, sid);
    if (!guard) return;
    const first = !st.lastPromptId;
    if (st.lastPromptId === prompt.id && st.lastPromptText === prompt.text) return;
    const previousId = st.lastPromptId;
    const previousText = st.lastPromptText;
    st.lastPromptId = prompt.id;
    st.lastPromptText = prompt.text;
    if (!first && isFollowUpPrompt(prompt.text) && !isFollowUpPrompt(previousText || "")) return;
    const change = TaskGuard.setObjective(guard, prompt.text);
    flushGuardWarningEvents(st, sid);
    if (first || change.changed) {
      st.guardAdvisories = [];
      audit({
        type: first ? "task_guard_started" : "task_guard_redirect",
        sessionID: sid,
        objective: guard.objective.slice(0, 120),
      });
    }
  };

  const pushGuardAdvisory = (st, sid, advisory, source, eventId, warningType, recurrentOf) => {
    if (!advisory) return;
    st.guardAdvisories.push({ text: advisory, eventId: eventId || null });
    if (st.guardAdvisories.length > 4) st.guardAdvisories.splice(0, st.guardAdvisories.length - 4);
    audit({
      type: "task_guard_advisory",
      sessionID: sid,
      source,
      text: advisory.slice(0, 240),
      ...(eventId ? { warningId: warningIdFor(sid, eventId), warningType } : {}),
      ...(recurrentOf ? { recurrentOf: warningIdFor(sid, recurrentOf) } : {}),
    });
  };

  const workedCwd = (args, sid) =>
    args.workdir || args.cwd || args.directory || sessionDirs.get(sid) || defaultCwd;

  return {
    "tool.execute.before": async (input, output) => {
      const tool = String((input && input.tool) || "");
      if (!/bash|shell/i.test(tool)) return;
      const args = (output && output.args) || {};
      const command = commandFromArgs(args);
      if (!command) return;
      const cwd = workedCwd(args, input && input.sessionID);
      if (!/\bbacklog(?:\.ps1|\.cmd|\.exe)?\s+task\s+edit\b/i.test(command)) return;
      const signedId = enhancedTask(command);
      const change = signedId ? { ids: [signedId] } : parseStatusChange(command);
      if (!change || !change.ids.length) return;
      for (const id of change.ids) {
        const task = findTaskFile(cwd, id);
        if (!task && !signedId) continue;
        if (!task || !RECEIPT_RE.test(task.content)) {
          audit({ type: "blocked", sessionID: input && input.sessionID, task: id, cwd });
          throw new Error(
            "Second Judge gate blocked marking " + id + " Done. The task has no accepted secondjudge_gate receipt. " +
            "Run secondjudge_gate on the final diff, test output, and claims first (in OpenCode Code Mode, tools.secondjudge.secondjudge_gate via execute). " +
            "Only if it auto-accepts, run: backlog task edit " + id + " --append-notes \"🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; <x/y> statements confirmed)\" and then mark Done. " +
            "If it does not auto-accept, leave the task In Progress and report the unresolved items."
          );
        }
        if (signedId) {
          try {
            await verifyApproval(cwd, id);
          } catch {
            audit({ type: "blocked", reason: "signed_receipt", sessionID: input && input.sessionID, task: id, cwd });
            throw new Error("Second Judge gate blocked marking " + id + " Done. A current signed approval is required. " +
              "Check SECONDJUDGE_EVIDENCE_ROOT and SECONDJUDGE_EVIDENCE_CLI, then run evidence verify for this task. " +
              "If evidence changed or expired, run evidence run again. Checks alone cannot approve claims.");
          }
        }
      }
    },

    "tool.execute.after": async (input, output) => {
      const tool = String((input && input.tool) || "");
      const sid = input && input.sessionID;
      if (sid) lastActiveSessionId = sid;
      const st = getState(sid);
      const args = (output && output.args) || {};
      const command = commandFromArgs(args);
      const judgeKind = detectJudgeKind(tool, args);

      if (judgeKind) {
        st.judgeCalls += 1;
        audit({ type: "judge_call", sessionID: sid, tool, kind: judgeKind });
        if (judgeKind === "decide") {
          st.decisionCalls += 1;
          st.decisionConsulted = true;
          audit({ type: "decision_call", sessionID: sid, tool });
        } else if (judgeKind === "gate" || judgeKind === "verify") {
          const acceptance = judgeAcceptance(judgeKind, output);
          audit({ type: "judge_result", sessionID: sid, tool, kind: judgeKind, accepted: acceptance.accepted, reason: acceptance.reason, ...(acceptance.diagnostic ? { diagnostic: acceptance.diagnostic } : {}) });
          // Later verification is correlated separately and never counts as recovery by itself.
          const delivered = st.guard && guardHas("lastDeliveredWarning") ? TaskGuard.lastDeliveredWarning(st.guard) : null;
          if (delivered) {
            audit({
              type: "task_guard_verification",
              sessionID: sid,
              warningId: warningIdFor(sid, delivered.id),
              kind: judgeKind,
              accepted: acceptance.accepted,
              stepsSinceWarning: Math.max(0, st.guard.totalSteps - delivered.step),
            });
          }
          // Only an applicable accepted completion check clears the reminder.
          if (acceptance.accepted) st.judgedSinceDirty = true;
        }
        return;
      }

      if (/\bbacklog(?:\.ps1|\.cmd|\.exe)?\s+init\b/i.test(command)) {
        const cwd = workedCwd(args, sid);
        const file = injectDod(cwd);
        audit({ type: "dod_injected", sessionID: sid, file });
      }

      let dirty = MUTATING_TOOL_RE.test(tool);
      if (!dirty && /bash|shell/i.test(tool) && command && MUTATING_BASH_RE.test(command)) dirty = true;
      if (dirty) {
        st.dirty = true;
        st.dirtyEvents += 1;
        st.judgedSinceDirty = false;
      }

      const guard = ensureGuard(st, sid);
      if (guard) {
        const result = (output && output.result && typeof output.result === "object") ? output.result : output;
        const ok = !(output && (output.ok === false || output.status === "error" || output.error)) && !toolResultFailed(result);
        const text = toolResultText(result);
        const observed = {
          tool,
          args,
          ok,
          output: text !== undefined ? text : (output && (output.output !== undefined ? output.output : output.error)),
        };
        const advisory = TaskGuard.observeToolResult(guard, observed);
        flushGuardWarningEvents(st, sid);
        if (advisory) {
          const detected = guardHas("lastDetection") ? TaskGuard.lastDetection(guard) : null;
          pushGuardAdvisory(st, sid, advisory, "local", detected && detected.id, detected && detected.type, detected && detected.recurrentOf);
        }
        // Milestones and local anomalies request a model check; the shared
        // per-session budget caps total calls regardless of trigger count.
        const after = TaskGuard.shouldRequestDriftCheck(guard) || !!advisory;
        if (after && driftActive() && !st.guardDecisionInFlight && st.guardTransport && st.guardBudget) {
          st.guardDecisionInFlight = true;
          try {
            const result = await TaskGuardDecision.runDriftCheck({
              snapshot: guard,
              budget: st.guardBudget,
              transport: st.guardTransport,
              model: process.env.SECONDJUDGE_TASK_GUARD_MODEL || TaskGuardDecision.PINNED_MODEL,
            });
            TaskGuard.noteDecisionCheck(guard);
            if (result.advisory) {
              const detected = guardHas("recordDetection")
                ? TaskGuard.recordDetection(guard, { type: "drift_" + String(result.choice || "warning"), source: "drift", baseKeys: [] })
                : null;
              flushGuardWarningEvents(st, sid);
              pushGuardAdvisory(st, sid, result.advisory, "drift", detected && detected.id, detected && detected.type, detected && detected.recurrentOf);
            }
            audit({ type: "task_guard_drift", sessionID: sid, action: result.action, choice: result.choice, confidence: result.confidence, error: result.error, budget: TaskGuardDecision.budgetSnapshot(st.guardBudget) });
          } catch (error) {
            audit({ type: "task_guard_drift", sessionID: sid, action: "error", error: String(error && error.message || error).slice(0, 160) });
          } finally {
            st.guardDecisionInFlight = false;
          }
        }
      }
    },

    "experimental.chat.system.transform": async (input, output) => {
      const sid = input && (input.sessionID || input.sessionId);
      const active = sid ? getState(sid) : (lastActiveSessionId ? getState(lastActiveSessionId) : null);
      if (active && input && Array.isArray(input.messages)) applyPrompt(active, sid, input.messages);
      let pendingCompletion = false;
      if (active) {
        pendingCompletion = active.dirty && !active.judgedSinceDirty;
      } else {
        for (const st of sessions.values()) {
          if (st.dirty && !st.judgedSinceDirty) { pendingCompletion = true; break; }
        }
      }
      const pendingDecision = !!active && !active.decisionConsulted && !active.decisionReminded;
      const advisories = active && active.guardAdvisories.length ? active.guardAdvisories.splice(0) : [];
      if (!pendingDecision && !pendingCompletion && advisories.length === 0) return;
      output.system = output.system || [];
      if (pendingDecision) {
        active.decisionReminded = true;
        output.system.push(PRE_DECISION_REMINDER);
        audit({ type: "pre_decision_reminder", sessionID: sid || lastActiveSessionId || null });
      }
      if (pendingCompletion) output.system.push(COMPLETION_REMINDER);
      for (const advisory of advisories) {
        const text = typeof advisory === "string" ? advisory : advisory && advisory.text;
        if (text) output.system.push(text);
        if (active && active.guard && guardHas("markWarningDelivered") && advisory && advisory.eventId) {
          TaskGuard.markWarningDelivered(active.guard, advisory.eventId);
        }
      }
      if (active && active.guard) flushGuardWarningEvents(active, sid);
    },

    event: async ({ event } = {}) => {
      if (!event) return;
      const props = event.properties || {};
      const info = props.info || {};
      const sid = props.sessionID || info.id;
      if (sid && info.directory) sessionDirs.set(sid, info.directory);
      if (event.type === "session.idle") {
        const st = sid ? sessions.get(sid) : null;
        if (st) {
          if (st.guard && guardHas("closeOpenWarnings")) {
            TaskGuard.closeOpenWarnings(st.guard, "session_idle");
            flushGuardWarningEvents(st, sid);
          }
          audit({
            type: "session_idle",
            sessionID: sid,
            dirty: st.dirty,
            judgedSinceDirty: st.judgedSinceDirty,
            judgeCalls: st.judgeCalls,
            dirtyEvents: st.dirtyEvents,
            unjudged: st.dirty && !st.judgedSinceDirty,
            decisionCalls: st.decisionCalls,
            decisionConsulted: st.decisionConsulted,
            decisionReminded: st.decisionReminded,
            ...(st.guard ? {
              guardSteps: st.guard.totalSteps,
              guardAdviceEpoch: st.guard.epoch,
              ...(guardHas("warningSummary") ? { guardWarnings: TaskGuard.warningSummary(st.guard) } : {}),
            } : {}),
            ...(st.guardBudget && TaskGuardDecision ? { guardBudget: TaskGuardDecision.budgetSnapshot(st.guardBudget) } : {}),
          });
          st.decisionConsulted = false;
          st.decisionReminded = false;
        }
      }
      if (event.type === "session.deleted" && sid) {
        sessions.delete(sid);
        sessionDirs.delete(sid);
      }
    },
  };
}

SecondJudgeGatePlugin._internals = {
  parseStatusChange,
  findTaskFile,
  RECEIPT_RE,
  DOD_ITEM,
  PRE_DECISION_REMINDER,
  COMPLETION_REMINDER,
  injectDod,
  commandFromArgs,
  DECIDE_TOOL_RE,
  GATE_TOOL_RE,
  VERIFY_TOOL_RE,
  detectJudgeKind,
  extractJudgePayload,
  inspectJudgeResult,
  judgeAcceptance,
  extractUserPrompt,
  taskGuardEnabled,
};

// OpenCode 2.x entrypoint. The 2.x loader validates a default plugin definition
// with an id and an effect or setup function, then calls setup(ctx). The 1.x
// loader instead iterates Object.values(module.exports) and accepts a function
// or { server: fn }. Keeping server enumerable and id/setup non-enumerable, and
// assigning module.exports from a variable (not an object literal), keeps both
// loaders happy under raw CJS and ESM/Bun interop.
async function setupV2(ctx) {
  if (!(ctx && ctx.tool && typeof ctx.tool.hook === "function")) return undefined;
  const directory =
    (ctx && ctx.directory) ||
    (ctx.location && typeof ctx.location.directory === "string" && ctx.location.directory) ||
    process.cwd();
  const hooks = await SecondJudgeGatePlugin({ directory, taskGuardTransport: ctx.taskGuardTransport });

  await ctx.tool.hook("execute.before", async (e) => {
    if (!e) return;
    await hooks["tool.execute.before"](
      { tool: e.tool, sessionID: e.sessionID },
      { args: e.input || {} }
    );
  });

  await ctx.tool.hook("execute.after", async (e) => {
    if (!e || e.status !== "completed") return;
    await hooks["tool.execute.after"](
      { tool: e.tool, sessionID: e.sessionID },
      { args: e.input || {}, output: e.result && e.result.output, result: e.result }
    );
  });

  if (ctx.session && typeof ctx.session.hook === "function") {
    await ctx.session.hook("context", async (e) => {
      if (!e || !Array.isArray(e.system)) return;
      const sid = e.sessionID || e.sessionId || (e.session && e.session.id);
      const out = { system: [] };
      await hooks["experimental.chat.system.transform"]({ sessionID: sid, messages: e.messages }, out);
      for (const line of out.system) e.system.push({ type: "text", text: String(line) });
    });
  }

  let stop = null;
  if (ctx.event && typeof ctx.event.subscribe === "function") {
    const ac = new AbortController();
    stop = () => ac.abort();
    (async () => {
      for await (const ev of ctx.event.subscribe({ signal: ac.signal })) {
        if (!ev || typeof ev.type !== "string") continue;
        const data = (ev.data || ev.properties || {});
        const info = (data.info && typeof data.info === "object") ? data.info : {};
        const location = (ev.location && typeof ev.location === "object" && ev.location.directory) ||
          (data.location && typeof data.location === "object" && data.location.directory) ||
          (typeof ev.directory === "string" && ev.directory) ||
          undefined;
        const sid = data.sessionID || info.id || data.id;
        const dir = info.directory || location;
        if (!sid && !dir) continue;
        try {
          await hooks.event({
            event: {
              type: ev.type,
              properties: {
                ...data,
                ...(sid ? { sessionID: sid } : {}),
                ...((sid || dir) ? { info: { ...info, ...(sid ? { id: sid } : {}), ...(dir ? { directory: dir } : {}) } } : {}),
              },
              ...(sid ? { sessionID: sid } : {}),
            },
          });
        } catch {
          // one bad event must not end the subscription
        }
      }
    })().catch(() => {});
  }
  return stop || undefined;
}

const secondJudgeGateExport = { server: SecondJudgeGatePlugin };
Object.defineProperty(secondJudgeGateExport, "setup", {
  value: setupV2,
  enumerable: false,
  writable: false,
  configurable: false,
});
Object.defineProperty(secondJudgeGateExport, "id", {
  value: "secondjudge-gate",
  enumerable: false,
  writable: false,
  configurable: false,
});
module.exports = secondJudgeGateExport;
