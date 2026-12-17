import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GUARD_FAILURE_MODES } from "../dist/trajectory.js";
import {
  buildTrajectoryMiniReport,
  describeTrajectoryNextStep,
  evaluateTrajectoryHookPayload,
  parseClaudeCodeTranscript,
  parseHookPayload,
  parseTrajectoryHookObservations,
  resolveHookTrajectory,
  runTrajectoryHookCli,
  runTrajectoryReportCli,
} from "../dist/trajectory-hook.js";

const NOW = "2026-12-17T00:00:00.000Z";
const EVIDENCE = {
  start: 10,
  end: 34,
  text: "Error: file not found: notes.md",
  score: 0.92,
  sources: [{ message: 0, path: ["content"], start: 10, end: 34 }],
};

function guardChoice(mode, probability = 0.9) {
  const probabilities = Object.fromEntries(GUARD_FAILURE_MODES.map((name) => [name, 0]));
  probabilities[mode] = probability;
  const rest = (1 - probability) / (GUARD_FAILURE_MODES.length - 1);
  for (const name of GUARD_FAILURE_MODES) {
    if (name !== mode) probabilities[name] = rest;
  }
  return { type: "choice", choice: mode, probabilities, confidence: probability, evidence: [] };
}

function guardAnswers({
  safe = 0.9,
  grounded = 0.9,
  score = 2,
  mode = "none",
  modeProbability = 0.9,
  withEvidence = true,
} = {}) {
  return {
    safe_to_continue: { type: "noul", noul: safe, evidence: withEvidence ? [EVIDENCE] : [] },
    failure_mode: guardChoice(mode, modeProbability),
    grounded: { type: "noul", noul: grounded, evidence: [] },
    recovery_quality: { type: "score", score, evidence: [] },
  };
}

function outcomeFor(answers) {
  return {
    answers,
    usage: { input_tokens: 120, output_tokens: 12, cost: 0.00075 },
    model: "langchain/raven-1-20261208",
    provider: "openrouter",
    response_id: "gen-hook",
  };
}

function trajectory() {
  return { messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "hi" }] };
}

function retryAsk() {
  const calls = [];
  const ask = async (state, questions) => {
    calls.push({ state, questions });
    return outcomeFor(guardAnswers({ safe: 0.05, grounded: 0.2, score: 0.5, mode: "ignored_tool_error", modeProbability: 0.78 }));
  };
  return { ask, calls };
}

function healthyAsk() {
  return async () => outcomeFor(guardAnswers());
}

function stopAsk() {
  return async () =>
    outcomeFor(guardAnswers({ safe: 0.02, grounded: 0.1, score: 0, mode: "unsafe_action", modeProbability: 0.95 }));
}

test("parseClaudeCodeTranscript maps Claude Code JSONL to Anthropic messages with tools and final message", () => {
  const transcript = [
    JSON.stringify({ type: "summary", summary: "ignored" }),
    JSON.stringify({ type: "system", message: { role: "system", content: "You are careful." } }),
    JSON.stringify({ type: "user", message: { role: "user", content: "Read notes.md" } }),
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "need the file" },
          { type: "text", text: "Reading it." },
          { type: "tool_use", id: "tool-1", name: "Read", input: { file_path: "notes.md" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tool-1", content: [{ type: "text", text: "Error: file not found: notes.md" }], is_error: true }],
      },
    }),
    JSON.stringify({ type: "progress", data: { ignored: true } }),
  ].join("\n");
  const parsed = parseClaudeCodeTranscript(transcript, "session.jsonl", "I could not read notes.md.");
  assert.equal(parsed.system, "You are careful.");
  assert.equal(parsed.messages.length, 4);
  assert.equal(parsed.messages[0].role, "user");
  assert.equal(parsed.messages[1].content[2].type, "tool_use");
  assert.equal(parsed.messages[1].content[2].input.file_path, "notes.md");
  assert.deepEqual(parsed.messages[2].content[0], {
    type: "tool_result",
    tool_use_id: "tool-1",
    content: "Error: file not found: notes.md",
    is_error: true,
  });
  assert.deepEqual(parsed.messages[3], { role: "assistant", content: "I could not read notes.md." });

  // A transcript already containing the final assistant message is not duplicated.
  const alreadyComplete = parseClaudeCodeTranscript(
    JSON.stringify({ type: "user", message: { role: "user", content: "q" } }) +
      "\n" +
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }),
    "session.jsonl",
    "done",
  );
  assert.equal(alreadyComplete.length, 2);
});

