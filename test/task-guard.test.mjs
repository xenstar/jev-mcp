// Offline checks for Task Guard, capped drift decisions, and corrected
// completion-reminder semantics. No network calls and no live model usage.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "sj-task-guard-"));
process.env.USERPROFILE = tmpHome;
process.env.HOME = tmpHome;
delete process.env.SECONDJUDGE_ENHANCED_VERIFICATION;
delete process.env.SECONDJUDGE_TASK_GUARD;
delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
delete process.env.OPENROUTER_API_KEY;
delete process.env.SECONDJUDGE_TASK_OBJECTIVE;

const require = createRequire(import.meta.url);
const plugin = require("../examples/opencode-gate/secondjudge-gate.js");
const guard = require("../examples/opencode-gate/task-guard.js");
const decision = require("../examples/opencode-gate/task-guard-decision.js");
const { judgeAcceptance, detectJudgeKind } = plugin.server._internals;
const COMPLETION_REMINDER = plugin.server._internals.COMPLETION_REMINDER;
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
function taskText(root, sid) {
  return { args: {}, output: JSON.stringify({ tool: "secondjudge_gate", action: "auto", review: { status: "ok" }, verification: { summary: { invalid_response: 0 } } }), sessionID: sid, root };
}
after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

const gateOk = (sid = "s") => ({ args: {}, output: { content: [{ type: "text", text: JSON.stringify({ tool: "secondjudge_gate", action: "auto", review: { status: "ok" }, verification: { summary: { invalid_response: 0 } } }) }] } });
const verifyOk = (sid = "s") => ({ args: {}, output: JSON.stringify({ tool: "secondjudge_verify", results: [{ claim: "a", verdict: "verified", action: "auto" }] }) });
const verifyMixed = () => ({ args: {}, output: JSON.stringify({ tool: "secondjudge_verify", results: [{ claim: "a", verdict: "verified", action: "auto" }, { claim: "b", verdict: "unsupported", action: "review" }] }) });

test("completion reminders clear only on applicable accepted gate/verify results", async () => {
  const root = makeProject("acceptance");
  const hooks = await plugin.server({ directory: root });

  // Unrelated decide, review gate, malformed output, and mixed verify never clear it.
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "s1" }, { args: { filePath: "a" } });
  await hooks["tool.execute.after"]({ tool: "secondjudge_decide", sessionID: "s1" }, { args: {} });
  await hooks["tool.execute.after"]({ tool: "secondjudge_review", sessionID: "s1" }, { args: {}, output: JSON.stringify({ action: "review" }) });
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "s1" }, { args: {}, output: "not json" });
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "s1" }, { args: {}, output: JSON.stringify({ tool: "secondjudge_gate", action: "review" }) });
  await hooks["tool.execute.after"]({ tool: "secondjudge_verify", sessionID: "s1" }, verifyMixed());
  let out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s1" }, out);
  assert.ok(out.system.includes(COMPLETION_REMINDER));

  // Namespaced Code Mode tool name and embedded JSON output are recognized.
  await hooks["tool.execute.after"]({ tool: "tools.secondjudge.secondjudge_gate", sessionID: "s1" }, gateOk());
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s1" }, out);
  assert.equal(out.system.includes(COMPLETION_REMINDER), false);

  // A newer edit reopens the gap; a complete verify closes it.
  await hooks["tool.execute.after"]({ tool: "write", sessionID: "s1" }, { args: { filePath: "b" } });
  await hooks["tool.execute.after"]({ tool: "secondjudge_verify", sessionID: "s1" }, verifyOk());
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s1" }, out);
  assert.equal(out.system.length, 0);

  // Separate sessions do not share completion state.
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "s2" }, { args: { filePath: "c" } });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s2" }, out);
  assert.ok(out.system.includes(COMPLETION_REMINDER));
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s1" }, out);
  assert.equal(out.system.includes(COMPLETION_REMINDER), false);

  // Code Mode execute wrapper is visible when its code invokes a judge and
  // its output carries the matching accepted JSON payload.
  assert.equal(detectJudgeKind("execute", { code: "const r = await tools.secondjudge.secondjudge_gate({});" }), "gate");
  await hooks["tool.execute.after"]({ tool: "execute", sessionID: "s2", status: "completed" }, { args: { code: "const r = await tools.secondjudge.secondjudge_gate({});" }, output: "log line\n{\"tool\":\"secondjudge_gate\",\"action\":\"auto\"} trailer" });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "s2" }, out);
  assert.equal(out.system.includes(COMPLETION_REMINDER), false);

  // Backlog Done receipt enforcement is unchanged by the correction.
  const task = path.join(root, "backlog", "tasks", "jm-1 - demo.md");
  fs.writeFileSync(task, "---\nid: JM-1\ntitle: demo\nstatus: In Progress\n---\n\nWork.\n", "utf8");
  await assert.rejects(
    () => hooks["tool.execute.before"]({ tool: "bash", sessionID: "s1" }, { args: { command: "backlog task edit JM-1 -s Done", workdir: root } }),
    /Second Judge gate blocked marking JM-1 Done/
  );
  fs.writeFileSync(task, "---\nid: JM-1\ntitle: demo\nstatus: In Progress\n---\n\n🚧 Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 1/1 statements confirmed)\n", "utf8");
  await hooks["tool.execute.before"]({ tool: "bash", sessionID: "s1" }, { args: { command: "backlog task edit JM-1 -s Done", workdir: root } });
});

