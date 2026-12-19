// Offline recovery tracking checks for Task Guard warnings (JM-89.10).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "sj-task-guard-recovery-"));
process.env.USERPROFILE = tmpHome;
process.env.HOME = tmpHome;
delete process.env.SECONDJUDGE_TASK_GUARD;
delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
delete process.env.OPENROUTER_API_KEY;

const require = createRequire(import.meta.url);
const plugin = require("../examples/opencode-gate/secondjudge-gate.js");
const guard = require("../examples/opencode-gate/task-guard.js");
const AUDIT_FILE = path.join(tmpHome, ".config", "opencode", "secondjudge-audit.jsonl");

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
after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

const prompt = (id, text) => [{ id, role: "user", content: [{ type: "text", text }] }];
const fail = (sid) => ({ tool: "bash", sessionID: sid });
const failOut = { args: { command: "npm test" }, ok: false, output: "Error: fail" };
const editOut = { args: { filePath: "app.js" } };
const passOut = { args: { command: "npm test" } };

function detectAndDeliver(state, { failArgs = { command: "npm test" }, cycles = false } = {}) {
  let advisory = null;
  if (cycles) {
    const a = { tool: "bash", args: { command: "alpha" }, ok: false, output: "Error A" };
    const b = { tool: "bash", args: { command: "beta" }, ok: false, output: "Error B" };
    guard.observeToolResult(state, a); guard.observeToolResult(state, b);
    guard.observeToolResult(state, a); advisory = guard.observeToolResult(state, b);
  } else {
    const obs = { tool: "bash", args: failArgs, ok: false, output: "Error: fail" };
    guard.observeToolResult(state, obs); guard.observeToolResult(state, obs);
    advisory = guard.observeToolResult(state, obs);
  }
  assert.ok(advisory);
  const detected = guard.lastDetection(state);
  assert.equal(detected.status, "detected");
  guard.markWarningDelivered(state, detected.id);
  guard.drainWarningEvents(state);
  return detected;
}

test("recovery requires changed approach then a relevant success; unrelated success is inconclusive", () => {
  const state = guard.createTaskGuard({ objective: "Fix the failing test" });
  assert.equal(guard.RECOVERY_WINDOW_STEPS, 6);
  const w1 = detectAndDeliver(state);
  // The edit counts as a changed approach; the same test now succeeds.
  assert.equal(guard.observeToolResult(state, { tool: "edit", args: { filePath: "app.js" }, ok: true }), null);
  guard.observeToolResult(state, { tool: "bash", args: { command: "npm test" }, ok: true });
  let outcomes = guard.drainWarningEvents(state);
  assert.equal(outcomes.at(-1).status, "recovered");
  assert.equal(outcomes.at(-1).id, w1.id);

  // Unrelated successful action plus a successful retry is not recovery.
  const state2 = guard.createTaskGuard({ objective: "Fix the failing test" });
  detectAndDeliver(state2);
  guard.observeToolResult(state2, { tool: "bash", args: { command: "echo unrelated" }, ok: true });
  guard.observeToolResult(state2, { tool: "bash", args: { command: "npm test" }, ok: true });
  outcomes = guard.drainWarningEvents(state2);
  assert.equal(outcomes.length, 0, "echo does not prove a changed approach");
  for (let i = 0; i < guard.RECOVERY_WINDOW_STEPS - 2; i += 1) {
    guard.observeToolResult(state2, { tool: "bash", args: { command: "echo more " + i }, ok: true });
  }
  outcomes = guard.drainWarningEvents(state2);
  assert.equal(outcomes.at(-1).status, "inconclusive");
  assert.equal(outcomes.at(-1).reason, "window_expired");
  assert.equal(outcomes.at(-1).changedApproach, false);
  assert.equal(outcomes.some((e) => e.status === "recovered"), false);

  const state3 = guard.createTaskGuard({ objective: "Fix the failing test" });
  detectAndDeliver(state3);
  for (let i = 0; i < guard.RECOVERY_WINDOW_STEPS; i += 1) {
    guard.observeToolResult(state3, { tool: "bash", args: { command: "echo unrelated " + i }, ok: true });
  }
  outcomes = guard.drainWarningEvents(state3);
  assert.equal(outcomes.at(-1).status, "inconclusive");
  assert.equal(outcomes.at(-1).reason, "window_expired");
  assert.equal(outcomes.some((e) => e.status === "recovered"), false);
});

