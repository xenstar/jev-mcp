// Repeatable performance benchmark for Second Judge.
//
// Local suites need no API key: they use a loopback mock decision endpoint to
// isolate MCP transport, validation, translation, and concurrency overhead.
// The optional --live suite calls OpenRouter with the configured key to
// measure end-to-end provider latency, token usage, and estimated cost.
//
// Usage:
//   npm run bench                 # local suites, JSON to bench/results/latest.json
//   npm run bench -- --live       # local + live OpenRouter suites
//   node bench/run.mjs --help
import { performance } from "node:perf_hooks";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "dist", "index.js");
const resultsDir = path.join(root, "bench", "results");

function parseArgs(argv) {
  const out = { live: false, samples: 60, out: path.join(resultsDir, "latest.json") };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node bench/run.mjs [--live] [--samples N] [--out FILE]");
      process.exit(0);
    } else if (arg === "--live") out.live = true;
    else if (arg === "--samples") out.samples = Math.max(1, Number(argv[++i]) || out.samples);
    else if (arg === "--out") out.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const inheritedTlsEnv = Object.fromEntries(
  ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]]),
);
const baseChildEnv = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", ...inheritedTlsEnv };

// ── Statistics ──────────────────────────────────────────────────────────────
function quantile(sorted, p) {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function summarize(samples) {
  const clean = samples.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) return { count: 0 };
  const sum = clean.reduce((a, b) => a + b, 0);
  return {
    count: clean.length,
    min_ms: round(clean[0]),
    mean_ms: round(sum / clean.length),
    p50_ms: round(quantile(clean, 0.5)),
    p90_ms: round(quantile(clean, 0.9)),
    p99_ms: round(quantile(clean, 0.99)),
    max_ms: round(clean.at(-1)),
  };
}

function round(v, digits = 3) {
  return Number.isFinite(v) ? Number(v.toFixed(digits)) : null;
}

// ── Mock decision endpoint ──────────────────────────────────────────────────
function mockAnswers(request) {
  const questions = request?.questions ?? {};
  const answers = {};
  for (const [id, q] of Object.entries(questions)) {
    const type = q?.type;
    if (type === "score") {
      const value = /test_gap|blast_radius/.test(id) ? 0 : 2;
      answers[id] = { score: value, confidence: 0.95 };
      continue;
    }
    if (type === "choice" || q?.criteria) {
      const keys = Object.keys(q.criteria ?? q.options ?? {});
      const choice = keys[0] ?? "yes";
      const probabilities = {};
      for (const key of keys.length ? keys : [choice]) {
        probabilities[key] = key === choice ? 0.9 : 0.1 / Math.max(1, keys.length - 1);
      }
      answers[id] = { choice, confidence: 0.95, probabilities };
      continue;
    }
    // noul (and any plain probability question)
    let value = 0.8;
    if (id === "injection" || id.startsWith("absence_") || id.startsWith("check_")) value = 0.02;
    else if (["substance", "relevance", "safe_to_apply"].includes(id)) value = 0.95;
    answers[id] = { noul: value };
  }
  return answers;
}

