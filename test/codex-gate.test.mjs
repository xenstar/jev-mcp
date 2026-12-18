// Offline checks for the Codex completion-gate plugin: manifests and
// marketplace wiring, helper parity with examples/opencode-gate, session
// tracking, Backlog Done blocking, Stop modes, audit records, and CLI
// fail-open behavior.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DOD_ITEM,
  RECEIPT_RE,
  auditFile,
  commandFromInput,
  findTaskFile,
  gateHome,
  injectDod,
  loadState,
  parseStatusChange,
  readAudit,
  readConfigDir,
  runHook,
  saveState,
  sessionFile,
  strictEnabled,
} from "../plugins/secondjudge/scripts/gate.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(repoRoot, "plugins", "secondjudge");
const gatePath = path.join(pluginRoot, "scripts", "gate.mjs");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sj-codex-gate-"));

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function envFor(name) {
  const home = path.join(tmpRoot, "homes", name);
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, SECONDJUDGE_GATE_HOME: home };
  delete env.SECONDJUDGE_GATE_STRICT;
  return env;
}

function makeProject(name) {
  const root = path.join(tmpRoot, "projects", name);
  fs.mkdirSync(path.join(root, "backlog", "tasks"), { recursive: true });
  fs.writeFileSync(path.join(root, "backlog", "config.yml"), "project_name: demo\nstatuses: [To Do, In Progress, Done]\n", "utf8");
  return root;
}

function writeTask(root, id, extra = "") {
  const file = path.join(root, "backlog", "tasks", id.toLowerCase() + " - demo-task.md");
  fs.writeFileSync(file, "---\nid: " + id + "\ntitle: demo\nstatus: In Progress\n---\n\nWork.\n" + extra, "utf8");
  return file;
}

function doneCommand(id) {
  return "backlog task edit " + id + " -s Done";
}

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out.sort();
}

test("plugin manifest, marketplace, hooks, and bundled skill are wired consistently", () => {
  const pkg = readJson(path.join(repoRoot, "package.json"));
  const plugin = readJson(path.join(pluginRoot, ".codex-plugin", "plugin.json"));
  const portable = readJson(path.join(pluginRoot, "plugin.json"));
  const hooks = readJson(path.join(pluginRoot, "hooks", "hooks.json"));
  const market = readJson(path.join(repoRoot, ".agents", "plugins", "marketplace.json"));

  assert.equal(plugin.name, "secondjudge");
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.hooks, "./hooks/hooks.json");
  assert.equal(plugin.skills, "./skills/");
  assert.equal("mcpServers" in plugin, false);
  assert.equal(fs.existsSync(path.join(pluginRoot, ".mcp.json")), false);
  assert.equal(pkg.files.includes("plugins"), true);

  assert.equal(portable.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  assert.equal(portable.name, plugin.name);
  assert.equal(portable.version, plugin.version);
  assert.equal(portable.description, plugin.description);
  assert.deepEqual(portable.author, plugin.author);
  assert.equal(portable.repository, plugin.repository);
  assert.equal(portable.license, plugin.license);
  assert.deepEqual(portable.keywords, plugin.keywords);
  assert.equal(portable.extensions["com.openai"].hooks, "./hooks/hooks.json");
  const portableInterface = portable.extensions["com.openai"].interface;
  assert.deepEqual(portableInterface, plugin.interface);
  assert.equal(portableInterface.shortDescription.length <= 30, true);
  assert.equal(portableInterface.category, "Developer Tools");
  assert.equal("interface" in portable, false);
  assert.equal("hooks" in portable, false);
  assert.equal("skills" in portable, false);
  assert.equal("mcpServers" in portable, false);

  assert.equal(market.name, "second-judge");
  const entry = market.plugins.find((item) => item.name === "secondjudge");
  assert.ok(entry);
  assert.deepEqual(entry.source, { source: "local", path: "./plugins/secondjudge" });
  assert.equal(entry.policy.installation, "AVAILABLE");
  assert.equal(entry.category, portableInterface.category);

  const expected = {
    PreToolUse: "pre-tool-use",
    PostToolUse: "post-tool-use",
    UserPromptSubmit: "user-prompt-submit",
    Stop: "stop",
  };
  for (const [event, mode] of Object.entries(expected)) {
    assert.ok(Array.isArray(hooks.hooks[event]), event + " hooks missing");
    const commands = hooks.hooks[event].flatMap((group) => group.hooks || []).map((hook) => hook.command || "");
    assert.equal(commands.some((command) => command.includes("scripts/gate.mjs") && command.includes(mode)), true, event + " command missing");
  }
  assert.match(hooks.hooks.PreToolUse[0].matcher, /Bash/);

  const rootSkill = path.join(repoRoot, "skills", "secondjudge");
  const pluginSkill = path.join(pluginRoot, "skills", "secondjudge");
  assert.deepEqual(walkFiles(pluginSkill), walkFiles(rootSkill));
  for (const rel of walkFiles(rootSkill)) {
    assert.deepEqual(fs.readFileSync(path.join(pluginSkill, rel)), fs.readFileSync(path.join(rootSkill, rel)), rel + " differs from canonical skill");
  }
});

