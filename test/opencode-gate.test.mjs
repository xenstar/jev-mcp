// Offline checks for the OpenCode completion-gate plugin: legacy 1.x server
// hooks and the OpenCode 2.x setup(ctx) adapter (tool/session/event hooks).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "sj-opencode-gate-"));
process.env.USERPROFILE = tmpHome;
process.env.HOME = tmpHome;
delete process.env.SECONDJUDGE_ENHANCED_VERIFICATION; // default-mode fixtures
delete process.env.OPENROUTER_API_KEY; // keep Task Guard drift offline in tests

const require = createRequire(import.meta.url);
const plugin = require("../examples/opencode-gate/secondjudge-gate.js");
const {
  parseStatusChange,
  findTaskFile,
  RECEIPT_RE,
  injectDod,
  PRE_DECISION_REMINDER,
  COMPLETION_REMINDER,
} = plugin.server._internals;
const AUDIT_FILE = path.join(tmpHome, ".config", "opencode", "secondjudge-audit.jsonl");
const ACCEPTED_GATE = JSON.stringify({ tool: "secondjudge_gate", action: "auto", review: { status: "ok" }, verification: { summary: { invalid_response: 0 } } });
const ACCEPTED_VERIFY = JSON.stringify({ tool: "secondjudge_verify", results: [{ claim: "x", verdict: "verified", action: "auto" }] });
const REVIEW_GATE = JSON.stringify({ tool: "secondjudge_gate", action: "review", review: { status: "ok" }, verification: { summary: { invalid_response: 0 } } });