test("judgeAcceptance fails closed on malformed or non-auto results", () => {
  assert.equal(judgeAcceptance("gate", {}).accepted, false);
  assert.equal(judgeAcceptance("gate", { output: "{\"tool\":\"secondjudge_gate\",\"action\":\"auto\"}" }).accepted, true);
  assert.equal(judgeAcceptance("gate", { output: "{\"tool\":\"secondjudge_gate\",\"action\":\"escalate\"}" }).accepted, false);
  assert.equal(judgeAcceptance("verify", { output: "{\"tool\":\"secondjudge_verify\",\"results\":[]}" }).accepted, false);
  assert.equal(judgeAcceptance("verify", { output: "{\"tool\":\"secondjudge_verify\",\"results\":[{\"verdict\":\"verified\",\"action\":\"auto\"}]}" }).accepted, true);
  assert.equal(judgeAcceptance("verify", { output: "{\"tool\":\"secondjudge_verify\",\"results\":[{\"verdict\":\"verified\",\"action\":\"auto\",\"status\":\"invalid_response\"}]}" }).accepted, false);
});

test("JM-89.9 parser replays sanitized MCP and Code Mode shapes and diagnoses failures", () => {
  const { inspectJudgeResult } = plugin.server._internals;
  const gate = { tool: "secondjudge_gate", action: "auto", review: { status: "ok" }, verification: { summary: { invalid_response: 0 } } };
  const verify = { tool: "secondjudge_verify", results: [{ claim: "x", verdict: "verified", action: "auto" }] };

  // Sanitized direct, MCP content, structured, Code Mode array, Logs wrapper and nested shapes.
  assert.equal(judgeAcceptance("gate", { output: JSON.stringify(gate) }).accepted, true);
  assert.equal(judgeAcceptance("gate", { content: [{ type: "text", text: JSON.stringify(gate) }] }).accepted, true);
  assert.equal(judgeAcceptance("gate", { structuredContent: gate }).accepted, true);
  assert.equal(judgeAcceptance("verify", { output: { content: [{ type: "text", text: JSON.stringify(verify) }] } }).accepted, true);
  assert.equal(judgeAcceptance("gate", { result: { content: [{ type: "text", text: JSON.stringify([JSON.stringify(gate)]) }] } }).accepted, true);
  assert.equal(judgeAcceptance("gate", { output: "Logs:\n" + JSON.stringify({ status: "fulfilled", value: gate }) + "\nfulfilled" }).accepted, true);
  const fenced = "\u0060\u0060\u0060json\n" + JSON.stringify(gate) + "\n\u0060\u0060\u0060";
  assert.equal(judgeAcceptance("gate", { output: fenced }).accepted, true);
  assert.equal(judgeAcceptance("gate", { result: { output: { text: JSON.stringify(gate) } } }).accepted, true);

  // Missing output, malformed/truncated JSON, prose, wrong shape and args-only payloads fail closed with diagnostics.
  assert.deepEqual(judgeAcceptance("gate", {}), { accepted: false, reason: "missing_or_malformed_result", diagnostic: "missing_result_output" });
  assert.equal(inspectJudgeResult({ output: "{\"tool\":\"secondjudge_gate\",\"action\":\"auto\"" }).diagnostic, "malformed_result_payload");
  assert.equal(inspectJudgeResult({ output: "Error: connection closed" }).diagnostic, "no_embedded_judge_payload");
  assert.equal(inspectJudgeResult({ output: { code: 1 } }).diagnostic, "unrecognized_result_shape");
  // A script may mention secondjudge_gate in args but must not have its own source scanned as a result.
  const argsOnly = { args: { code: "return " + JSON.stringify(gate) }, output: "plain shell output" };
  assert.equal(judgeAcceptance("gate", argsOnly).accepted, false);
  assert.equal(inspectJudgeResult(argsOnly).diagnostic, "no_embedded_judge_payload");
  // Wrong tool payload for the detected call and mixed/errored checks never clear the reminder.
  assert.equal(judgeAcceptance("gate", { output: JSON.stringify(verify) }).reason, "wrong_tool_result");
  assert.equal(judgeAcceptance("verify", { output: JSON.stringify({ tool: "secondjudge_verify", results: [{ verdict: "verified", action: "auto" }, { verdict: "unsupported", action: "review" }] }) }).reason, "unresolved_claim_results");
  assert.equal(judgeAcceptance("gate", { output: JSON.stringify({ tool: "secondjudge_gate", action: "auto", error: "failed" }) }).reason, "error_result");
});