async function startMock() {
  let delayMs = 0;
  let requests = 0;
  let lastRequest = null;
  const server = createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests++;
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      lastRequest = body;
      const bodyText = JSON.stringify({
        answers: mockAnswers(body),
        usage: { input_tokens: 10, output_tokens: 10 },
        ...(typeof body.model === "string" ? { model: body.model } : {}),
      });
      const respond = () => {
        if (res.destroyed) return;
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyText) });
        res.end(bodyText);
      };
      if (delayMs > 0) setTimeout(respond, delayMs);
      else respond();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/v1/systemone`,
    get requests() { return requests; },
    get lastRequest() { return lastRequest; },
    setDelay(ms) { delayMs = ms; },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function mockEnv(mockUrl) {
  return {
    ...baseChildEnv,
    SECONDJUDGE_PROVIDER: "compatible",
    SECONDJUDGE_API_KEY: "benchmark-local-key",
    SECONDJUDGE_API_BASE_URL: mockUrl,
    SECONDJUDGE_MCP_MODEL: "benchmark-model",
    SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS: "10000",
  };
}

// ── Transports ──────────────────────────────────────────────────────────────
async function connectStdio(extraEnv) {
  const client = new Client({ name: "secondjudge-mcp-bench", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { ...baseChildEnv, ...extraEnv },
  });
  const t0 = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - t0;
  const t1 = performance.now();
  const tools = (await client.listTools()).tools;
  const listToolsMs = performance.now() - t1;
  return {
    client,
    transport,
    pid: transport.pid ?? null,
    connectMs,
    listToolsMs,
    toolCount: tools.length,
    async close() {
      await client.close().catch(() => {});
      if (transport.pid) {
        try { process.kill(transport.pid); } catch {}
      }
    },
  };
}

async function startHttpServer(providerEnv) {
  const token = "bench-" + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
  const child = spawn(process.execPath, [serverPath, "--http"], {
    env: {
      ...baseChildEnv,
      ...providerEnv,
      HOST: "127.0.0.1",
      PORT: "0",
      SECONDJUDGE_MCP_AUTH_TOKEN: token,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  const t0 = performance.now();
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`HTTP server did not report its URL: ${stderr}`)), 15000);
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      const match = stderr.match(/stateless HTTP at (\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(new URL(match[1]));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`HTTP server exited ${code}: ${stderr}`));
    });
  });
  const bootMs = performance.now() - t0;
  const health = new URL("/health", url);
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(health);
      if (res.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 10));
  }
  return {
    url,
    token,
    child,
    pid: child.pid,
    bootMs,
    async close() {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await Promise.race([once(child, "exit"), new Promise((r) => setTimeout(r, 2000))]);
      if (child.exitCode === null) child.kill("SIGKILL");
    },
  };
}

async function connectHttp(url, token) {
  const client = new Client({ name: "secondjudge-mcp-bench-http", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const t0 = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - t0;
  const t1 = performance.now();
  const tools = (await client.listTools()).tools;
  const listToolsMs = performance.now() - t1;
  return { client, transport, connectMs, listToolsMs, toolCount: tools.length, close: () => client.close() };
}

// ── Process memory ──────────────────────────────────────────────────────────
function readRssMb(pid) {
  if (!pid) return null;
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).WorkingSet64`],
        { encoding: "utf8", timeout: 10000 },
      ).trim();
      const bytes = Number(out);
      return Number.isFinite(bytes) ? round(bytes / (1024 * 1024), 1) : null;
    }
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
    const kb = Number(out);
    return Number.isFinite(kb) ? round(kb / 1024, 1) : null;
  } catch {
    return null;
  }
}

// ── Tool cases ──────────────────────────────────────────────────────────────
const CASES = {
  secondjudge_probability: {
    args: {
      propositions: ["The patch passes its tests.", "The patch changes production code."],
      context: "Software change review.",
    },
  },
  secondjudge_verify: {
    args: { claims: ["The patch is ready"], evidence: "The tests pass." },
  },
  secondjudge_screen: {
    args: { text: "Release notes for v1.2.3", purpose: "Check release notes for accuracy." },
  },
  secondjudge_classify: {
    args: {
      items: [{ id: "message", text: "I was charged twice." }],
      classes: [
        { id: "billing", description: "Payments and refunds" },
        { id: "sales", description: "Pricing and discounts" },
        { id: "technical", description: "Technical support" },
      ],
    },
  },
  secondjudge_extract: {
    args: {
      document: "Release v1.2.3 shipped today.",
      fields: [{ id: "version", pattern: "[0-9]+\\.[0-9]+\\.[0-9]+", description: "The release version number" }],
    },
  },
  secondjudge_decide: {
    args: {
      decision: "Which database should the service use?",
      evidence: "The service is a small CRUD API with one table and no concurrent writers.",
      priorities: "Minimize operational overhead.",
      candidates: [
        { id: "postgres", description: "A full relational database server" },
        { id: "sqlite", description: "An embedded database stored in one file" },
      ],
      requirements: ["Runs without a separate server process"],
    },
  },
  secondjudge_review: {
    args: {
      request: "Reject empty parser input",
      diff: "+ if (!input) throw new Error('Empty input');",
      tests: "parser rejects empty input: PASS",
    },
  },
  secondjudge_gate: {
    args: {
      request: "Reject empty parser input",
      diff: "+ if (!input) throw new Error('Empty input');",
      tests: "parser rejects empty input: PASS",
      claims: ["The empty-input parser test passed."],
      evidence: [{ id: "test-output", text: "parser rejects empty input: PASS" }],
    },
  },
};