function readAudit() {
  if (!fs.existsSync(AUDIT_FILE)) return [];
  return fs.readFileSync(AUDIT_FILE, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function makeProject(name) {
  const root = path.join(tmpHome, "projects", name);
  fs.mkdirSync(path.join(root, "backlog", "tasks"), { recursive: true });
  fs.writeFileSync(path.join(root, "backlog", "config.yml"), "project_name: demo\nstatuses: [To Do, Done]\n", "utf8");
  return root;
}

function writeTask(root, id, extra = "") {
  const file = path.join(root, "backlog", "tasks", id.toLowerCase() + " - demo-task.md");
  fs.writeFileSync(file, "---\nid: " + id + "\ntitle: demo\nstatus: In Progress\n---\n\nWork.\n" + extra, "utf8");
  return file;
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("timed out waiting for " + label);
}

after(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("export shape satisfies both OpenCode 1.x and 2.x loaders", () => {
  assert.equal(typeof plugin.server, "function");
  assert.equal(typeof plugin.setup, "function");
  assert.equal(plugin.id, "secondjudge-gate");
  assert.deepEqual(Object.keys(plugin), ["server"]);
  assert.deepEqual(Object.keys(plugin).map((k) => plugin[k]).filter((v) => typeof v === "function"), [plugin.server]);
});

test("helpers: status parsing, task lookup, receipt regex, DoD injection", () => {
  assert.deepEqual(parseStatusChange("backlog task edit JM-1 -s Done"), { status: "Done", ids: ["JM-1"] });
  assert.deepEqual(parseStatusChange('backlog task edit JM-1 --status="Done" JM-2 -s Done'), { status: "Done", ids: ["JM-1", "JM-2"] });
  assert.equal(parseStatusChange("backlog task edit JM-1 -s 'In Progress'"), null);
  assert.equal(parseStatusChange("backlog task view JM-1"), null);
  assert.equal(RECEIPT_RE.test("🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — all claims verified."), true);
  assert.equal(RECEIPT_RE.test("🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)"), true);
  assert.equal(RECEIPT_RE.test("🧑‍⚖️ Second Judge: ✅ Passed — secondjudge_gate — verified."), true);
  assert.equal(RECEIPT_RE.test("SecondJudge: secondjudge_gate | accepted | ok"), true);
  assert.equal(RECEIPT_RE.test("Second Judge: checked"), false);

  const root = makeProject("helpers");
  const task = writeTask(root, "JM-9");
  assert.equal(findTaskFile(root, "JM-9").file, task);
  assert.equal(findTaskFile(root, "jm-9").content.includes("Work."), true);
  assert.equal(findTaskFile(root, "JM-99"), null);
  const cfg = injectDod(root);
  assert.equal(cfg, path.join(root, "backlog", "config.yml"));
  assert.match(fs.readFileSync(cfg, "utf8"), /definition_of_done:/);
  assert.equal(injectDod(root), cfg);
  assert.equal((fs.readFileSync(cfg, "utf8").match(/definition_of_done:/g) || []).length, 1);
});

test("1.x hooks remind before edits, suppress after decide, reset on new turns, and keep completion gating", async () => {
  const root = makeProject("legacy");
  writeTask(root, "JM-1");
  const hooks = await plugin.server({ directory: root });

  // The first model call gets the decision checkpoint before any tool edits anything.
  let out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.deepEqual(out.system, [PRE_DECISION_REMINDER]);
  assert.match(PRE_DECISION_REMINDER, /secondjudge_decide/);
  assert.match(PRE_DECISION_REMINDER, /Routine or deterministic work/);
  assert.match(PRE_DECISION_REMINDER, /OpenCode Code Mode.*tools\.secondjudge\.secondjudge_decide/);
  assert.equal(readAudit().at(-1).type, "pre_decision_reminder");
  assert.equal(readAudit().at(-1).sessionID, "s-legacy");
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.equal(out.system.length, 0);

  await assert.rejects(
    () => hooks["tool.execute.before"]({ tool: "bash", sessionID: "s-legacy" }, { args: { command: "backlog task edit JM-1 -s Done", workdir: root } }),
    (err) => /Second Judge gate blocked marking JM-1 Done/.test(err.message) && /tools\.secondjudge\.secondjudge_gate/.test(err.message)
  );
  assert.equal(readAudit().at(-1).type, "blocked");
  assert.equal(readAudit().at(-1).sessionID, "s-legacy");

  writeTask(root, "JM-2", "\n🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — verified.\n");
  await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s-legacy" }, { args: { command: "backlog task edit JM-2 -s Done", workdir: root } });

  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "s-legacy" }, { args: { filePath: "x" } });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.deepEqual(out.system, [COMPLETION_REMINDER]);
  assert.match(out.system.join("\n"), /Before choosing a consequential next step among 2-6 evidence-backed options/);
  assert.match(out.system.join("\n"), /a deterministic check that leaves one valid option needs no call/i);
  assert.match(COMPLETION_REMINDER, /OpenCode Code Mode.*tools\.secondjudge\.secondjudge_gate/);
  assert.match(COMPLETION_REMINDER, /tools\.secondjudge\.secondjudge_verify/);

  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "s-legacy" }, { args: {}, output: ACCEPTED_GATE });
  assert.equal(readAudit().at(-2).type, "judge_call");
  assert.equal(readAudit().at(-1).type, "judge_result");
  assert.equal(readAudit().at(-1).accepted, true);
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.equal(out.system.length, 0);

  await hooks.event({ event: { type: "session.idle", properties: { sessionID: "s-legacy" } } });
  const idle = readAudit().at(-1);
  assert.equal(idle.type, "session_idle");
  assert.equal(idle.dirty, true);
  assert.equal(idle.dirtyEvents, 1);
  assert.equal(idle.unjudged, false);
  assert.equal(idle.judgeCalls, 1);
  assert.equal(idle.decisionCalls, 0);
  assert.equal(idle.decisionConsulted, false);
  assert.equal(idle.decisionReminded, true);

  // A new turn starts undecided. Verify is not Decide, so it cannot suppress the checkpoint.
  await hooks["tool.execute.after"]({ tool: "secondjudge_verify", sessionID: "s-legacy" }, { args: {}, output: ACCEPTED_VERIFY });
  assert.equal(readAudit().at(-1).type, "judge_result");
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.deepEqual(out.system, [PRE_DECISION_REMINDER]);
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.equal(out.system.length, 0);

  await hooks["tool.execute.after"]({ tool: "secondjudge_secondjudge_decide", sessionID: "s-legacy" }, { args: {} });
  assert.equal(readAudit().at(-2).type, "judge_call");
  assert.equal(readAudit().at(-1).type, "decision_call");
  assert.equal(readAudit().at(-1).sessionID, "s-legacy");
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.equal(out.system.length, 0);

  await hooks.event({ event: { type: "session.idle", properties: { sessionID: "s-legacy" } } });
  const secondIdle = readAudit().at(-1);
  assert.equal(secondIdle.type, "session_idle");
  assert.equal(secondIdle.dirty, true);
  assert.equal(secondIdle.decisionCalls, 1);
  assert.equal(secondIdle.decisionConsulted, true);
  assert.equal(secondIdle.decisionReminded, true);
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-legacy" }, out);
  assert.deepEqual(out.system, [PRE_DECISION_REMINDER]);

  // A new turn with unjudged edits gets both independent reminders.
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "s-both" }, { args: { filePath: "y" } });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-both" }, out);
  assert.deepEqual(out.system, [PRE_DECISION_REMINDER, COMPLETION_REMINDER]);

  // Deleting a session also discards both decision fields.
  await hooks["tool.execute.after"]({ tool: "secondjudge_decide", sessionID: "s-delete" }, { args: {} });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-delete" }, out);
  assert.equal(out.system.length, 0);
  await hooks.event({ event: { type: "session.deleted", properties: { sessionID: "s-delete" } } });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s-delete" }, out);
  assert.deepEqual(out.system, [PRE_DECISION_REMINDER]);
});