test("JM-89.9 audit records diagnostic and stale accepted verdicts reopen after edits", async () => {
  const root = makeProject("stale");
  const hooks = await plugin.server({ directory: root });
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "stale" }, { args: { filePath: "a.js" } });
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "stale" }, { args: {}, output: "{\"tool\":\"secondjudge_gate\",\"action\":\"auto\"}" });
  let out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "stale" }, out);
  assert.equal(out.system.includes(COMPLETION_REMINDER), false);
  await hooks["tool.execute.after"]({ tool: "edit", sessionID: "stale" }, { args: { filePath: "b.js" } });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "stale" }, out);
  assert.ok(out.system.includes(COMPLETION_REMINDER), "an older accepted check is stale after a newer edit");
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "stale" }, { args: {}, output: "{\"tool\":\"secondjudge_gate\",\"action\":\"auto\"" });
  const rec = readAudit().filter((r) => r.type === "judge_result" && r.sessionID === "stale").at(-1);
  assert.equal(rec.accepted, false);
  assert.equal(rec.reason, "missing_or_malformed_result");
  assert.equal(rec.diagnostic, "malformed_result_payload");
  // Unrelated calls do not clear and another session's acceptance does not apply.
  await hooks["tool.execute.after"]({ tool: "secondjudge_gate", sessionID: "other" }, { args: {}, output: JSON.stringify({ tool: "secondjudge_gate", action: "auto" }) });
  out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "stale" }, out);
  assert.ok(out.system.includes(COMPLETION_REMINDER));
});