test("helpers: config dir, status parsing, task lookup, receipt regex, DoD injection", () => {
  assert.deepEqual(parseStatusChange("backlog task edit JM-1 -s Done"), { status: "Done", ids: ["JM-1"] });
  assert.deepEqual(parseStatusChange('backlog task edit JM-1 --status="Done" JM-2 -s Done'), { status: "Done", ids: ["JM-1", "JM-2"] });
  assert.deepEqual(parseStatusChange("backlog task edit JM-82.1 -s Done"), { status: "Done", ids: ["JM-82.1"] });
  assert.equal(parseStatusChange("backlog task edit JM-1 -s 'In Progress'"), null);
  assert.equal(parseStatusChange("backlog task view JM-1"), null);
  assert.equal(RECEIPT_RE.test("🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — all claims verified."), true);
  assert.equal(RECEIPT_RE.test("🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)"), true);
  assert.equal(RECEIPT_RE.test("SecondJudge: secondjudge_gate | accepted | ok"), true);
  assert.equal(RECEIPT_RE.test("Second Judge: checked"), false);

  const root = makeProject("helpers");
  const task = writeTask(root, "JM-9");
  assert.equal(findTaskFile(root, "JM-9").file, task);
  assert.equal(findTaskFile(root, "jm-9").content.includes("Work."), true);
  assert.equal(findTaskFile(root, "JM-99"), null);

  const cfg = injectDod(root);
  assert.equal(cfg, path.join(root, "backlog", "config.yml"));
  const text = fs.readFileSync(cfg, "utf8");
  assert.match(text, /definition_of_done:/);
  assert.ok(text.includes(DOD_ITEM));
  assert.equal(injectDod(root), cfg);
  assert.equal((fs.readFileSync(cfg, "utf8").match(/definition_of_done:/g) || []).length, 1);

  const env = envFor("gate-home");
  assert.equal(gateHome(env), env.SECONDJUDGE_GATE_HOME);
  assert.equal(auditFile(env), path.join(env.SECONDJUDGE_GATE_HOME, "secondjudge-audit.jsonl"));
  assert.equal(sessionFile("a/b c", env).includes("a_b_c"), true);
});

test("helpers handle configured and nested Backlog directories plus input variants", () => {
  const env = envFor("configured-backlog");
  const root = path.join(tmpRoot, "projects", "configured-backlog");
  const backlogDir = path.join(root, "work", "backlog");
  const nestedTasks = path.join(backlogDir, "tasks", "nested");
  fs.mkdirSync(nestedTasks, { recursive: true });
  fs.writeFileSync(path.join(root, "backlog.config.yml"), 'backlog_directory: "work/backlog"\n', "utf8");
  const taskFile = path.join(nestedTasks, "JM-12 - nested-task.md");
  fs.writeFileSync(taskFile, "---\nid: JM-12\nstatus: In Progress\n---\n", "utf8");

  assert.equal(readConfigDir(root), "work/backlog");
  assert.equal(findTaskFile(root, "JM-12").file, taskFile);
  assert.equal(injectDod(root), path.join(root, "backlog.config.yml"));
  assert.match(fs.readFileSync(path.join(root, "backlog.config.yml"), "utf8"), /definition_of_done:/);

  assert.equal(commandFromInput(["backlog", "task", "edit", "JM-12", "-s", "Done"]), "backlog task edit JM-12 -s Done");
  assert.equal(commandFromInput({ commandLine: ["backlog", "task", "view", "JM-12"] }), "backlog task view JM-12");
  assert.equal(commandFromInput({ script: "backlog task edit JM-12 --status Done" }), "backlog task edit JM-12 --status Done");
  assert.equal(commandFromInput(null), "");
  assert.equal(strictEnabled({ SECONDJUDGE_GATE_STRICT: "true" }), true);
  assert.equal(strictEnabled({ SECONDJUDGE_GATE_STRICT: "0" }), false);
  assert.equal(runHook("unknown-mode", {}, env), null);
});