function parseToolBody(result) {
  const text = result?.content?.find((c) => c.type === "text")?.text;
  if (!text) throw new Error("tool returned no text content");
  return JSON.parse(text);
}

async function callOk(client, name, toolArgs) {
  const result = await client.callTool({ name, arguments: toolArgs });
  if (result.isError) {
    const text = result.content?.find((c) => c.type === "text")?.text ?? "unknown tool error";
    throw new Error(`${name} failed: ${text}`);
  }
  return parseToolBody(result);
}

async function timedCall(client, name, toolArgs) {
  const t0 = performance.now();
  const body = await callOk(client, name, toolArgs);
  return { ms: performance.now() - t0, body };
}

// ── Suites ──────────────────────────────────────────────────────────────────
async function runStartup(mock) {
  const stdioRuns = [];
  let stdioWarmupRss = null;
  for (let i = 0; i < 5; i++) {
    const conn = await connectStdio(mockEnv(mock.url));
    const rss = readRssMb(conn.pid);
    if (i === 0) stdioWarmupRss = rss;
    stdioRuns.push({
      connect_ms: round(conn.connectMs),
      list_tools_ms: round(conn.listToolsMs),
      total_ms: round(conn.connectMs + conn.listToolsMs),
      rss_mb: rss,
      tools: conn.toolCount,
    });
    await conn.close();
    await new Promise((r) => setTimeout(r, 50));
  }

  const httpRuns = [];
  for (let i = 0; i < 5; i++) {
    const server = await startHttpServer(mockEnv(mock.url));
    const conn = await connectHttp(server.url, server.token);
    httpRuns.push({
      boot_ms: round(server.bootMs),
      connect_ms: round(conn.connectMs),
      list_tools_ms: round(conn.listToolsMs),
      total_ms: round(server.bootMs + conn.connectMs + conn.listToolsMs),
      rss_mb: readRssMb(server.pid),
      tools: conn.toolCount,
    });
    await conn.close();
    await server.close();
    await new Promise((r) => setTimeout(r, 50));
  }

  const summary = (runs, keys) => Object.fromEntries(keys.map((key) => [
    key,
    {
      first_run_ms: runs[0]?.[key] ?? null,
      median_ms: round(quantile(runs.map((r) => r[key]).sort((a, b) => a - b), 0.5)),
      samples: runs.map((r) => r[key]),
    },
  ]));

  return {
    stdio: { runs: stdioRuns, summary: summary(stdioRuns, ["connect_ms", "list_tools_ms", "total_ms"]), initial_rss_mb: stdioWarmupRss },
    http: { runs: httpRuns, summary: summary(httpRuns, ["boot_ms", "connect_ms", "list_tools_ms", "total_ms"]) },
  };
}

