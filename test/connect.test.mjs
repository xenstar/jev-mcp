import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addCodexEnvVars, runConnectCodex } from "../dist/connect.js";

const NODE = "C:\\Program Files\\nodejs\\node.exe";
const ENTRY = "C:\\Users\\A\\AppData\\Roaming\\npm\\node_modules\\secondjudge-mcp\\dist\\index.js";

function makeCodexRunner(state, configPath, calls) {
  return (command, args) => {
    calls.push({ command, args });
    if (command === "powershell.exe" || command === "pwsh") return { status: 0, stdout: "installed\n", stderr: "" };
    if (command !== "codex") return { status: 127, stdout: "", stderr: "unexpected command" };
    if (args[0] === "mcp" && args[1] === "list") {
      return { status: 0, stdout: JSON.stringify([...state.servers.values()]), stderr: "" };
    }
    if (args[0] === "mcp" && args[1] === "remove") {
      if (!state.servers.delete(args[2])) return { status: 1, stdout: "", stderr: "not found" };
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "mcp" && args[1] === "add") {
      const name = args[2];
      if (state.servers.has(name)) return { status: 1, stdout: "", stderr: "already exists" };
      const urlAt = args.indexOf("--url");
      if (urlAt >= 0) {
        state.servers.set(name, { name, transport: { type: "streamable_http", url: args[urlAt + 1] } });
        return { status: 0, stdout: "", stderr: "" };
      }
      const separator = args.indexOf("--");
      const env = {};
      for (let i = 3; i < separator; i++) {
        if (args[i] === "--env") {
          const [key, ...value] = args[++i].split("=");
          env[key] = value.join("=");
        }
      }
      const launch = args.slice(separator + 1);
      state.servers.set(name, {
        name,
        transport: { type: "stdio", command: launch[0], args: launch.slice(1), env, env_vars: [] },
      });
      writeFileSync(
        configPath,
        [
          `[mcp_servers.${name}]`,
          `command = ${JSON.stringify(launch[0])}`,
          `args = [${launch.slice(1).map((value) => JSON.stringify(value)).join(", ")}]`,
          "",
          `[mcp_servers.${name}.env]`,
          ...Object.entries(env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`),
          "",
        ].join("\n"),
      );
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unsupported codex command" };
  };
}

function setup(initial = []) {
  const dir = mkdtempSync(join(tmpdir(), "sj-connect-"));
  const configPath = join(dir, "config.toml");
  const state = { servers: new Map(initial.map((server) => [server.name, server])) };
  mkdirSync(join(dir, "unused"));
  return { dir, configPath, state };
}

test("connect codex adds one absolute stdio entry, forwards env names, and is idempotent", async () => {
  const { dir, configPath, state } = setup();
  try {
    const firstCalls = [];
    const first = [];
    const code = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      platform: "win32",
      env: { OPENROUTER_API_KEY: "test-only" },
      runner: makeCodexRunner(state, configPath, firstCalls),
      writeStdout: (text) => first.push(text),
      writeStderr: () => {},
    });
    assert.equal(code, 0);
    assert.equal(state.servers.size, 1);
    const installed = state.servers.get("secondjudge");
    assert.equal(installed.transport.command, NODE);
    assert.deepEqual(installed.transport.args, [ENTRY, "stdio"]);
    assert.equal(firstCalls.filter((call) => call.args?.[1] === "add").length, 1);
    const config = readFileSync(configPath, "utf8");
    assert.match(config, /env_vars = \["OPENROUTER_API_KEY"\]/);
    assert.match(config, /SECONDJUDGE_PROVIDER = "openrouter"/);
    assert.match(first.join(""), /^Connected: Codex -> secondjudge \(stdio\)/);

    const secondCalls = [];
    const second = [];
    const again = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      platform: "win32",
      env: { OPENROUTER_API_KEY: "test-only" },
      runner: makeCodexRunner(state, configPath, secondCalls),
      writeStdout: (text) => second.push(text),
      writeStderr: () => {},
    });
    assert.equal(again, 0);
    assert.equal(secondCalls.some((call) => ["add", "remove"].includes(call.args?.[1])), false);
    assert.match(second.join(""), /^Already connected: Codex -> secondjudge \(stdio\)/);
    assert.match(second.join(""), /changes: none/);
    assert.equal((readFileSync(configPath, "utf8").match(/env_vars =/g) ?? []).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex replaces a stale npx entry, keeps provider choice, and removes only proven legacy aliases", async () => {
  const initial = [
    {
      name: "secondjudge",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "secondjudge-mcp"],
        env: { SECONDJUDGE_PROVIDER: "openrouter", SECONDJUDGE_MCP_MODEL: "custom/model" },
      },
    },
    { name: "jev", transport: { type: "stdio", command: "npx", args: ["-y", "@jkudish/jev-mcp"] } },
    { name: "jev-notes", transport: { type: "stdio", command: "notes", args: ["jev"] } },
  ];
  const { dir, configPath, state } = setup(initial);
  try {
    const calls = [];
    const code = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      platform: "win32",
      env: {},
      runner: makeCodexRunner(state, configPath, calls),
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(code, 0);
    assert.deepEqual([...state.servers.keys()].sort(), ["jev-notes", "secondjudge"]);
    assert.equal(state.servers.get("secondjudge").transport.command, NODE);
    assert.equal(state.servers.get("secondjudge").transport.env.SECONDJUDGE_MCP_MODEL, "custom/model");
    assert.deepEqual(
      calls.filter((call) => call.args?.[1] === "remove").map((call) => call.args[2]).sort(),
      ["jev", "secondjudge"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex applies explicit provider and model overrides to a canonical stdio entry", async () => {
  const initial = [{
    name: "secondjudge",
    transport: {
      type: "stdio",
      command: NODE,
      args: [ENTRY, "stdio"],
      env: { SECONDJUDGE_PROVIDER: "openrouter", SECONDJUDGE_MCP_MODEL: "custom/model" },
      env_vars: ["OPENROUTER_API_KEY"],
    },
  }];
  const { dir, configPath, state } = setup(initial);
  try {
    writeFileSync(
      configPath,
      [
        "[mcp_servers.secondjudge]",
        'env_vars = ["OPENROUTER_API_KEY"]',
        `command = ${JSON.stringify(NODE)}`,
        `args = [${JSON.stringify(ENTRY)}, "stdio"]`,
        "",
        "[mcp_servers.secondjudge.env]",
        'SECONDJUDGE_PROVIDER = "openrouter"',
        'SECONDJUDGE_MCP_MODEL = "custom/model"',
        "",
      ].join("\n"),
    );
    const calls = [];
    const code = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      provider: "typesafe",
      model: "typesafe/jev-1.16",
      platform: "win32",
      env: {},
      runner: makeCodexRunner(state, configPath, calls),
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(code, 0);
    assert.equal(state.servers.get("secondjudge").transport.env.SECONDJUDGE_PROVIDER, "typesafe");
    assert.equal(state.servers.get("secondjudge").transport.env.SECONDJUDGE_MCP_MODEL, "typesafe/jev-1.16");
    assert.deepEqual(
      calls.filter((call) => call.args?.[1] === "remove").map((call) => call.args[2]),
      ["secondjudge"],
    );
    assert.equal(calls.filter((call) => call.args?.[1] === "add").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex forwards required endpoint and local port names without embedding values", async () => {
  const { dir, configPath, state } = setup();
  try {
    const calls = [];
    const custom = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      provider: "openai-decisions",
      model: "gpt-6-luna",
      platform: "win32",
      env: { SECONDJUDGE_API_KEY: "test-secret", SECONDJUDGE_API_BASE_URL: "https://example.invalid/decisions" },
      runner: makeCodexRunner(state, configPath, calls),
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(custom, 0);
    const customConfig = readFileSync(configPath, "utf8");
    assert.match(customConfig, /env_vars = \["SECONDJUDGE_API_KEY", "SECONDJUDGE_API_BASE_URL"\]/);
    assert.doesNotMatch(customConfig, /test-secret|example\.invalid/);

    const localCalls = [];
    const local = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      provider: "local",
      platform: "win32",
      env: { SECONDJUDGE_LOCAL_PORT: "8123" },
      runner: makeCodexRunner(state, configPath, localCalls),
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(local, 0);
    const localConfig = readFileSync(configPath, "utf8");
    assert.match(localConfig, /env_vars = \["SECONDJUDGE_LOCAL_PORT"\]/);
    assert.doesNotMatch(localConfig, /OPENROUTER_API_KEY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex refuses to overwrite an unrecognized secondjudge entry", async () => {
  const original = { name: "secondjudge", transport: { type: "stdio", command: "other-server", args: [] } };
  const { dir, configPath, state } = setup([original]);
  try {
    const before = `[mcp_servers.secondjudge]\ncommand = "other-server"\n`;
    writeFileSync(configPath, before);
    const calls = [];
    const stderr = [];
    const code = await runConnectCodex({
      configPath,
      nodePath: NODE,
      entryPath: ENTRY,
      platform: "win32",
      env: {},
      runner: makeCodexRunner(state, configPath, calls),
      writeStdout: () => {},
      writeStderr: (text) => stderr.push(text),
    });
    assert.equal(code, 1);
    assert.match(stderr.join(""), /unrecognized MCP entry named `secondjudge`/);
    assert.equal(calls.some((call) => ["add", "remove"].includes(call.args?.[1])), false);
    assert.equal(readFileSync(configPath, "utf8"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex HTTP is explicit Windows-only and delegates to the packaged installer", async () => {
  const { dir, configPath, state } = setup();
  try {
    const calls = [];
    const packageRoot = join(dir, "package");
    mkdirSync(join(packageRoot, "scripts", "windows"), { recursive: true });
    writeFileSync(join(packageRoot, "scripts", "windows", "install-http-autostart.ps1"), "# fixture\n");
    const code = await runConnectCodex({
      transport: "http",
      start: true,
      configPath,
      packageRoot,
      nodePath: NODE,
      entryPath: ENTRY,
      platform: "win32",
      env: {},
      runner: makeCodexRunner(state, configPath, calls),
      writeStdout: () => {},
      writeStderr: () => {},
    });
    assert.equal(code, 0);
    const installerCall = calls.find((call) => call.command === "powershell.exe");
    assert.ok(installerCall);
    assert.ok(installerCall.args.includes("-StartNow"));
    assert.ok(installerCall.args.includes(join(packageRoot, "scripts", "windows", "install-http-autostart.ps1")));
    assert.ok(installerCall.args.includes("openrouter"));
    assert.ok(installerCall.args.includes("jev-1.16.0"));
    assert.deepEqual(state.servers.get("secondjudge").transport, {
      type: "streamable_http",
      url: "http://127.0.0.1:8080/mcp",
    });

    const denied = await runConnectCodex({
      transport: "http",
      platform: "linux",
      runner: () => assert.fail("no command"),
      writeStderr: () => {},
    });
    assert.equal(denied, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connect codex refuses an ephemeral npx entry path before inspecting Codex", async () => {
  const code = await runConnectCodex({
    entryPath: "C:\\Users\\A\\AppData\\Local\\npm-cache\\_npx\\abc123\\node_modules\\secondjudge-mcp\\dist\\index.js",
    runner: () => assert.fail("must not run"),
    writeStderr: () => {},
    platform: "win32",
  });
  assert.equal(code, 1);
});

test("Codex env_vars patcher preserves existing names, comments, and CRLF; rejects multiline arrays", () => {
  const source = [
    "# keep",
    "[mcp_servers.secondjudge]",
    'command = "node"',
    'env_vars = ["KEEP_ME"]',
    "",
    "[mcp_servers.other]",
    'env_vars = ["OTHER"]',
    "",
  ].join("\r\n");
  const updated = addCodexEnvVars(source, ["OPENROUTER_API_KEY"]);
  assert.equal(updated.ok, true);
  assert.equal(updated.changed, true);
  assert.match(updated.text, /# keep\r\n/);
  assert.match(updated.text, /env_vars = \["KEEP_ME", "OPENROUTER_API_KEY"\]\r\n/);
  assert.match(updated.text, /\[mcp_servers\.other\]\r\nenv_vars = \["OTHER"\]/);
  const stable = addCodexEnvVars(updated.text, ["OPENROUTER_API_KEY"]);
  assert.equal(stable.ok, true);
  assert.equal(stable.changed, false);
  const multiline = addCodexEnvVars('[mcp_servers.secondjudge]\nenv_vars = [\n  "A"\n]\n', ["B"]);
  assert.equal(multiline.ok, false);
});