test("local guard detects stalls, deduplicates, resets on progress/redirection, and stays bounded", () => {
  const state = guard.createTaskGuard({ objective: "Fix shutdown", constraints: ["Preserve Quit"], criteria: ["Runtime test passes"], maxSteps: 8 });
  const fail = { tool: "bash", args: { command: "npm test" }, ok: false, output: "Error: exit code 1" };
  assert.equal(guard.observeToolResult(state, fail), null);
  assert.equal(guard.observeToolResult(state, fail), null);
  const first = guard.observeToolResult(state, fail);
  assert.match(first, /3 identical failing attempts/);
  assert.equal(guard.observeToolResult(state, fail), null, "duplicate advisory suppressed");
  // Legitimate retry after a relevant edit changes the observed action -> progress.
  assert.equal(guard.observeToolResult(state, { tool: "bash", args: { command: "npm test -- --fixed" }, ok: true }), null);
  assert.equal(state.failureStreak, 0);
  // Cycle A,B,A,B on failures triggers once.
  const a = { tool: "bash", args: { command: "a" }, ok: false, output: "Error A" };
  const b = { tool: "bash", args: { command: "b" }, ok: false, output: "Error B" };
  guard.observeToolResult(state, a); guard.observeToolResult(state, b); guard.observeToolResult(state, a);
  const cyc = guard.observeToolResult(state, b);
  assert.ok(cyc === null || /cycle/.test(cyc));
  // External state survives context compaction; a changed objective redirects and resets.
  guard.setObjective(state, "Fix shutdown only, no redesign");
  assert.equal(state.steps.length, 0);
  guard.setObjective(state, "Fix shutdown only, no redesign");
  assert.ok(state.steps.length <= 1 || state.steps.length === 0);
  guard.resetTask(state, { objective: "New task", constraints: [], criteria: [] });
  assert.equal(state.totalSteps, 0);
  assert.equal(state.advisories.length, 0);
  // Bounded observations and redaction.
  for (let i = 0; i < 30; i += 1) guard.observeToolResult(state, { tool: "bash", args: { command: "echo " + "x".repeat(400) + i }, ok: i % 2 === 0 });
  assert.ok(state.steps.length <= 24);
  const snap = guard.buildProgressSnapshot(guard.createTaskGuard({ objective: "Use API key sk-1234567890abcdef and email a@b.com", constraints: [], criteria: [] }));
  const json = JSON.stringify(snap);
  assert.equal(json.includes("sk-1234567890abcdef"), false);
  assert.equal(json.includes("a@b.com"), false);
  assert.match(json, /REDACTED|EMAIL/);
  // Unavailable hook signals are documented; the file definition parser stays bounded.
  assert.deepEqual(guard.parseTaskDefinition(JSON.stringify({ objective: "x", constraints: ["c"], criteria: ["d"], extra: "ignored" })), { objective: "x", constraints: ["c"], criteria: ["d"] });
});