async function runToolLatency(mock, samples) {
  const conn = await connectStdio(mockEnv(mock.url));
  const rssBefore = readRssMb(conn.pid);
  const perTool = {};
  let totalCalls = 0;
  try {
    // Capture a representative request body for the direct provider RTT baseline.
    for (const [name, testCase] of Object.entries(CASES)) {
      for (let i = 0; i < 3; i++) await callOk(conn.client, name, testCase.args);
    }
    const verifyRequestBody = mock.lastRequest;

    for (const [name, testCase] of Object.entries(CASES)) {
      const times = [];
      for (let i = 0; i < samples; i++) {
        const { ms } = await timedCall(conn.client, name, testCase.args);
        times.push(ms);
        totalCalls++;
      }
      perTool[name] = summarize(times);
    }

    // Direct loopback provider RTT (no MCP, no tool translation).
    const directTimes = [];
    const directCount = Math.min(60, Math.max(20, samples));
    for (let i = 0; i < directCount; i++) {
      const t0 = performance.now();
      const res = await fetch(mock.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer benchmark-local-key" },
        body: JSON.stringify(verifyRequestBody),
      });
      await res.arrayBuffer();
      directTimes.push(performance.now() - t0);
    }
    const directHttp = summarize(directTimes);

    // Provider-delay decomposition: local tool latency with a synthetic 50 ms endpoint delay.
    mock.setDelay(50);
    const delayedTimes = [];
    const delayedCount = Math.min(25, Math.max(10, Math.floor(samples / 2)));
    for (let i = 0; i < delayedCount; i++) {
      const { ms } = await timedCall(conn.client, "secondjudge_verify", CASES.secondjudge_verify.args);
      delayedTimes.push(ms);
    }
    mock.setDelay(0);
    const delayed = summarize(delayedTimes);
    const rssAfter = readRssMb(conn.pid);

    const localP50 = perTool.secondjudge_verify.p50_ms;
    const directP50 = directHttp.p50_ms;
    const delayedP50 = delayed.p50_ms;
    const decomposition = {
      tool_p50_ms: localP50,
      provider_http_rtt_p50_ms: directP50,
      tool_with_50ms_provider_delay_p50_ms: delayedP50,
      measured_provider_delay_delta_ms: round(delayedP50 - localP50),
      non_provider_overhead_ms: round(localP50 - directP50),
      note: "non_provider_overhead_ms = local stdio tool p50 minus direct loopback HTTP p50 (MCP transport, schema validation, translation and response validation).",
    };

    return {
      mock_requests: mock.requests,
      calls_measured: totalCalls,
      per_tool: perTool,
      direct_provider_http: directHttp,
      decomposition,
      rss_mb_before: rssBefore,
      rss_mb_after: rssAfter,
    };
  } finally {
    mock.setDelay(0);
    await conn.close();
  }
}

async function runWithConcurrency(client, name, toolArgs, concurrency, total) {
  let next = 0;
  const worker = async () => {
    while (next < total) {
      next++;
      await callOk(client, name, toolArgs);
    }
  };
  const t0 = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedMs = performance.now() - t0;
  return { concurrency, total_calls: total, elapsed_ms: round(elapsedMs), calls_per_sec: round(total / (elapsedMs / 1000), 1) };
}

async function runTransport(mock, samples) {
  mock.setDelay(0);
  const stdio = await connectStdio(mockEnv(mock.url));
  const httpServer = await startHttpServer(mockEnv(mock.url));
  const http = await connectHttp(httpServer.url, httpServer.token);
  try {
    for (let i = 0; i < 3; i++) {
      await callOk(stdio.client, "secondjudge_verify", CASES.secondjudge_verify.args);
      await callOk(http.client, "secondjudge_verify", CASES.secondjudge_verify.args);
    }
    const stdioTimes = [];
    const httpTimes = [];
    for (let i = 0; i < samples; i++) {
      stdioTimes.push((await timedCall(stdio.client, "secondjudge_verify", CASES.secondjudge_verify.args)).ms);
      httpTimes.push((await timedCall(http.client, "secondjudge_verify", CASES.secondjudge_verify.args)).ms);
    }
    const latency = {
      stdio: summarize(stdioTimes),
      http: summarize(httpTimes),
      http_minus_stdio_p50_ms: round(httpTimes.sort((a, b) => a - b)[Math.floor(httpTimes.length / 2)] - stdioTimes.sort((a, b) => a - b)[Math.floor(stdioTimes.length / 2)]),
    };

    // Throughput with a 30 ms synthetic provider delay.
    mock.setDelay(30);
    const throughput = { stdio: [], http: [] };
    for (const concurrency of [1, 4, 8, 16]) {
      const total = 32;
      throughput.http.push(await runWithConcurrency(http.client, "secondjudge_verify", CASES.secondjudge_verify.args, concurrency, total));
    }
    for (const concurrency of [1, 16]) {
      const total = 32;
      throughput.stdio.push(await runWithConcurrency(stdio.client, "secondjudge_verify", CASES.secondjudge_verify.args, concurrency, total));
    }
    mock.setDelay(0);
    return {
      latency,
      throughput_provider_delay_30ms: throughput,
      rss_mb: {
        stdio_after_load: readRssMb(stdio.pid),
        http_after_load: readRssMb(httpServer.pid),
      },
    };
  } finally {
    mock.setDelay(0);
    await stdio.close();
    await http.close();
    await httpServer.close();
  }
}