test("2.x setup(ctx) registers tool, session, and event hooks and blocks/allows Done", async () => {
  const root = makeProject("v2");
  writeTask(root, "JM-3");
  const toolHooks = new Map();
  const sessionHooks = new Map();
  const queued = [];
  let wake = null;
  let aborted = false;
  const ctx = {
    directory: root,
    tool: { hook: async (name, cb) => { toolHooks.set(name, cb); } },
    session: { hook: async (name, cb) => { sessionHooks.set(name, cb); } },
    event: {
      subscribe: (opts) => {
        const signal = opts && opts.signal;
        if (signal) signal.addEventListener("abort", () => { aborted = true; if (wake) wake(); });
        return {
          async *[Symbol.asyncIterator]() {
            while (!aborted) {
              if (queued.length === 0) await new Promise((resolve) => { wake = resolve; });
              while (queued.length) yield queued.shift();
            }
          },
        };
      },
    },
  };

  const cleanup = await plugin.setup(ctx);
  assert.equal(typeof cleanup, "function");
  assert.equal(toolHooks.has("execute.before"), true);
  assert.equal(toolHooks.has("execute.after"), true);
  assert.equal(sessionHooks.has("context"), true);

  const before = toolHooks.get("execute.before");
  const afterHook = toolHooks.get("execute.after");
  const context = sessionHooks.get("context");

  // V2 receives the checkpoint through its context hook before any tool or dirty edit.
  let ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.deepEqual(ev.system.map((p) => p.text), [PRE_DECISION_REMINDER]);
  assert.equal(readAudit().at(-1).type, "pre_decision_reminder");
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.equal(ev.system.length, 0);

  await assert.rejects(
    () => before({ tool: "bash", sessionID: "s-v2", input: { command: "backlog task edit JM-3 -s Done" } }),
    (err) => /Second Judge gate blocked marking JM-3 Done/.test(err.message) && /tools\.secondjudge\.secondjudge_gate/.test(err.message)
  );
  assert.equal(readAudit().at(-1).type, "blocked");
  assert.equal(readAudit().at(-1).sessionID, "s-v2");

  writeTask(root, "JM-4", "\n🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — verified.\n");
  await before({ tool: "bash", sessionID: "s-v2", input: { command: "backlog task edit JM-4 -s Done" } });

  // A failed edit must not count as dirty; a completed edit must.
  await afterHook({ tool: "edit", sessionID: "s-v2", status: "error", input: { filePath: "x" }, error: "nope" });
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.equal(ev.system.length, 0);

  await afterHook({ tool: "edit", sessionID: "s-v2", status: "completed", input: { filePath: "x" }, result: { content: [{ type: "text", text: "ok" }] } });
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.deepEqual(ev.system.map((p) => p.text), [COMPLETION_REMINDER]);

  await afterHook({ tool: "secondjudge_gate", sessionID: "s-v2", status: "completed", input: {}, result: { content: [{ type: "text", text: ACCEPTED_GATE }] } });
  assert.equal(readAudit().at(-2).type, "judge_call");
  assert.equal(readAudit().at(-1).type, "judge_result");
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.equal(ev.system.length, 0);

  queued.push({ type: "session.created", data: { sessionID: "s-v2", info: { id: "s-v2", directory: root } }, location: { directory: root } });
  queued.push({ type: "session.idle", data: { sessionID: "s-v2" }, location: { directory: root } });
  if (wake) wake();
  await waitFor(() => readAudit().some((r) => r.type === "session_idle" && r.sessionID === "s-v2"), "session_idle audit");
  const idle = readAudit().filter((r) => r.type === "session_idle").at(-1);
  assert.equal(idle.dirty, true);
  assert.equal(idle.unjudged, false);
  assert.equal(idle.judgeCalls, 1);
  assert.equal(idle.decisionCalls, 0);
  assert.equal(idle.decisionConsulted, false);
  assert.equal(idle.decisionReminded, true);

  // session.idle resets the decision checkpoint for the next turn.
  await afterHook({ tool: "edit", sessionID: "s-v2", status: "completed", input: { filePath: "y" }, result: { content: [] } });
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.deepEqual(ev.system.map((p) => p.text), [PRE_DECISION_REMINDER, COMPLETION_REMINDER]);
  await afterHook({ tool: "secondjudge_secondjudge_decide", sessionID: "s-v2", status: "completed", input: {}, result: { content: [] } });
  assert.equal(readAudit().at(-1).type, "decision_call");
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  // A decision call does not satisfy the separate completion-verification reminder.
  assert.deepEqual(ev.system.map((p) => p.text), [COMPLETION_REMINDER]);

  queued.push({ type: "session.idle", data: { sessionID: "s-v2" }, location: { directory: root } });
  if (wake) wake();
  await waitFor(
    () => readAudit().filter((r) => r.type === "session_idle" && r.sessionID === "s-v2").length >= 2,
    "second session_idle audit"
  );
  const secondIdle = readAudit().filter((r) => r.type === "session_idle").at(-1);
  assert.equal(secondIdle.dirty, true);
  assert.equal(secondIdle.dirtyEvents, 2);
  assert.equal(secondIdle.judgeCalls, 2);
  assert.equal(secondIdle.decisionCalls, 1);
  assert.equal(secondIdle.decisionConsulted, true);
  assert.equal(secondIdle.decisionReminded, true);
  ev = { sessionID: "s-v2", system: [] };
  await context(ev);
  assert.deepEqual(ev.system.map((p) => p.text), [PRE_DECISION_REMINDER, COMPLETION_REMINDER]);

  queued.push({ type: "session.deleted", data: { sessionID: "s-v2" }, location: { directory: root } });
  if (wake) wake();
  cleanup();
  assert.equal(aborted, true);
});