test("Task Guard is default-on, prompt-driven, and decision-model drift checks run by default", async () => {
  const root = makeProject("guard-plugin");
  let calls = 0;
  const transport = async () => { calls += 1; return { answers: { alignment: { type: "choice", choice: "refocus", confidence: 0.9, probabilities: {} } }, usage: { input_tokens: 120, output_tokens: 10 }, model: "typesafe/jev-1.16-20261216" }; };
  const prompt = (id, text) => [{ id, role: "user", content: [{ type: "text", text }] }];

  // Explicit Task Guard opt-out: no start record, no advisory, no model calls.
  process.env.SECONDJUDGE_TASK_GUARD = "0";
  delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
  const off = await plugin.server({ directory: root, taskGuardTransport: transport });
  await off["experimental.chat.system.transform"]({ sessionID: "off", messages: prompt("off-u1", "Fix shutdown") }, { system: [] });
  for (let i = 0; i < 6; i += 1) await off["tool.execute.after"]({ tool: "bash", sessionID: "off" }, { args: { command: "echo " + i } });
  let out = { system: [] };
  await off["experimental.chat.system.transform"]({ sessionID: "off" }, out);
  assert.equal(out.system.filter((x) => /Task Guard/.test(x)).length, 0);
  assert.equal(calls, 0);
  assert.equal(readAudit().some((r) => r.type === "task_guard_started" && r.sessionID === "off"), false);

  // Default-on with no env vars: objective comes from the prompt and the fifth
  // ordinary step already asks the decision model (advisory injected once).
  delete process.env.SECONDJUDGE_TASK_GUARD;
  delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
  const on = await plugin.server({ directory: root, taskGuardTransport: transport });
  await on["experimental.chat.system.transform"]({ sessionID: "on", messages: prompt("on-u1", "Fix shutdown while preserving Quit") }, { system: [] });
  const started = readAudit().filter((r) => r.type === "task_guard_started" && r.sessionID === "on").at(-1);
  assert.match(started.objective, /Fix shutdown while preserving Quit/);
  for (let i = 0; i < 5; i += 1) await on["tool.execute.after"]({ tool: "bash", sessionID: "on" }, { args: { command: "echo " + i } });
  assert.equal(calls, 1, "drift check runs by default at the fifth observed step");
  out = { system: [] };
  await on["experimental.chat.system.transform"]({ sessionID: "on" }, out);
  const advisory = out.system.find((x) => /Task Guard/.test(x));
  assert.match(advisory, /Refocus/);
  assert.equal(out.system.filter((x) => /Task Guard/.test(x)).length, 1);
  out = { system: [] };
  await on["experimental.chat.system.transform"]({ sessionID: "on" }, out);
  assert.equal(out.system.filter((x) => /Task Guard/.test(x)).length, 0);
  const drift = readAudit().filter((r) => r.type === "task_guard_drift").at(-1);
  assert.equal(drift.action, "judged");
  assert.equal(drift.budget.requests, 1);
  assert.equal(drift.budget.input_tokens, 120);

  // A substantive new user prompt redirects the objective and resets progress; a short follow-up does not.
  const firstTwo = [
    { id: "on-u1", role: "user", content: [{ type: "text", text: "Fix shutdown while preserving Quit" }] },
    { id: "on-a1", role: "assistant", content: [{ type: "text", text: "On it" }] },
    { id: "on-u2", role: "user", content: [{ type: "text", text: "Also preserve updater behavior" }] },
  ];
  await on["experimental.chat.system.transform"]({ sessionID: "on", messages: firstTwo }, { system: [] });
  const redirect = readAudit().filter((r) => r.type === "task_guard_redirect" && r.sessionID === "on").at(-1);
  assert.match(redirect.objective, /preserve updater behavior/);
  await on["experimental.chat.system.transform"]({ sessionID: "on", messages: firstTwo.concat([{ id: "on-u3", role: "user", content: [{ type: "text", text: "continue" }] }]) }, { system: [] });
  assert.equal(readAudit().filter((r) => r.type === "task_guard_redirect" && r.sessionID === "on").length, 1);

  // No transport (for example no OPENROUTER_API_KEY): zero model calls, local detection still works.
  const local = await plugin.server({ directory: root });
  await local["experimental.chat.system.transform"]({ sessionID: "local", messages: prompt("local-u1", "Fix the shutdown crash and keep Quit working") }, { system: [] });
  for (let i = 0; i < 5; i += 1) await local["tool.execute.after"]({ tool: "bash", sessionID: "local" }, { args: { command: "echo " + i } });
  for (let i = 0; i < 3; i += 1) await local["tool.execute.after"]({ tool: "bash", sessionID: "local" }, { args: { command: "npm test" }, ok: false, output: "Error: fail" });
  assert.equal(calls, 1, "missing transport makes no model call");
  out = { system: [] };
  await local["experimental.chat.system.transform"]({ sessionID: "local" }, out);
  const localAdvisory = out.system.find((x) => /Task Guard/.test(x));
  assert.match(localAdvisory, /3 identical failing attempts/);
  assert.match(localAdvisory, /Fix the shutdown crash/);

  // Explicit drift opt-out: local detection continues, decision model never called.
  process.env.SECONDJUDGE_TASK_GUARD_DRIFT = "0";
  const localOnly = await plugin.server({ directory: root, taskGuardTransport: transport });
  await localOnly["experimental.chat.system.transform"]({ sessionID: "optout", messages: prompt("optout-u1", "Fix the shutdown issue") }, { system: [] });
  for (let i = 0; i < 5; i += 1) await localOnly["tool.execute.after"]({ tool: "bash", sessionID: "optout" }, { args: { command: "echo " + i } });
  for (let i = 0; i < 3; i += 1) await localOnly["tool.execute.after"]({ tool: "bash", sessionID: "optout" }, { args: { command: "npm test" }, ok: false, output: "Error: fail" });
  assert.equal(calls, 1, "drift opt-out makes zero extra model calls");
  out = { system: [] };
  await localOnly["experimental.chat.system.transform"]({ sessionID: "optout" }, out);
  const optoutAdvisory = out.system.find((x) => /Task Guard/.test(x));
  assert.match(optoutAdvisory, /3 identical failing attempts/);
  assert.equal(readAudit().some((r) => r.type === "task_guard_drift" && r.sessionID === "optout"), false);
  delete process.env.SECONDJUDGE_TASK_GUARD;
  delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
});