function loadPricingRates() {
  const file = path.join(root, "eval", "results", "phase3-latest.json");
  if (!fs.existsSync(file)) return {};
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  const rates = {};
  for (const model of data.models ?? []) {
    let input = 0, output = 0, cost = 0;
    for (const run of model.runs ?? []) {
      for (const call of run.calls ?? []) {
        if (!call.ok || !call.usage) continue;
        input += call.usage.input_tokens ?? 0;
        output += call.usage.output_tokens ?? 0;
        cost += call.usage.cost ?? 0;
      }
    }
    if (input > 0 && cost > 0) {
      rates[model.id] = {
        input_usd_per_token: cost / input,
        output_usd_per_token: output > 0 ? 0 : 0,
        basis: "OpenRouter usage.cost from eval/results/phase3-latest.json (completion priced at $0 there)",
      };
    }
  }
  return rates;
}

function estimateCost(usage, rate) {
  if (!usage || !rate) return null;
  return round(usage.input_tokens * rate.input_usd_per_token + usage.output_tokens * rate.output_usd_per_token, 8);
}

async function runLive(samples) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return { skipped: "OPENROUTER_API_KEY is not set" };
  const rates = loadPricingRates();
  const modelSpecs = [
    { id: "google/gemini-decision-2", pricingKey: "~google/gemini-decision-latest" },
    { id: "liquid/d1.3-ultra", pricingKey: "liquid/d1.3-ultra" },
  ];
  const liveCases = [
    { name: "secondjudge_probability", args: CASES.secondjudge_probability.args, count: Math.max(3, samples > 20 ? 5 : samples) },
    { name: "secondjudge_classify", args: CASES.secondjudge_classify.args, count: Math.max(2, samples > 20 ? 3 : samples) },
  ];
  const liveSamples = Math.max(3, Math.min(10, samples));
  const models = [];
  for (const spec of modelSpecs) {
    const conn = await connectStdio({
      ...baseChildEnv,
      SECONDJUDGE_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: apiKey,
      SECONDJUDGE_MCP_MODEL: spec.id,
      SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS: "60000",
    });
    try {
      // Warmup call, not included in stats.
      await callOk(conn.client, "secondjudge_probability", CASES.secondjudge_probability.args);
      const tools = {};
      const allTimes = [];
      let callCount = 0;
      let tokenInput = 0;
      let tokenOutput = 0;
      let estimatedCost = 0;
      let costKnown = true;
      let meta = null;
      for (const liveCase of liveCases) {
        const times = [];
        for (let i = 0; i < Math.min(liveCase.count, liveSamples); i++) {
          const { ms, body } = await timedCall(conn.client, liveCase.name, liveCase.args);
          times.push(ms);
          allTimes.push(ms);
          callCount++;
          tokenInput += body.usage?.input_tokens ?? 0;
          tokenOutput += body.usage?.output_tokens ?? 0;
          meta = { provider: body.provider, model: body.model, model_status: body.model_status };
          const rate = rates[spec.pricingKey];
          const cost = estimateCost(body.usage, rate);
          if (cost === null) costKnown = false;
          else estimatedCost += cost;
        }
        tools[liveCase.name] = summarize(times);
      }
      models.push({
        requested_model: spec.id,
        resolved: meta,
        calls: callCount,
        latency_overall: summarize(allTimes),
        per_tool: tools,
        tokens: { input: tokenInput, output: tokenOutput, mean_input_per_call: round(tokenInput / callCount, 1), mean_output_per_call: round(tokenOutput / callCount, 1) },
        estimated_cost_usd: costKnown ? round(estimatedCost, 6) : null,
        pricing_basis: rates[spec.pricingKey]?.basis ?? "no pricing rate available",
        rss_mb_after: readRssMb(conn.pid),
      });
    } finally {
      await conn.close();
    }
  }
  return { models, pricing_source: "eval/results/phase3-latest.json generated_at " + (() => { try { return JSON.parse(fs.readFileSync(path.join(root, "eval", "results", "phase3-latest.json"), "utf8")).generated_at; } catch { return "unknown"; } })() };
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  if (!fs.existsSync(serverPath)) {
    throw new Error(`Missing ${serverPath}; run \`npm run build\` first.`);
  }
  const startedAt = new Date().toISOString();
  const commit = (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    } catch { return null; }
  })();
  const nodeVersion = process.version;
  const mock = await startMock();
  const report = {
    generated_at: startedAt,
    commit,
    node: nodeVersion,
    platform: `${process.platform} ${process.arch}`,
    samples_requested: args.samples,
    suites: {},
  };
  try {
    console.log("bench: startup (stdio + HTTP)");
    report.suites.startup = await runStartup(mock);
    console.log("bench: tool latency (8 tools, local mock)");
    report.suites.tool_latency = await runToolLatency(mock, args.samples);
    console.log("bench: transports (stdio vs HTTP) + concurrency");
    report.suites.transport = await runTransport(mock, Math.min(80, Math.max(20, args.samples)));
  } finally {
    await mock.close();
  }
  if (args.live) {
    console.log("bench: live OpenRouter latency/tokens/cost");
    report.suites.live = await runLive(args.samples);
  } else {
    report.suites.live = { skipped: "run with --live to measure live providers" };
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");

  const s = report.suites;
  console.log(`\nStartup stdio: cold ${s.startup.stdio.runs[0].total_ms} ms, warm median ${s.startup.stdio.summary.total_ms.median_ms} ms | HTTP boot median ${s.startup.http.summary.boot_ms.median_ms} ms, total median ${s.startup.http.summary.total_ms.median_ms} ms`);
  console.log(`Tool p50/p90/p99 (ms): ${Object.entries(s.tool_latency.per_tool).map(([k, v]) => `${k}=${v.p50_ms}/${v.p90_ms}/${v.p99_ms}`).join(", ")}`);
  console.log(`Transport p50 (ms): stdio ${s.transport.latency.stdio.p50_ms}, http ${s.transport.latency.http.p50_ms}, delta ${s.transport.latency.http_minus_stdio_p50_ms}`);
  console.log(`Throughput (calls/s, 30 ms provider): HTTP ${s.transport.throughput_provider_delay_30ms.http.map((x) => `c${x.concurrency}=${x.calls_per_sec}`).join(" ")}; stdio ${s.transport.throughput_provider_delay_30ms.stdio.map((x) => `c${x.concurrency}=${x.calls_per_sec}`).join(" ")}`);
  if (s.live?.models) {
    for (const m of s.live.models) {
      console.log(`Live ${m.requested_model}: ${m.resolved?.model} (${m.resolved?.model_status}) p50 ${m.latency_overall.p50_ms} ms p90 ${m.latency_overall.p90_ms} ms; tokens in/out per call ${m.tokens.mean_input_per_call}/${m.tokens.mean_output_per_call}; est. cost ${m.estimated_cost_usd}`);
    }
  }
  console.log(`\nWrote ${path.relative(root, args.out)}`);
}

await main();