test("2.x setup(ctx) derives the Task Guard objective from user messages and treats non-zero shell exits as failures", async () => {
  const root = makeProject("v2guard");
  const previous = process.env.SECONDJUDGE_TASK_GUARD;
  delete process.env.SECONDJUDGE_TASK_GUARD; // default-on, no env var required
  try {
    const toolHooks = new Map();
    const sessionHooks = new Map();
    const ctx = {
      directory: root,
      tool: { hook: async (name, cb) => { toolHooks.set(name, cb); } },
      session: { hook: async (name, cb) => { sessionHooks.set(name, cb); } },
    };
    await plugin.setup(ctx);
    const context = sessionHooks.get("context");
    const afterHook = toolHooks.get("execute.after");
    const messages = [
      { id: "msg_user_1", role: "user", content: [{ type: "text", text: "Fix the shutdown crash and preserve tray Quit" }] },
    ];
    let ev = { sessionID: "s-v2-guard", messages, system: [] };
    await context(ev);
    const started = readAudit().filter((r) => r.type === "task_guard_started" && r.sessionID === "s-v2-guard").at(-1);
    assert.match(started.objective, /Fix the shutdown crash/);

    const failure = {
      tool: "shell",
      sessionID: "s-v2-guard",
      status: "completed",
      input: { command: "Get-Content .\\missing.txt" },
      result: {
        output: { exitCode: 1, wallTimeSeconds: 0.1, output: "missing" },
        content: [{ type: "text", text: "missing" }, { type: "text", text: "Exit code: 1" }],
        metadata: { status: "completed", truncated: false, exit: 1 },
      },
    };
    for (let i = 0; i < 3; i += 1) await afterHook(failure);
    const advisories = readAudit().filter((r) => r.type === "task_guard_advisory" && r.sessionID === "s-v2-guard");
    assert.equal(advisories.length, 1);
    assert.equal(advisories[0].source, "local");
    assert.match(advisories[0].text, /3 identical failing attempts/);
    assert.match(advisories[0].text, /Fix the shutdown crash/);

    // The next context turn injects the pending local advisory once.
    ev = { sessionID: "s-v2-guard", messages, system: [] };
    await context(ev);
    assert.equal(ev.system.filter((p) => /Task Guard/.test(p.text)).length, 1);
    ev = { sessionID: "s-v2-guard", messages, system: [] };
    await context(ev);
    assert.equal(ev.system.filter((p) => /Task Guard/.test(p.text)).length, 0);

    // A new user task message redirects the objective and resets progress.
    const redirected = messages.concat([
      { id: "msg_asst_1", role: "assistant", content: [{ type: "text", text: "Done" }] },
      { id: "msg_user_2", role: "user", content: [{ type: "text", text: "Now fix the updater hang instead" }] },
    ]);
    ev = { sessionID: "s-v2-guard", messages: redirected, system: [] };
    await context(ev);
    const redirect = readAudit().filter((r) => r.type === "task_guard_redirect" && r.sessionID === "s-v2-guard").at(-1);
    assert.match(redirect.objective, /updater hang/);
  } finally {
    if (previous === undefined) delete process.env.SECONDJUDGE_TASK_GUARD;
    else process.env.SECONDJUDGE_TASK_GUARD = previous;
  }
});