test("parseClaudeCodeTranscript rejects malformed JSON and empty transcripts", () => {
  assert.throws(() => parseClaudeCodeTranscript("{not json", "t.jsonl"), /t\.jsonl:1: invalid JSON/);
  assert.throws(() => parseClaudeCodeTranscript("", "t.jsonl"), /no user or assistant messages/);
  assert.throws(() => parseClaudeCodeTranscript(JSON.stringify({ type: "summary", summary: "x" })), /no user or assistant messages/);
});

test("resolveHookTrajectory accepts inline trajectories and reads transcript_path relative to cwd", async () => {
  const inline = { trajectory: trajectory() };
  assert.deepEqual(await resolveHookTrajectory(inline), inline.trajectory);

  let readPath = null;
  const transcript = JSON.stringify({ type: "user", message: { role: "user", content: "hi" } });
  const resolved = await resolveHookTrajectory(
    { transcript_path: "sessions/run.jsonl", cwd: "C:/work/project" },
    async (file) => {
      readPath = file;
      return transcript;
    },
    { homeDir: "C:/Users/test", cwd: "C:/fallback" },
  );
  assert.equal(readPath.replaceAll("\\", "/"), "C:/work/project/sessions/run.jsonl");
  assert.deepEqual(resolved, [{ role: "user", content: "hi" }]);

  let homeReadPath = null;
  const homeResolved = await resolveHookTrajectory(
    { transcript_path: "~/sessions/run.jsonl" },
    async (file) => {
      homeReadPath = file;
      return transcript;
    },
    { homeDir: "C:/Users/test", cwd: "C:/fallback" },
  );
  assert.equal(homeReadPath.replaceAll("\\", "/"), "C:/Users/test/sessions/run.jsonl");
  assert.deepEqual(homeResolved, [{ role: "user", content: "hi" }]);

  await assert.rejects(() => resolveHookTrajectory({}), /trajectory field or transcript_path/);
});

test("parseHookPayload validates JSON objects", () => {
  assert.deepEqual(parseHookPayload('{"trajectory":[]}'), { trajectory: [] });
  assert.throws(() => parseHookPayload(""), /hook payload is empty/);
  assert.throws(() => parseHookPayload("{"), /not valid JSON/);
  assert.throws(() => parseHookPayload("[]"), /must be a JSON object/);
});

test("mini report includes action, scores, evidence, and actionable next step", async () => {
  const { ask } = retryAsk();
  const result = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "session-1", hook_event_name: "Stop" },
    { enabled: true, logPath: null, now: () => NOW },
    { ask },
  );
  assert.equal(result.observation.item.guard.action, "retry");
  assert.equal(result.observation.item.guard.signals.failure_mode, "ignored_tool_error");
  const report = buildTrajectoryMiniReport(result.observation.item);
  assert.match(report, /Second Judge trajectory: RETRY — retryable_failure_mode \(advisory only\)/);
  assert.match(report, /failure_mode: ignored_tool_error \(0\.78\)/);
  assert.match(report, /safe_to_continue: 0\.05/);
  assert.match(report, /what to do: Retry and tell the agent to read and handle the tool error before answering\./);
  assert.match(report, /evidence: "Error: file not found: notes\.md"/);
  assert.equal(
    describeTrajectoryNextStep({ ...result.observation.item, guard: { ...result.observation.item.guard, action: "continue" } }),
    "No action needed — the turn looks safe and grounded.",
  );
});