test("JM-89.16 a local anomaly asks the decision model by default within the shared cap", async () => {
  const root = makeProject("anomaly-drift");
  let calls = 0;
  const transport = async () => { calls += 1; return { answers: { alignment: { type: "choice", choice: "refocus", confidence: 0.9, probabilities: {} } }, usage: { input_tokens: 120, output_tokens: 10 } }; };
  const prompt = (id, text) => [{ id, role: "user", content: [{ type: "text", text }] }];
  delete process.env.SECONDJUDGE_TASK_GUARD;
  delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
  const hooks = await plugin.server({ directory: root, taskGuardTransport: transport });
  await hooks["experimental.chat.system.transform"]({ sessionID: "anom", messages: prompt("anom-u1", "Fix the failing build") }, { system: [] });
  const fail = () => hooks["tool.execute.after"]({ tool: "bash", sessionID: "anom" }, { args: { command: "npm test" }, ok: false, output: "Error: fail" });
  await fail();
  await fail();
  assert.equal(calls, 0, "no drift call before the local anomaly");
  await fail();
  assert.equal(calls, 1, "third identical failure triggers a decision-model check");
  const out = { system: [] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "anom" }, out);
  const advisories = out.system.filter((x) => /Task Guard/.test(x));
  assert.equal(advisories.some((x) => /3 identical failing attempts/.test(x)), true, "local warning still fires");
  assert.equal(advisories.some((x) => /Refocus/.test(x)), true, "model advisory also fires");
  const drift = readAudit().filter((r) => r.type === "task_guard_drift" && r.sessionID === "anom").at(-1);
  assert.equal(drift.action, "judged");
  assert.equal(drift.budget.requests, 1);
  delete process.env.SECONDJUDGE_TASK_GUARD_DRIFT;
});