test("JM-89.15 recovery needs a successful corrective action and refuses unrelated, read-only or failed changes", () => {
  for (const probe of [
    { tool: "bash", args: { command: "cat app.js" }, ok: true },
    { tool: "read", args: { filePath: "app.js" }, ok: true },
    { tool: "bash", args: { command: "echo hello > nul" }, ok: true },
  ]) {
    const state = guard.createTaskGuard({ objective: "Fix flaky test" });
    detectAndDeliver(state);
    assert.equal(guard.isCorrectiveAction(probe.tool, probe.args, probe.ok), false);
    guard.observeToolResult(state, probe);
    guard.observeToolResult(state, { tool: "bash", args: { command: "npm test" }, ok: true });
    let outcomes = guard.drainWarningEvents(state);
    assert.equal(outcomes.length, 0);
    for (let i = 0; i < guard.RECOVERY_WINDOW_STEPS - 2; i += 1) {
      guard.observeToolResult(state, { tool: "bash", args: { command: "echo still unrelated " + i }, ok: true });
    }
    outcomes = guard.drainWarningEvents(state);
    assert.equal(outcomes.at(-1).status, "inconclusive");
    assert.equal(outcomes.at(-1).reason, "window_expired");
  }

  // A failed edit is not a changed approach, even if the test later passes.
  const failedEdit = guard.createTaskGuard({ objective: "Fix test" });
  detectAndDeliver(failedEdit);
  guard.observeToolResult(failedEdit, { tool: "edit", args: { filePath: "app.js" }, ok: false, output: "Error: no match" });
  guard.observeToolResult(failedEdit, { tool: "bash", args: { command: "npm test" }, ok: true });
  assert.equal(guard.drainWarningEvents(failedEdit).length, 0);
  for (let i = 0; i < guard.RECOVERY_WINDOW_STEPS - 2; i += 1) {
    guard.observeToolResult(failedEdit, { tool: "bash", args: { command: "echo wait " + i }, ok: true });
  }
  assert.equal(guard.drainWarningEvents(failedEdit).at(-1).status, "inconclusive");

  // A successful corrective action still recovers after the relevant retry.
  const fixed = guard.createTaskGuard({ objective: "Fix test" });
  detectAndDeliver(fixed);
  assert.equal(guard.isCorrectiveAction("bash", { command: "sed -i 's/a/b/' app.js" }, true), true);
  guard.observeToolResult(fixed, { tool: "bash", args: { command: "sed -i 's/a/b/' app.js" }, ok: true });
  guard.observeToolResult(fixed, { tool: "bash", args: { command: "npm test" }, ok: true });
  assert.equal(guard.drainWarningEvents(fixed).at(-1).status, "recovered");
});

test("JM-89.15 long commands differing after the display limit keep distinct identities", () => {
  const prefix = "node --test " + "a".repeat(230);
  const longA = prefix + " --case alpha";
  const longB = prefix + " --case beta";
  const baseA = guard.actionBase("bash", { command: longA });
  const baseB = guard.actionBase("bash", { command: longB });
  assert.notEqual(baseA, baseB, "fingerprint distinguishes commands with a shared display prefix");
  assert.ok(baseA.length < 320 && baseB.length < 320);
  assert.equal(guard.actionBase("bash", { command: longA }), baseA, "fingerprint is deterministic");
  assert.equal(guard.argumentSignature({ command: longA }) === guard.argumentSignature({ command: longB }), false);
  const state = guard.createTaskGuard({ objective: "Fix long-running command" });
  const run = (command, ok) => guard.observeToolResult(state, { tool: "bash", args: { command }, ok, output: ok ? "ok" : "Error: fail" });
  for (let i = 0; i < 3; i += 1) run(longA, false);
  const detected = guard.lastDetection(state);
  assert.equal(detected.type, "repeated_failure");
  guard.markWarningDelivered(state, detected.id);
  guard.drainWarningEvents(state);
  // An unrelated success never sets a changed approach.
  run("echo unrelated", true);
  // A successful different long command is not a relevant retry.
  run(longB, true);
  assert.equal(guard.drainWarningEvents(state).length, 0);
  // Only a successful corrective action plus the original command recovering closes as recovered.
  guard.observeToolResult(state, { tool: "edit", args: { filePath: "app.js" }, ok: true });
  guard.observeToolResult(state, { tool: "bash", args: { command: "npm test" }, ok: true });
  assert.equal(guard.drainWarningEvents(state).length, 0, "npm test is not the warned long command");
  run(longA, true);
  const outcome = guard.drainWarningEvents(state).at(-1);
  assert.equal(outcome.status, "recovered");
  assert.equal(outcome.id, detected.id);

  // Long command text past the display limit stays out of bounded state and events.
  const marker = "tail-needle-7f3a";
  const other = guard.createTaskGuard({ objective: "Fix long command" });
  const encoded = "node --test " + "b".repeat(230) + " " + marker;
  for (let i = 0; i < 3; i += 1) guard.observeToolResult(other, { tool: "bash", args: { command: encoded }, ok: false, output: "Error: fail" });
  guard.markWarningDelivered(other, guard.lastDetection(other).id);
  const events = guard.drainWarningEvents(other);
  assert.equal(JSON.stringify(events).includes(marker), false);
  assert.equal(JSON.stringify(other).includes(marker), false, "full long command is not stored in bounded state");
  for (let i = 0; i < guard.RECOVERY_WINDOW_STEPS; i += 1) guard.observeToolResult(other, { tool: "bash", args: { command: "echo unrelated " + i }, ok: true });
  assert.ok(other.warningHistory.length <= 16 && other.warningOutbox.length <= 32);
  assert.equal(guard.drainWarningEvents(other).some((e) => e.status === "recovered"), false);
});