test("session state falls back safely, audit rotates at the size limit, and judge aliases match", () => {
  const env = envFor("state-audit");
  const root = makeProject("state-audit");
  const sid = "../shared/session";
  const file = sessionFile(sid, env);

  saveState(sid, { dirty: true, judgedSinceDirty: false, judgeCalls: 2, dirtyEvents: 3 }, env);
  assert.equal(path.dirname(file).endsWith(path.join("secondjudge-gate", "sessions")), true);
  assert.deepEqual(loadState(sid, env), { dirty: true, judgedSinceDirty: false, judgeCalls: 2, dirtyEvents: 3 });
  fs.writeFileSync(file, "{broken", "utf8");
  assert.deepEqual(loadState(sid, env), { dirty: false, judgedSinceDirty: false, judgeCalls: 0, dirtyEvents: 0 });

  runHook("post-tool-use", { session_id: "s-alias", cwd: root, tool_name: "functions.secondjudge_verify", tool_input: {} }, env);
  assert.equal(loadState("s-alias", env).judgeCalls, 1);

  const auditPath = auditFile(env);
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  fs.writeFileSync(auditPath, Buffer.alloc(5 * 1024 * 1024 + 1, "x"));
  runHook("stop", { session_id: "s-rotate", cwd: root, stop_hook_active: false }, env);
  assert.equal(fs.existsSync(auditPath + ".1"), true);
  assert.equal(fs.statSync(auditPath + ".1").size, 5 * 1024 * 1024 + 1);
  assert.equal(fs.statSync(auditPath).size > 0 && fs.statSync(auditPath).size < 500, true);
});

test("PreToolUse denies Backlog Done without an accepted receipt and allows it with one", () => {
  const env = envFor("pretool");
  const root = makeProject("pretool");
  writeTask(root, "JM-1");
  const payload = { session_id: "s-deny", cwd: root, tool_name: "functions.exec_command", tool_input: { command: doneCommand("JM-1") } };

  const denied = runHook("pre-tool-use", payload, env);
  assert.equal(denied.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /Second Judge gate blocked marking JM-1 Done/);
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /no accepted secondjudge_gate receipt/);
  const blocked = readAudit(env).at(-1);
  assert.equal(blocked.type, "blocked");
  assert.equal(blocked.task, "JM-1");
  assert.equal(blocked.sessionID, "s-deny");

  // Dotted subtask IDs must not collapse to their parent task ID.
  writeTask(root, "JM-82");
  writeTask(root, "JM-82.1");
  const subtaskDenied = runHook("pre-tool-use", {
    ...payload,
    session_id: "s-subtask-deny",
    tool_input: { command: doneCommand("JM-82.1") },
  }, env);
  assert.equal(subtaskDenied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(subtaskDenied.hookSpecificOutput.permissionDecisionReason, /blocked marking JM-82\.1 Done/);
  assert.equal(readAudit(env).at(-1).task, "JM-82.1");

  writeTask(root, "JM-82.2", "\n🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — verified.\n");
  assert.equal(runHook("pre-tool-use", {
    ...payload,
    tool_name: "Bash",
    tool_input: { command: doneCommand("JM-82.2") },
  }, env), null);

  writeTask(root, "JM-2", "\n🧑‍⚖️ Second Judge: ✅ Accepted — secondjudge_gate — verified.\n");
  assert.equal(runHook("pre-tool-use", { ...payload, tool_name: "Bash", tool_input: { command: doneCommand("JM-2") } }, env), null);
  writeTask(root, "JM-3", "\n🧑‍⚖️ Second Judge: ✅ Checked and approved — no action needed. (secondjudge_gate; 4/4 statements confirmed)\n");
  assert.equal(
    runHook("pre-tool-use", { ...payload, tool_name: "shell", tool_input: { command: "backlog task edit JM-3 --status Done" } }, env),
    null
  );

  writeTask(root, "JM-4");
  assert.equal(
    runHook("pre-tool-use", { ...payload, tool_name: "shell", tool_input: { command: "backlog task edit JM-4 -s 'In Progress'" } }, env),
    null
  );
  assert.equal(
    runHook("pre-tool-use", { ...payload, tool_name: "Write", tool_input: { command: doneCommand("JM-4") } }, env),
    null
  );
});