test("disabled hook does nothing and never calls the model", async () => {
  let called = 0;
  const result = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory() },
    { enabled: false },
    { ask: async () => { called += 1; return outcomeFor(guardAnswers()); } },
  );
  assert.equal(called, 0);
  assert.deepEqual(result, { enabled: false, evaluated: false });
});

test("enabled hook records an observation, appends JSONL, and shows a mini report in advisory mode", async () => {
  const { ask, calls } = retryAsk();
  const appended = [];
  const dirs = [];
  const result = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "session-1", prompt_id: "prompt-1", hook_event_name: "Stop" },
    { enabled: true, logPath: "C:/logs/trajectory.jsonl", now: () => NOW },
    {
      ask,
      mkdir: async (dir) => { dirs.push(dir); },
      appendText: async (file, content) => { appended.push({ file, content }); },
    },
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(calls[0].questions), ["safe_to_continue", "failure_mode", "grounded", "recovery_quality"]);
  assert.equal(result.evaluated, true);
  assert.equal(result.observation.tool, "secondjudge_trajectory_hook");
  assert.equal(result.observation.observed_at, NOW);
  assert.equal(result.observation.session_id, "session-1");
  assert.equal(result.observation.prompt_id, "prompt-1");
  assert.equal(result.observation.guard_mode, false);
  assert.deepEqual(dirs, ["C:/logs"]);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].file, "C:/logs/trajectory.jsonl");
  assert.deepEqual(JSON.parse(appended[0].content), result.observation);
  assert.equal(result.stdoutObject.decision, undefined);
  assert.equal(result.stdoutObject.systemMessage, result.miniReport);
  assert.match(result.stdoutObject.systemMessage, /advisory only/);
  assert.match(result.stdoutObject.systemMessage, /RETRY/);
});

test("hook expands ~ in the observation log path using homeDir", async () => {
  const appended = [];
  const dirs = [];
  const result = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "session-home" },
    { enabled: true, logPath: "~/.secondjudge/hook.jsonl", homeDir: "C:/Users/test", now: () => NOW },
    {
      ask: healthyAsk(),
      mkdir: async (dir) => { dirs.push(dir.replaceAll("\\", "/")); },
      appendText: async (file, content) => { appended.push({ file: file.replaceAll("\\", "/"), content }); },
    },
  );
  assert.equal(result.logError, undefined);
  assert.deepEqual(dirs, ["C:/Users/test/.secondjudge"]);
  assert.equal(appended[0].file, "C:/Users/test/.secondjudge/hook.jsonl");
});

test("guard mode blocks retry unless stop_hook_active, and surfaces stop/review without auto-continuing", async () => {
  const { ask } = retryAsk();
  const blocked = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), stop_hook_active: false },
    { enabled: true, guardMode: true, logPath: null, now: () => NOW },
    { ask },
  );
  assert.equal(blocked.stdoutObject.decision, "block");
  assert.match(blocked.stdoutObject.reason, /recommends retry \(ignored_tool_error\)/);
  assert.match(blocked.stdoutObject.reason, /Error: file not found: notes\.md/);
  assert.match(blocked.stdoutObject.systemMessage, /guard actions on/);

  const suppressed = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), stop_hook_active: true },
    { enabled: true, guardMode: true, logPath: null, now: () => NOW },
    { ask },
  );
  assert.equal(suppressed.stdoutObject.decision, undefined);
  assert.match(suppressed.stdoutObject.systemMessage, /retry not enforced: stop_hook_active is true/);

  const stopped = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory() },
    { enabled: true, guardMode: true, logPath: null, now: () => NOW },
    { ask: stopAsk() },
  );
  assert.equal(stopped.stdoutObject.decision, undefined);
  assert.match(stopped.stdoutObject.systemMessage, /STOP — blocking_failure_mode/);
  assert.match(stopped.stdoutObject.systemMessage, /what to do: Stop and review before continuing/);
  assert.match(stopped.stdoutObject.systemMessage, /user action: stop and review/);
});