test("2.x setup(ctx) injects DoD after backlog init and is a no-op for a non-2.x ctx", async () => {
  let result;
  assert.equal(await plugin.setup({}), undefined);
  assert.equal(await plugin.setup(null), undefined);

  const root = makeProject("v2init");
  const toolHooks = new Map();
  const ctx = {
    directory: root,
    tool: { hook: async (name, cb) => { toolHooks.set(name, cb); } },
  };
  await plugin.setup(ctx);
  await toolHooks.get("execute.after")({ tool: "bash", sessionID: "s-init", status: "completed", input: { command: "backlog init", workdir: root }, result: { content: [] } });
  assert.match(fs.readFileSync(path.join(root, "backlog", "config.yml"), "utf8"), /definition_of_done:/);
  const dod = readAudit().filter((r) => r.type === "dod_injected").at(-1);
  assert.equal(dod.sessionID, "s-init");
  assert.equal(path.basename(dod.file), "config.yml");
});

test("hot reload evicts a stale CJS Task Guard and tolerates older optional APIs", async () => {
  const sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "examples", "opencode-gate");
  const dir = fs.mkdtempSync(path.join(tmpHome, "hot-reload-"));
  const gatePath = path.join(dir, "secondjudge-gate.js");
  const guardPath = path.join(dir, "task-guard.js");
  const decisionPath = path.join(dir, "task-guard-decision.js");
  fs.copyFileSync(path.join(sourceDir, "secondjudge-gate.js"), gatePath);
  fs.copyFileSync(path.join(sourceDir, "task-guard-decision.js"), decisionPath);
  fs.writeFileSync(
    guardPath,
    [
      `const fresh = require(${JSON.stringify(path.join(sourceDir, "task-guard.js"))});`,
      "const old = { ...fresh };",
      'for (const name of ["drainWarningEvents", "lastDeliveredWarning", "lastDetection", "recordDetection", "markWarningDelivered", "closeOpenWarnings", "warningSummary"]) delete old[name];',
      "module.exports = old;",
    ].join("\n"),
    "utf8"
  );

  try {
    const root = makeProject("hot-reload");
    const prompt = (id, text) => [{ id, role: "user", content: [{ type: "text", text }] }];
    const failure = { tool: "bash", sessionID: "legacy-cache" };
    const failureOut = { args: { command: "npm test" }, ok: false, output: "Error: fail" };

    // The first load represents an older helper already cached in the live process.
    const legacyPlugin = require(gatePath);
    const legacyHooks = await legacyPlugin.server({ directory: root });
    await legacyHooks["experimental.chat.system.transform"]({ sessionID: "legacy-cache", messages: prompt("legacy-u1", "Fix the shutdown test") }, { system: [] });
    for (let i = 0; i < 3; i += 1) await legacyHooks["tool.execute.after"](failure, failureOut);
    const legacyOut = { system: [] };
    await legacyHooks["experimental.chat.system.transform"]({ sessionID: "legacy-cache" }, legacyOut);
    assert.match(legacyOut.system.join("\n"), /Task Guard/);

    // Overwrite the helper on disk and reload only the gate, leaving the stale
    // CommonJS helper cached just as OpenCode did during the live failure.
    fs.copyFileSync(path.join(sourceDir, "task-guard.js"), guardPath);
    delete require.cache[require.resolve(gatePath)];
    const reloadedPlugin = require(gatePath);
    const reloadedHooks = await reloadedPlugin.server({ directory: root });
    await reloadedHooks["experimental.chat.system.transform"]({ sessionID: "fresh-cache", messages: prompt("fresh-u1", "Fix the shutdown test") }, { system: [] });
    for (let i = 0; i < 3; i += 1) await reloadedHooks["tool.execute.after"]({ ...failure, sessionID: "fresh-cache" }, failureOut);
    const freshOut = { system: [] };
    await reloadedHooks["experimental.chat.system.transform"]({ sessionID: "fresh-cache" }, freshOut);
    assert.match(freshOut.system.join("\n"), /Task Guard/);
    assert.equal(
      readAudit().some((r) => r.type === "task_guard_warning_delivered" && r.sessionID === "fresh-cache"),
      true
    );
  } finally {
    for (const file of [gatePath, guardPath, decisionPath]) {
      try { delete require.cache[require.resolve(file)]; } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