test("continued loop, cycle recurrence and window expiry are distinct outcomes", () => {
  const state = guard.createTaskGuard({ objective: "Fix loop" });
  detectAndDeliver(state);
  // Two post-delivery repeats of the same failing action close as continued_loop.
  guard.observeToolResult(state, { tool: "bash", args: { command: "npm test" }, ok: false, output: "Error: fail" });
  guard.observeToolResult(state, { tool: "bash", args: { command: "npm test" }, ok: false, output: "Error: fail" });
  let events = guard.drainWarningEvents(state);
  assert.equal(events.at(-1).status, "continued_loop");
  assert.equal(events.at(-1).reason, "repeated_anomaly_after_warning");
  assert.equal(events.at(-1).changedApproach, false);

  // Same anomaly warned again after a new approach becomes a recurrence event.
  const state2 = guard.createTaskGuard({ objective: "Fix loop" });
  const first = detectAndDeliver(state2);
  guard.observeToolResult(state2, { tool: "edit", args: { filePath: "app.js" }, ok: true });
  for (let i = 0; i < 3; i += 1) guard.observeToolResult(state2, { tool: "bash", args: { command: "npm test" }, ok: false, output: "Error: fail" });
  events = guard.drainWarningEvents(state2);
  assert.equal(events.some((e) => e.id === first.id && e.status === "recurrence"), true);
  assert.equal(guard.lastDetection(state2).recurrentOf, first.id);

  // Cycle warning: repeated cycle observations without a changed approach are ignored warning loop.
  const state3 = guard.createTaskGuard({ objective: "Break cycle" });
  const w3 = detectAndDeliver(state3, { cycles: true });
  guard.observeToolResult(state3, { tool: "bash", args: { command: "alpha" }, ok: false, output: "Error A" });
  guard.observeToolResult(state3, { tool: "bash", args: { command: "beta" }, ok: false, output: "Error B" });
  events = guard.drainWarningEvents(state3);
  assert.equal(events.some((e) => e.id === w3.id && e.status === "continued_loop"), true);

  // Warning state stays bounded within one guard/session/objective.
  const bounded = guard.createTaskGuard({ objective: "Bound state" });
  for (let i = 0; i < 60; i += 1) guard.recordDetection(bounded, { type: "drift_" + i, source: "drift", baseKeys: [] });
  assert.ok(bounded.warnings.length <= 8);
  guard.closeOpenWarnings(bounded, "session_idle");
  assert.ok(bounded.warningHistory.length <= 16);
  assert.ok(bounded.warningOutbox.length <= 32);
  guard.drainWarningEvents(bounded);
});