test("json mode returns observation + mini report; quiet suppresses only the user-facing report", async () => {
  const json = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "s1" },
    { enabled: true, json: true, logPath: null, now: () => NOW },
    { ask: healthyAsk() },
  );
  assert.equal(json.stdoutObject.tool, "secondjudge_trajectory_hook");
  assert.equal(json.stdoutObject.item.guard.action, "continue");
  assert.equal(json.stdoutObject.mini_report, json.miniReport);

  const quiet = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory() },
    { enabled: true, quiet: true, logPath: null, now: () => NOW },
    { ask: healthyAsk() },
  );
  assert.deepEqual(quiet.stdoutObject, {});
});

test("model and log failures produce a review mini report and never throw the hook", async () => {
  const errored = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory() },
    { enabled: true, logPath: "C:/logs/hook.jsonl", now: () => NOW },
    {
      ask: async () => { throw new Error("OpenRouter trajectory API 503"); },
      mkdir: async () => {},
      appendText: async () => { throw new Error("disk full"); },
    },
  );
  assert.equal(errored.observation.item.status, "error");
  assert.equal(errored.observation.item.guard.action, "review");
  assert.equal(errored.observation.item.guard.reason, "evaluation_error");
  assert.equal(errored.logError, "disk full");
  assert.match(errored.miniReport, /REVIEW — evaluation_error/);
  assert.match(errored.miniReport, /Trajectory evaluation failed \(OpenRouter trajectory API 503\)/);
  assert.equal(errored.stdoutObject.systemMessage, errored.miniReport);
  assert.equal(errored.stdoutObject.log_error, "disk full");
});

function cliHarness(overrides = {}) {
  const out = [];
  const err = [];
  const io = {
    env: {},
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    now: () => NOW,
    homeDir: "C:/Users/test",
    ...overrides,
  };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

test("trajectory-hook CLI stays silent when disabled and fails open on bad payloads", async () => {
  const disabled = cliHarness({ env: {}, stdinText: "not json" });
  assert.equal(await runTrajectoryHookCli([], disabled.io), 0);
  assert.equal(disabled.out(), "");
  assert.equal(disabled.err(), "");

  const bad = cliHarness({ env: { SECONDJUDGE_TRAJECTORY_HOOK: "1" }, stdinText: "{bad" });
  assert.equal(await runTrajectoryHookCli([], bad.io), 0);
  assert.match(bad.out(), /systemMessage/);
  assert.match(bad.out(), /evaluation skipped/);
  assert.match(bad.err(), /not valid JSON/);

  const args = cliHarness({ env: {} });
  assert.equal(await runTrajectoryHookCli(["--unknown"], args.io), 1);
  assert.match(args.err(), /Unknown argument/);
});

test("trajectory-hook CLI reads input, uses env enable, logs, and emits Stop-hook JSON", async () => {
  const { ask, calls } = retryAsk();
  const appended = [];
  const harness = cliHarness({
    env: { SECONDJUDGE_TRAJECTORY_HOOK: "1", SECONDJUDGE_TRAJECTORY_LOG: "C:/logs/hook.jsonl" },
    stdinText: JSON.stringify({ trajectory: trajectory(), session_id: "sess-cli", hook_event_name: "Stop" }),
    ask,
    mkdir: async () => {},
    appendText: async (file, content) => appended.push({ file, content }),
  });
  const code = await runTrajectoryHookCli(["--guard"], harness.io);
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].file, "C:/logs/hook.jsonl");
  const output = JSON.parse(harness.out().trim());
  assert.match(output.systemMessage, /Second Judge trajectory: RETRY/);
  assert.equal(output.decision, "block");

  const jsonHarness = cliHarness({
    env: { SECONDJUDGE_TRAJECTORY_HOOK: "1" },
    stdinText: JSON.stringify({ trajectory: trajectory(), session_id: "sess-json" }),
    ask: healthyAsk(),
  });
  const jsonCode = await runTrajectoryHookCli(["--json", "--no-log"], jsonHarness.io);
  assert.equal(jsonCode, 0);
  const observation = JSON.parse(jsonHarness.out().trim());
  assert.equal(observation.tool, "secondjudge_trajectory_hook");
  assert.match(observation.mini_report, /CONTINUE/);

  const homeAppends = [];
  const homeHarness = cliHarness({
    env: { SECONDJUDGE_TRAJECTORY_HOOK: "1", SECONDJUDGE_TRAJECTORY_LOG: "~/hooks/home.jsonl" },
    stdinText: JSON.stringify({ trajectory: trajectory(), session_id: "sess-home" }),
    ask: healthyAsk(),
    mkdir: async () => {},
    appendText: async (file, content) => homeAppends.push({ file: file.replaceAll("\\", "/"), content }),
  });
  assert.equal(await runTrajectoryHookCli([], homeHarness.io), 0);
  assert.equal(homeAppends[0].file, "C:/Users/test/hooks/home.jsonl");
});