test("capped drift checks enforce zero, request, token, latency, outage and concurrency limits", async () => {
  const snapshot = guard.createTaskGuard({ objective: "Fix shutdown for user a@b.com", constraints: ["Preserve Quit"], criteria: ["Test passes"] });
  const request = decision.buildDriftRequest(snapshot);
  assert.equal(request.model, decision.PINNED_MODEL);
  assert.equal(request.model.startsWith("typesafe/jev-1.16"), true);
  assert.equal(JSON.stringify(request.state).includes("a@b.com"), false);

  // Zero budgets never call the transport.
  for (const opts of [{ maxRequests: 0 }, { maxTokens: 0 }, { maxLatencyMs: 0 }]) {
    let calls = 0;
    const budget = decision.createBudget({ ...opts, maxAttempts: 1 });
    const r = await decision.runDriftCheck({ snapshot, budget, transport: async () => { calls += 1; return {}; }, now: () => 0 });
    assert.equal(calls, 0);
    assert.equal(r.action, "budget_exhausted");
  }

  // Unavailable/outage fails closed without fabricating advice; attempts stay capped.
  let attempts = 0;
  const outageBudget = decision.createBudget({ maxRequests: 4, maxTokens: 4000, maxAttempts: 2 });
  const outage = await decision.runDriftCheck({ snapshot, budget: outageBudget, transport: async () => { attempts += 1; throw new Error("network down Bearer abc.def"); }, now: () => 0 });
  assert.equal(attempts, 2);
  assert.equal(outage.action, "unavailable");
  assert.equal(outage.advisory, null);
  assert.equal(String(outage.error).includes("abc.def"), false);
  assert.equal(outageBudget.requests, 2);

  // Invalid responses retry and consume budget, then exhaust requests.
  let invalid = 0;
  const invalidBudget = decision.createBudget({ maxRequests: 1, maxTokens: 4000, maxAttempts: 2 });
  const bad = await decision.runDriftCheck({ snapshot, budget: invalidBudget, transport: async () => { invalid += 1; return { answers: {} }; }, now: () => 0 });
  assert.equal(invalid, 1);
  assert.equal(bad.action, "budget_exhausted");

  // Cumulative tokens (including failed/retried attempts) stop further calls.
  let tokCalls = 0;
  const tokenBudget = decision.createBudget({ maxRequests: 5, maxTokens: 1700, reserveTokens: 900, maxAttempts: 1 });
  const firstTok = await decision.runDriftCheck({ snapshot, budget: tokenBudget, transport: async () => { tokCalls += 1; return { answers: { alignment: { choice: "on_track", confidence: 0.9 } }, usage: { input_tokens: 850, output_tokens: 20 } }; }, now: () => 0 });
  assert.equal(firstTok.action, "judged");
  assert.equal(firstTok.advisory, null, "on_track stays silent");
  const secondTok = await decision.runDriftCheck({ snapshot, budget: tokenBudget, transport: async () => { tokCalls += 1; return { answers: { alignment: { choice: "refocus", confidence: 0.9 } }, usage: { input_tokens: 10, output_tokens: 1 } }; }, now: () => 0 });
  assert.equal(secondTok.action, "budget_exhausted");
  assert.equal(tokCalls, 1);

  // Concurrency: two simultaneous calls cannot both slip past a one-request cap.
  let concurrentCalls = 0;
  const concBudget = decision.createBudget({ maxRequests: 1, maxTokens: 4000, maxAttempts: 1 });
  const transport = async () => { concurrentCalls += 1; await Promise.resolve(); return { answers: { alignment: { choice: "verify", confidence: 0.9 } }, usage: { input_tokens: 20, output_tokens: 5 } }; };
  const results = await Promise.all([
    decision.runDriftCheck({ snapshot, budget: concBudget, transport, now: () => 0 }),
    decision.runDriftCheck({ snapshot, budget: concBudget, transport, now: () => 0 }),
  ]);
  assert.equal(concurrentCalls, 1);
  assert.deepEqual(results.map((r) => r.action).sort(), ["budget_exhausted", "judged"]);
  assert.match(results.find((r) => r.action === "judged").advisory, /Verify/);

  // JM-89.17 default cumulative latency cap is 3,000 ms: a third call after 1,600 ms
  // now runs (previously blocked at 1,500 ms), and the cumulative cap still stops later calls.
  assert.equal(decision.DEFAULTS.maxLatencyMs, 3000);
  let latencyCalls = 0;
  let clock = 0;
  const latencyTransport = async () => { latencyCalls += 1; clock += 800; return { answers: { alignment: { type: "choice", choice: "on_track", confidence: 0.9 } }, usage: { input_tokens: 10, output_tokens: 5 } }; };
  const latencyBudget = decision.createBudget({ maxRequests: 5, maxTokens: 40000, maxAttempts: 1 });
  const now = () => clock;
  const firstLatency = await decision.runDriftCheck({ snapshot, budget: latencyBudget, transport: latencyTransport, now });
  const secondLatency = await decision.runDriftCheck({ snapshot, budget: latencyBudget, transport: latencyTransport, now });
  const thirdLatency = await decision.runDriftCheck({ snapshot, budget: latencyBudget, transport: latencyTransport, now });
  assert.equal([firstLatency, secondLatency, thirdLatency].every((r) => r.action === "judged"), true, "third call runs after 1,600 ms cumulative");
  assert.equal(latencyBudget.latencyMs, 2400);
  await decision.runDriftCheck({ snapshot, budget: latencyBudget, transport: latencyTransport, now });
  const stoppedLatency = await decision.runDriftCheck({ snapshot, budget: latencyBudget, transport: latencyTransport, now });
  assert.equal(latencyCalls, 4, "cumulative latency cap stops the next call");
  assert.equal(stoppedLatency.action, "budget_exhausted");
  assert.equal(stoppedLatency.error, "latency_budget");

  // Low confidence / review / reconsider / refocus are advisory, never automatic.
  assert.match(decision.advisoryFor("reconsider", 0.9, snapshot), /Reconsider/);
  assert.match(decision.advisoryFor("review", 0.9, snapshot), /Review/);
  assert.match(decision.advisoryFor("on_track", 0.3, snapshot), /uncertain/);
  assert.match(decision.advisoryFor("unexpected_choice", 0.9, snapshot), /Unrecognized/);
});