test("redirects, idle, duplicate warnings, opt-out and concurrent sessions are handled separately", async () => {
  const root = makeProject("recovery");
  delete process.env.SECONDJUDGE_TASK_GUARD;
  const hooks = await plugin.server({ directory: root });

  // Start a task from a prompt; three identical failures detect once and deliver once.
  await hooks["experimental.chat.system.transform"]({ sessionID: "rec", messages: prompt("u1", "Fix the shutdown test") }, { system: [] });
  for (let i = 0; i < 3; i += 1) await hooks["tool.execute.after"](fail("rec"), failOut);
  assert.equal(readAudit().filter((r) => r.type === "task_guard_advisory" && r.sessionID === "rec").length, 1);
  let out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "rec" }, out);
  assert.match(out.system.find((x) => /3 identical failing attempts/.test(x)) || "", /Task Guard/);
  assert.equal(readAudit().filter((r) => r.type === "task_guard_warning_delivered" && r.sessionID === "rec").length, 1);
  // Duplicate warning is suppressed by the guard.
  await hooks["tool.execute.after"](fail("rec"), failOut);
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "rec" }, out);
  assert.equal(out.system.filter((x) => /Task Guard/.test(x)).length, 0);
  assert.equal(readAudit().filter((r) => r.type === "task_guard_warning_delivered" && r.sessionID === "rec").length, 1);

  // Later verification is recorded separately and does not itself mark recovery.
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "rec" }, { args: {}, output: JSON.stringify({ tool: "secondjudge_gate", action: "auto" }) });
  const ver = readAudit().filter((r) => r.type === "task_guard_verification" && r.sessionID === "rec").at(-1);
  assert.equal(ver.warningId, "rec:w1");
  assert.equal(ver.accepted, true);
  assert.equal(readAudit().some((r) => r.type === "task_guard_warning_outcome" && r.sessionID === "rec"), false);
  // Changed approach then relevant retry closes as recovered.
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "rec" }, editOut);
  await hooks["tool.execute.after"](fail("rec"), passOut);
  let outcome = readAudit().filter((r) => r.type === "task_guard_warning_outcome" && r.sessionID === "rec").at(-1);
  assert.equal(outcome.warningId, "rec:w1");
  assert.equal(outcome.status, "recovered");

  // Redirect: delivered warning closes inconclusive with objective_changed.
  await hooks["experimental.chat.system.transform"]({ sessionID: "redir", messages: prompt("r1", "Fix shutdown") }, { system: [] });
  for (let i = 0; i < 3; i += 1) await hooks["tool.execute.after"](fail("redir"), failOut);
  await hooks["experimental.chat.system.transform"]({ sessionID: "redir" }, { system: [] });
  await hooks["experimental.chat.system.transform"]({ sessionID: "redir", messages: prompt("r2", "Now fix the updater instead") }, { system: [] });
  outcome = readAudit().filter((r) => r.type === "task_guard_warning_outcome" && r.sessionID === "redir").at(-1);
  assert.equal(outcome.status, "inconclusive");
  assert.equal(outcome.reason, "objective_changed");

  // Idle: open delivered warning closes inconclusive with session_idle.
  await hooks["experimental.chat.system.transform"]({ sessionID: "idle", messages: prompt("i1", "Fix idle") }, { system: [] });
  for (let i = 0; i < 3; i += 1) await hooks["tool.execute.after"](fail("idle"), failOut);
  await hooks["experimental.chat.system.transform"]({ sessionID: "idle" }, { system: [] });
  await hooks.event({ event: { type: "session.idle", properties: { sessionID: "idle" } } });
  outcome = readAudit().filter((r) => r.type === "task_guard_warning_outcome" && r.sessionID === "idle").at(-1);
  assert.equal(outcome.status, "inconclusive");
  assert.equal(outcome.reason, "session_idle");

  // Concurrent sessions use distinct global warning IDs and state.
  for (const sid of ["c1", "c2"]) {
    await hooks["experimental.chat.system.transform"]({ sessionID: sid, messages: prompt(sid + "u1", "Fix " + sid) }, { system: [] });
    for (let i = 0; i < 3; i += 1) await hooks["tool.execute.after"](fail(sid), failOut);
    await hooks["experimental.chat.system.transform"]({ sessionID: sid }, { system: [] });
  }
  const cIds = readAudit().filter((r) => r.type === "task_guard_warning_delivered" && /^c[12]$/.test(r.sessionID || "")).map((r) => r.warningId);
  assert.deepEqual(cIds.sort(), ["c1:w1", "c2:w1"]);
  assert.equal(readAudit().some((r) => r.sessionID === "c1" && r.warningId === "c2:w1"), false);

  // Event records stay small and contain no command string.
  const guardEvents = readAudit().filter((r) => /^task_guard_(advisory|warning_|verification)/.test(r.type));
  for (const rec of guardEvents) {
    assert.ok(Buffer.byteLength(JSON.stringify(rec), "utf8") < 1024, "guard audit event stays small");
    assert.equal(JSON.stringify(rec).includes("npm test"), false, "audit events do not log raw commands");
  }

  // Opt-out: no detection, delivery, outcome or advisory records.
  process.env.SECONDJUDGE_TASK_GUARD = "0";
  const off = await plugin.server({ directory: root });
  await off["experimental.chat.system.transform"]({ sessionID: "off", messages: prompt("off1", "Fix off") }, { system: [] });
  for (let i = 0; i < 4; i += 1) await off["tool.execute.after"](fail("off"), failOut);
  out = { system: [] };
  await off["experimental.chat.system.transform"]({ sessionID: "off" }, out);
  assert.equal(out.system.filter((x) => /Task Guard/.test(x)).length, 0);
  assert.equal(readAudit().some((r) => r.sessionID === "off" && /^task_guard_/.test(r.type || "")), false);
  delete process.env.SECONDJUDGE_TASK_GUARD;
});