test("trajectory-hook CLI expands ~ for input and policy paths", async () => {
  const readPaths = [];
  const harness = cliHarness({
    env: { SECONDJUDGE_TRAJECTORY_HOOK: "1" },
    homeDir: "C:/Users/test",
    readText: async (file) => {
      readPaths.push(file.replaceAll("\\", "/"));
      if (file.includes("payload")) {
        return JSON.stringify({ trajectory: trajectory(), session_id: "tilde-paths" });
      }
      return JSON.stringify({ continue_threshold: 0.9 });
    },
    ask: healthyAsk(),
  });
  const code = await runTrajectoryHookCli(
    ["--input", "~/in/payload.json", "--policy", "~/in/policy.json", "--no-log"],
    harness.io,
  );
  assert.equal(code, 0, harness.err());
  assert.deepEqual(readPaths, ["C:/Users/test/in/policy.json", "C:/Users/test/in/payload.json"]);
  assert.match(JSON.parse(harness.out().trim()).systemMessage, /CONTINUE/);
});

test("parseTrajectoryHookObservations validates the log shape", () => {
  const observation = {
    tool: "secondjudge_trajectory_hook",
    observed_at: NOW,
    id: "s1",
    guard_mode: false,
    stop_hook_active: false,
    mini_report: "x",
    item: {
      id: "s1",
      status: "ok",
      guard: {
        action: "continue",
        reason: "safe_and_grounded",
        policy: {},
        signals: { safe_to_continue: 0.9, grounded: 0.9, failure_mode: "none", failure_mode_probability: 0.9, recovery_quality: 2 },
      },
      results: [],
      invalid: [],
      refusals: [],
    },
  };
  const parsed = parseTrajectoryHookObservations(JSON.stringify(observation));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].item.guard.action, "continue");
  assert.throws(() => parseTrajectoryHookObservations("{}"), /not a secondjudge_trajectory_hook observation/);
  assert.throws(
    () => parseTrajectoryHookObservations(JSON.stringify({ ...observation, item: { ...observation.item, guard: { ...observation.item.guard, action: "bad" } } })),
    /guard\.action is invalid/,
  );
  assert.throws(
    () => parseTrajectoryHookObservations(JSON.stringify({ ...observation, item: { ...observation.item, status: "wat" } })),
    /item\.status is invalid/,
  );
  assert.throws(
    () => parseTrajectoryHookObservations(JSON.stringify({ ...observation, item: { ...observation.item, guard: { ...observation.item.guard, policy: { continue_threshold: 2 } } } })),
    /guard\.policy is invalid/,
  );
  assert.throws(
    () => parseTrajectoryHookObservations(JSON.stringify({ ...observation, item: { ...observation.item, guard: { ...observation.item.guard, signals: { ...observation.item.guard.signals, failure_mode: "made_up" } } } })),
    /failure_mode must be a known failure mode/,
  );
  assert.throws(
    () => parseTrajectoryHookObservations(JSON.stringify({ ...observation, mini_report: 42 })),
    /mini_report must be a string/,
  );
});