test("PostToolUse tracks dirty and judged state per session, injects DoD, and writes audit", () => {
  const env = envFor("posttool");
  const root = makeProject("posttool");

  assert.equal(
    runHook("post-tool-use", { session_id: "s-edit", cwd: root, tool_name: "functions.apply_patch", tool_input: { patch: "*** Begin Patch" } }, env),
    null
  );
  let state = loadState("s-edit", env);
  assert.equal(state.dirty, true);
  assert.equal(state.judgedSinceDirty, false);
  assert.equal(state.dirtyEvents, 1);

  let reminder = runHook("user-prompt-submit", { session_id: "s-edit", prompt: "continue" }, env);
  assert.equal(reminder.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(reminder.hookSpecificOutput.additionalContext, /\[Second Judge\]/);
  assert.match(reminder.hookSpecificOutput.additionalContext, /secondjudge_gate/);

  runHook("post-tool-use", { session_id: "s-edit", cwd: root, tool_name: "mcp__secondjudge__secondjudge_find", tool_input: {} }, env);
  state = loadState("s-edit", env);
  assert.equal(state.dirty, true);
  assert.equal(state.judgedSinceDirty, false);
  assert.equal(state.judgeCalls, 1);
  assert.equal(readAudit(env).at(-1).type, "judge_call");
  assert.equal(readAudit(env).at(-1).adjudicative, false);
  assert.equal(runHook("user-prompt-submit", { session_id: "s-edit", prompt: "still unjudged" }, env).hookSpecificOutput.hookEventName, "UserPromptSubmit");

  runHook("post-tool-use", { session_id: "s-edit", cwd: root, tool_name: "mcp__secondjudge__secondjudge_gate", tool_input: {} }, env);
  state = loadState("s-edit", env);
  assert.equal(state.dirty, true);
  assert.equal(state.judgedSinceDirty, true);
  assert.equal(state.judgeCalls, 2);
  assert.equal(readAudit(env).at(-1).type, "judge_call");
  assert.equal(readAudit(env).at(-1).adjudicative, true);
  assert.equal(runHook("user-prompt-submit", { session_id: "s-edit", prompt: "again" }, env), null);

  runHook("post-tool-use", { session_id: "s-edit", cwd: root, tool_name: "Write", tool_input: { path: "x" } }, env);
  state = loadState("s-edit", env);
  assert.equal(state.judgedSinceDirty, false);
  assert.equal(state.dirtyEvents, 2);
  assert.equal(runHook("user-prompt-submit", { session_id: "s-edit", prompt: "next" }, env).hookSpecificOutput.hookEventName, "UserPromptSubmit");

  assert.equal(runHook("user-prompt-submit", { session_id: "s-other", prompt: "next" }, env), null);
  assert.equal(runHook("post-tool-use", { session_id: "s-readonly", cwd: root, tool_name: "Bash", tool_input: { command: "git status" } }, env), null);
  assert.equal(fs.existsSync(sessionFile("s-readonly", env)), false);

  runHook("post-tool-use", { session_id: "s-bash", cwd: root, tool_name: "shell", tool_input: { command: "Set-Content -Path a.txt -Value x" } }, env);
  assert.equal(loadState("s-bash", env).dirty, true);

  runHook("post-tool-use", { session_id: "s-init", cwd: root, tool_name: "shell", tool_input: { command: "backlog init" } }, env);
  assert.match(fs.readFileSync(path.join(root, "backlog", "config.yml"), "utf8"), /definition_of_done:/);
  const dod = readAudit(env).filter((row) => row.type === "dod_injected");
  assert.equal(dod.length, 1);
  assert.equal(dod[0].file, path.join(root, "backlog", "config.yml"));
});

test("only gate, verify, and review clear the unjudged flag; utility Second Judge tools do not", () => {
  const allTools = [
    "secondjudge_audit",
    "secondjudge_classify",
    "secondjudge_compare",
    "secondjudge_decide",
    "secondjudge_extract",
    "secondjudge_find",
    "secondjudge_gate",
    "secondjudge_probability",
    "secondjudge_rerank",
    "secondjudge_review",
    "secondjudge_screen",
    "secondjudge_trajectory",
    "secondjudge_verify",
  ];
  const adjudicative = new Set(["secondjudge_gate", "secondjudge_verify", "secondjudge_review"]);
  for (const name of allTools) {
    // Codex tool events concatenate the MCP server namespace and tool name
    // with no separator: mcp__secondjudge + secondjudge_gate.
    for (const toolName of [name, "functions." + name, "mcp__secondjudge__" + name, "mcp__secondjudge" + name]) {
      const env = envFor("adjudication-" + toolName.replace(/[^A-Za-z0-9]/g, "-"));
      const root = makeProject("adjudication");
      const sid = "s-adjudication";
      runHook("post-tool-use", { session_id: sid, cwd: root, tool_name: "Edit", tool_input: { path: "x" } }, env);
      runHook("post-tool-use", { session_id: sid, cwd: root, tool_name: toolName, tool_input: {} }, env);
      const state = loadState(sid, env);
      assert.equal(state.judgeCalls, 1, toolName + " should count as Second Judge usage");
      assert.equal(state.judgedSinceDirty, adjudicative.has(name), toolName + " adjudication state");
      assert.equal(runHook("user-prompt-submit", { session_id: sid, prompt: "next" }, env) === null, adjudicative.has(name), toolName + " reminder");
    }
  }
});

test("Stop is advisory by default, blocks only in strict mode without stop_hook_active, and clears after a judge call", () => {
  const env = envFor("stop");
  const strictEnv = { ...env, SECONDJUDGE_GATE_STRICT: "1" };
  const root = makeProject("stop");

  runHook("post-tool-use", { session_id: "s-advisory", cwd: root, tool_name: "Edit", tool_input: { path: "x" } }, env);
  const advisory = runHook("stop", { session_id: "s-advisory", cwd: root, stop_hook_active: false }, env);
  assert.match(advisory.systemMessage, /\[Second Judge\]/);
  assert.equal("decision" in advisory, false);
  assert.equal(readAudit(env).at(-1).action, "advisory");

  runHook("post-tool-use", { session_id: "s-strict", cwd: root, tool_name: "Edit", tool_input: { path: "x" } }, strictEnv);
  const blocked = runHook("stop", { session_id: "s-strict", cwd: root, stop_hook_active: false }, strictEnv);
  assert.equal(blocked.decision, "block");
  assert.match(blocked.reason, /secondjudge_gate/);
  assert.equal(readAudit(strictEnv).at(-1).action, "block");

  const active = runHook("stop", { session_id: "s-strict", cwd: root, stop_hook_active: true }, strictEnv);
  assert.equal("decision" in active, false);
  assert.match(active.systemMessage, /\[Second Judge\]/);
  assert.equal(readAudit(strictEnv).at(-1).action, "advisory_stop_hook_active");

  runHook("post-tool-use", { session_id: "s-judged", cwd: root, tool_name: "Edit", tool_input: { path: "x" } }, strictEnv);
  runHook("post-tool-use", { session_id: "s-judged", cwd: root, tool_name: "secondjudge_verify", tool_input: {} }, strictEnv);
  assert.equal(runHook("stop", { session_id: "s-judged", cwd: root, stop_hook_active: false }, strictEnv), null);
  assert.equal(readAudit(strictEnv).at(-1).unjudged, false);
});

test("CLI reads hook payloads from stdin and fails open on malformed input", () => {
  const env = envFor("cli");
  const root = makeProject("cli");
  writeTask(root, "JM-7");
  const payload = {
    session_id: "s-cli",
    cwd: root,
    tool_name: "Bash",
    tool_input: { command: doneCommand("JM-7") },
  };
  const denied = spawnSync(process.execPath, [gatePath, "pre-tool-use"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
  assert.equal(denied.status, 0);
  assert.equal(denied.stderr, "");
  const out = JSON.parse(denied.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");

  const broken = spawnSync(process.execPath, [gatePath, "pre-tool-use"], {
    input: "{not json",
    encoding: "utf8",
    env,
  });
  assert.equal(broken.status, 0);
  assert.equal(broken.stdout, "");
  assert.equal(readAudit(env).at(-1).type, "error");

  for (const invalid of ["null", "[]"]) {
    const result = spawnSync(process.execPath, [gatePath, "pre-tool-use"], {
      input: invalid,
      encoding: "utf8",
      env,
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(readAudit(env).at(-1).message, "invalid hook payload");
  }

  const unsupported = spawnSync(process.execPath, [gatePath, "not-a-mode"], {
    input: "{}",
    encoding: "utf8",
    env,
  });
  assert.equal(unsupported.status, 0);
  assert.equal(unsupported.stdout, "");
  assert.equal(unsupported.stderr, "");
});