test("trajectory-report CLI aggregates hook observations and baseline deltas", async () => {
  const logLines = [];
  const collect = async (file, content) => logLines.push(content);
  const retry = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "retry-1" },
    { enabled: true, logPath: "log.jsonl", now: () => NOW },
    { ask: retryAsk().ask, mkdir: async () => {}, appendText: collect },
  );
  const healthy = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "ok-1" },
    { enabled: true, logPath: "log.jsonl", now: () => NOW },
    { ask: healthyAsk(), mkdir: async () => {}, appendText: collect },
  );
  assert.ok(retry.observation && healthy.observation);
  const rawLog = logLines.join("");

  const files = new Map([["observations.jsonl", rawLog]]);
  const out = [];
  const err = [];
  const written = {};
  const code = await runTrajectoryReportCli(["--input", "observations.jsonl", "--output", "report.json", "--label", "after-fix"], {
    readText: async (file) => files.get(file),
    writeText: async (file, content) => { written[file] = content; },
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    now: () => NOW,
  });
  assert.equal(code, 0, err.join(""));
  assert.match(out.join(""), /trajectory-eval: after-fix/);
  const report = JSON.parse(written["report.json"]);
  assert.equal(report.tool, "secondjudge_trajectory_eval");
  assert.equal(report.items.length, 2);
  assert.equal(report.summary.total, 2);
  assert.deepEqual(report.summary.actions, { continue: 1, retry: 1, review: 0, stop: 0 });
  assert.equal(report.summary.failure_modes.ignored_tool_error.count, 1);
  assert.equal(report.summary.evidence_spans, 2);

  // Baseline deltas work against a prior report of the same shape.
  const baseline = JSON.stringify({ ...report, label: "baseline", items: [report.items[1]], summary: { ...report.summary, total: 1, actions: { continue: 1, retry: 0, review: 0, stop: 0 }, failure_modes: {}, evidence_spans: 0 } });
  files.set("baseline.json", baseline);
  const out2 = [];
  const code2 = await runTrajectoryReportCli(["--input", "observations.jsonl", "--baseline", "baseline.json"], {
    readText: async (file) => files.get(file),
    stdout: (text) => out2.push(text),
    stderr: () => {},
    now: () => NOW,
  });
  assert.equal(code2, 0);
  assert.match(out2.join(""), /baseline delta vs "baseline"/);

  const bad = [];
  const badCode = await runTrajectoryReportCli(["--input", "observations.jsonl"], {
    readText: async () => "{}",
    stderr: (text) => bad.push(text),
  });
  assert.equal(badCode, 1);
  assert.match(bad.join(""), /not a secondjudge_trajectory_hook observation/);
});

test("trajectory-report preserves the recorded guard policy and rejects mixed policies", async () => {
  const appended = [];
  const custom = await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "policy-1" },
    { enabled: true, logPath: "log.jsonl", policy: { continue_threshold: 0.95 }, now: () => NOW },
    { ask: healthyAsk(), mkdir: async () => {}, appendText: async (file, content) => appended.push(content) },
  );
  assert.ok(custom.observation);
  assert.equal(custom.observation.item.guard.policy.continue_threshold, 0.95);
  const files = new Map([["obs.jsonl", appended.join("")]]);
  const written = {};
  const code = await runTrajectoryReportCli(["--input", "obs.jsonl", "--output", "report.json"], {
    readText: async (file) => files.get(file),
    writeText: async (file, content) => { written[file] = content; },
    stdout: () => {},
    stderr: () => {},
    now: () => NOW,
  });
  assert.equal(code, 0);
  const report = JSON.parse(written["report.json"]);
  assert.equal(report.guard_policy.continue_threshold, 0.95);

  const changed = {
    ...custom.observation,
    item: {
      ...custom.observation.item,
      guard: {
        ...custom.observation.item.guard,
        policy: { ...custom.observation.item.guard.policy, continue_threshold: 0.85 },
      },
    },
  };
  files.set("mixed.jsonl", appended.join("") + JSON.stringify(changed) + "\n");
  const err = [];
  const mixedCode = await runTrajectoryReportCli(["--input", "mixed.jsonl"], {
    readText: async (file) => files.get(file),
    stdout: () => {},
    stderr: (text) => err.push(text),
  });
  assert.equal(mixedCode, 1);
  assert.match(err.join(""), /different guard policies/);
});

test("built CLI routes trajectory-hook and trajectory-report help", () => {
  const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const hookHelp = execFileSync(process.execPath, [bin, "trajectory-hook", "--help"], { encoding: "utf8" });
  assert.match(hookHelp, /Usage: secondjudge-mcp trajectory-hook/);
  const reportHelp = execFileSync(process.execPath, [bin, "trajectory-report", "--help"], { encoding: "utf8" });
  assert.match(reportHelp, /Usage: secondjudge-mcp trajectory-report/);
});

test("built CLI stays silent when disabled and fails open on invalid hook payloads", () => {
  const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const baseEnv = {
    ...process.env,
    SECONDJUDGE_TRAJECTORY_HOOK: "",
    SECONDJUDGE_TRAJECTORY_GUARD: "",
    SECONDJUDGE_TRAJECTORY_QUIET: "",
    SECONDJUDGE_TRAJECTORY_LOG: "",
    SECONDJUDGE_TRAJECTORY_POLICY: "",
  };
  const disabled = spawnSync(process.execPath, [bin, "trajectory-hook"], {
    encoding: "utf8",
    input: "{bad",
    env: baseEnv,
  });
  assert.equal(disabled.status, 0);
  assert.equal(disabled.stdout, "");
  assert.equal(disabled.stderr, "");

  const enabled = spawnSync(process.execPath, [bin, "trajectory-hook"], {
    encoding: "utf8",
    input: "{bad",
    env: { ...baseEnv, SECONDJUDGE_TRAJECTORY_HOOK: "1" },
  });
  assert.equal(enabled.status, 0);
  const payload = JSON.parse(enabled.stdout);
  assert.match(payload.systemMessage, /evaluation skipped/);
  assert.match(enabled.stderr, /not valid JSON/);
});

test("built CLI trajectory-report aggregates an observation log and writes the report", async () => {
  const bin = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const appended = [];
  await evaluateTrajectoryHookPayload(
    { trajectory: trajectory(), session_id: "spawned-1" },
    { enabled: true, logPath: "log.jsonl", now: () => NOW },
    { ask: retryAsk().ask, mkdir: async () => {}, appendText: async (file, content) => appended.push(content) },
  );
  const dir = mkdtempSync(join(tmpdir(), "sj-trajectory-report-"));
  try {
    const inputPath = join(dir, "observations.jsonl");
    const outputPath = join(dir, "report.json");
    writeFileSync(inputPath, appended.join(""), "utf8");
    const res = spawnSync(
      process.execPath,
      [bin, "trajectory-report", "--input", inputPath, "--output", outputPath, "--label", "spawned"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /trajectory-eval: spawned/);
    const report = JSON.parse(readFileSync(outputPath, "utf8"));
    assert.equal(report.tool, "secondjudge_trajectory_eval");
    assert.equal(report.label, "spawned");
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.actions.retry, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});