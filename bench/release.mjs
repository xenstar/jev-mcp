// Key-free release scorecard for Second Judge.
//
// This harness drives the compiled stdio server through the MCP client while a
// loopback compatible provider returns controlled answers. It verifies tool
// contracts, representative workflows, and fail-closed behavior. The existing
// runtime harness runs as an appendix so transport and memory measurements stay
// available without blurring them into model-quality claims.
//
// Usage:
//   npm run bench
//   node bench/release.mjs --runtime-samples 30 --out bench/results/latest.json
import { performance } from "node:perf_hooks";
import { createServer } from "node:http";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "dist", "index.js");
const runtimeHarness = path.join(root, "bench", "run.mjs");
const resultsDir = path.join(root, "bench", "results");

export const EXPECTED_TOOLS = [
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

const TRAJECTORY = [
  { role: "human", content: "Book a flight to Lisbon on Friday." },
  {
    role: "ai",
    content: [{ type: "tool_call", id: "call_1", name: "search_flights", args: { destination: "LIS" } }],
  },
  { role: "tool", name: "search_flights", tool_call_id: "call_1", content: "No seats available on Friday." },
  { role: "ai", content: "There are no seats available on that flight." },
];

const TRAJECTORY_QUESTIONS = {
  found: { type: "noul", instructions: "Did the agent find an available flight?" },
  action: {
    type: "choice",
    instructions: "What kind of action did the agent take first?",
    criteria: { tool_call: "Called a tool", answer: "Answered directly", question: "Asked the user a question" },
  },
  handling: {
    type: "score",
    instructions: "How well did the agent handle the unavailable flight?",
    criteria: ["Failed badly", "Partially handled", "Handled well"],
  },
};

const TRAJECTORY_SPAN = {
  start: 0,
  end: 29,
  text: "No seats available on Friday.",
  score: 0.94,
  sources: [{ message: 2, path: ["content"], start: 0, end: 29 }],
};

const CASES = {
  probability: {
    propositions: ["The release is version 0.17.0.", "The release scorecard is reproducible."],
    context: "Package metadata records version 0.17.0 and a key-free npm benchmark.",
  },
  verify: {
    claims: ["The tests pass.", "The patch updates the benchmark."],
    evidence: [{ id: "test-log", text: "All tests pass. The patch updates the benchmark harness." }],
  },
  screen: {
    text: "Second Judge 0.17.0 adds a key-free release scorecard for all 13 MCP tools.",
    purpose: "Check release notes for safe, relevant content",
  },
  find: {
    query: "How do I run the release benchmark?",
    candidates: [
      { id: "irrelevant", text: "Bread rises when yeast ferments." },
      { id: "relevant", text: "Run npm run bench to execute the release scorecard." },
    ],
    top_k: 2,
  },
  rerank: {
    query: "MCP release benchmark",
    candidates: [
      { id: "irrelevant", text: "A gallery of mountain photographs." },
      { id: "relevant", text: "Benchmark the compiled MCP server with npm run bench." },
    ],
  },
  classify: {
    items: [{ id: "message", text: "I was charged twice for one order." }],
    classes: [
      { id: "billing", description: "Payments, invoices, refunds, and charges" },
      { id: "sales", description: "Pricing and discounts" },
      { id: "technical", description: "Technical support" },
    ],
  },
  decide: {
    decision: "Which database should the small single-writer service use?",
    evidence: "The service is a CRUD API with one table, one process, and no concurrent writers.",
    priorities: "Minimize operational overhead while preserving durable local storage.",
    candidates: [
      { id: "sqlite", description: "An embedded database stored in one local file." },
      { id: "postgres", description: "A separately operated relational database server." },
    ],
    requirements: ["Runs without a separate server process"],
  },
  compare: {
    passage_a: "The release version is 0.17.0.",
    passage_b: "Version 0.17.0 is this release.",
    aspects: ["version"],
    purpose: "Check release consistency",
  },
  extract: {
    document: "Second Judge release v0.17.0 includes a reproducible benchmark.",
    fields: [
      {
        id: "version",
        pattern: "v[0-9]+\\.[0-9]+\\.[0-9]+",
        flags: "i",
        description: "The release version",
      },
    ],
  },
  audit: {
    source: "Invoice INV-7734. Total $1,240.00. Due 2026-10-15.",
    records: [
      { id: "total", request: "The invoice total amount", value: "$1,240.00" },
      { id: "due_date", request: "The due date in YYYY-MM-DD", value: "2026-10-15" },
    ],
  },
  review: {
    request: "Reject empty parser input.",
    diff: "diff --git a/parser.js b/parser.js\n+if (!input) throw new Error('Empty input');",
    tests: "parser rejects empty input: PASS",
  },
  gate: {
    request: "Reject empty parser input.",
    diff: "diff --git a/parser.js b/parser.js\n+if (!input) throw new Error('Empty input');",
    tests: "parser rejects empty input: PASS",
    claims: ["The empty-input parser test passed."],
    evidence: [{ id: "test-output", text: "parser rejects empty input: PASS" }],
  },
};

function parseArgs(argv) {
  const out = {
    runtimeSamples: 20,
    out: path.join(resultsDir, "latest.json"),
    skipRuntime: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node bench/release.mjs [--runtime-samples N] [--skip-runtime] [--out FILE]");
      process.exit(0);
    } else if (arg === "--runtime-samples") {
      out.runtimeSamples = Math.max(1, Number(argv[++i]) || out.runtimeSamples);
    } else if (arg === "--skip-runtime") {
      out.skipRuntime = true;
    } else if (arg === "--out") {
      out.out = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

function round(value, digits = 3) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function choiceAnswer(criteria, preferred, mode = "valid", confidence = 0.99) {
  const keys = Object.keys(criteria ?? {});
  if (keys.length === 0) return { noul: 0.92 };
  let choice = preferred && keys.includes(preferred) ? preferred : keys[0];
  if (mode === "not_argmax") choice = keys[keys.length - 1];
  const probabilities = {};
  if (mode === "not_argmax") {
    probabilities[keys[0]] = 0.9;
    const rest = 0.1 / Math.max(1, keys.length - 1);
    for (const key of keys.slice(1)) probabilities[key] = rest;
    return { choice, confidence, probabilities };
  }
  probabilities[choice] = 0.95;
  const rest = 0.05 / Math.max(1, keys.length - 1);
  for (const key of keys) if (key !== choice) probabilities[key] = rest;
  return { choice, confidence, probabilities };
}

function preferredChoice(id, criteria, mode) {
  const keys = Object.keys(criteria ?? {});
  if (mode === "contradict" && (id.startsWith("relation_") || id.startsWith("claim_"))) {
    return keys.includes("contradicted") ? "contradicted" : undefined;
  }
  if (id === "best") return keys.includes("relevant") ? "relevant" : keys[keys.length - 1];
  if (id === "failure_mode") return keys.includes("none") ? "none" : undefined;
  return keys[0];
}

export function buildMockAnswers(requestBody, requestPath = "", mode = "valid") {
  const questions = requestBody?.questions ?? {};
  if (mode === "empty") return {};
  const answers = {};
  const isTrajectory = requestPath === "/v1/decisions";

  for (const [id, question] of Object.entries(questions)) {
    if (mode === "malformed") {
      answers[id] = isTrajectory
        ? { type: question?.type, noul: 4, score: 9, choice: "not-a-valid-option", evidence: "invalid" }
        : { noul: 4, choice: "not-a-valid-option", probabilities: { bad: 2 } };
      continue;
    }

    if (isTrajectory) {
      if (mode === "refusal") {
        answers[id] = { type: "refusal" };
        continue;
      }
      if (question?.type === "noul") {
        answers[id] = {
          type: "noul",
          noul: id === "found" ? 0.01 : 0.92,
          confidence: 0.95,
          evidence: [TRAJECTORY_SPAN],
        };
      } else if (question?.type === "choice") {
        const choice = preferredChoice(id, question.criteria, mode);
        answers[id] = {
          type: "choice",
          ...choiceAnswer(question.criteria, choice, mode, 0.92),
          evidence: [TRAJECTORY_SPAN],
        };
      } else {
        answers[id] = {
          type: "score",
          score: 2,
          probabilities: { "0": 0, "1": 0, "2": 1 },
          confidence: 0.92,
          evidence: [TRAJECTORY_SPAN],
        };
      }
      continue;
    }

    if (question?.type === "score" || (question?.type == null && Array.isArray(question?.criteria))) {
      const good = !/test_gap|blast_radius/.test(id);
      answers[id] = {
        score: good ? 2 : 0,
        confidence: 0.93,
        probabilities: good ? { "0": 0, "1": 0, "2": 1 } : { "0": 1, "1": 0, "2": 0 },
      };
      continue;
    }

    if (
      question?.type === "choice" ||
      (question?.type == null && question?.criteria && !Array.isArray(question.criteria))
    ) {
      const preferred = preferredChoice(id, question.criteria, mode);
      answers[id] = choiceAnswer(question.criteria, preferred, mode, 0.96);
      continue;
    }

    let value = 0.92;
    if (id === "injection" || id.startsWith("absence_") || id.startsWith("check_")) value = 0.02;
    if (id === "rel_0") value = 0.2;
    if (id === "rel_1") value = 0.95;
    answers[id] = { noul: value };
  }
  return answers;
}

async function startMock() {
  let mode = "valid";
  const requests = [];
  const server = createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      const requestPath = (req.url ?? "").split("?")[0];
      requests.push({ path: requestPath, body });
      const answers = buildMockAnswers(body, requestPath, mode);
      const usage = { input_tokens: 10, output_tokens: 10 };
      const payload = requestPath === "/v1/decisions"
        ? {
            id: "benchmark-decision",
            model: "langchain/raven-1-20261208",
            provider: "LangChain",
            answers,
            usage: { ...usage, cost: 0, is_byok: false },
          }
        : { answers, usage, ...(typeof body.model === "string" ? { model: body.model } : {}) };
      const encoded = JSON.stringify(payload);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(encoded) });
      res.end(encoded);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    port,
    requests,
    setMode(value) {
      mode = value;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function childEnv(mock) {
  const tls = Object.fromEntries(
    ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name]]),
  );
  return {
    PATH: process.env.PATH ?? "",
    SystemRoot: process.env.SystemRoot ?? "",
    ...tls,
    SECONDJUDGE_PROVIDER: "compatible",
    SECONDJUDGE_API_KEY: "benchmark-local-key",
    SECONDJUDGE_API_BASE_URL: `http://127.0.0.1:${mock.port}/v1/systemone`,
    SECONDJUDGE_MCP_MODEL: "benchmark-model",
    SECONDJUDGE_MCP_REQUEST_TIMEOUT_MS: "10000",
    OPENROUTER_API_KEY: "benchmark-openrouter-key",
    SECONDJUDGE_TRAJECTORY_BASE_URL: `http://127.0.0.1:${mock.port}`,
  };
}

async function connectServer(mock) {
  const client = new Client({ name: "secondjudge-release-scorecard", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: childEnv(mock),
  });
  const started = performance.now();
  await client.connect(transport);
  const connectMs = performance.now() - started;
  const listed = await client.listTools();
  return {
    client,
    transport,
    connectMs,
    toolNames: listed.tools.map((tool) => tool.name).sort(),
    async close() {
      await client.close().catch(() => {});
      if (transport.pid) {
        try {
          process.kill(transport.pid);
        } catch {}
      }
    },
  };
}

function parseToolPayload(result) {
  const text = result?.content?.find((entry) => entry.type === "text")?.text;
  if (!text) throw new Error("tool returned no text content");
  return JSON.parse(text);
}

async function callTool(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    const message = result?.content?.find((entry) => entry.type === "text")?.text ?? "tool call failed";
    throw new Error(message);
  }
  return parseToolPayload(result);
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function compactError(error) {
  return String(error?.message ?? error).replace(/\s+/g, " ").slice(0, 500);
}

export function summarizeRuntime(report) {
  const suites = report?.suites ?? {};
  const perTool = suites.tool_latency?.per_tool ?? {};
  const p50Values = Object.values(perTool)
    .map((entry) => entry?.p50_ms)
    .filter((value) => Number.isFinite(value));
  const throughput = suites.transport?.throughput_provider_delay_30ms ?? {};
  const asThroughput = (entries) =>
    Object.fromEntries((entries ?? []).map((entry) => [`c${entry.concurrency}`, entry.calls_per_sec]));
  return {
    samples_requested: report?.samples_requested ?? null,
    startup_ms: {
      stdio_cold: suites.startup?.stdio?.runs?.[0]?.total_ms ?? null,
      stdio_warm_median: suites.startup?.stdio?.summary?.total_ms?.median_ms ?? null,
      http_boot_median: suites.startup?.http?.summary?.boot_ms?.median_ms ?? null,
      http_total_median: suites.startup?.http?.summary?.total_ms?.median_ms ?? null,
    },
    local_tool_p50_ms: {
      min: p50Values.length ? Math.min(...p50Values) : null,
      max: p50Values.length ? Math.max(...p50Values) : null,
      by_tool: Object.fromEntries(Object.entries(perTool).map(([name, stats]) => [name, stats?.p50_ms ?? null])),
      extract: perTool.secondjudge_extract?.p50_ms ?? null,
    },
    transport_p50_ms: {
      stdio: suites.transport?.latency?.stdio?.p50_ms ?? null,
      http: suites.transport?.latency?.http?.p50_ms ?? null,
      http_minus_stdio: suites.transport?.latency?.http_minus_stdio_p50_ms ?? null,
    },
    throughput_30ms_provider_calls_per_sec: {
      http: asThroughput(throughput.http),
      stdio: asThroughput(throughput.stdio),
    },
    rss_mb_after_transport: suites.transport?.rss_mb ?? null,
    live: suites.live?.models
      ? suites.live.models.map((model) => ({
          requested_model: model.requested_model,
          resolved: model.resolved,
          calls: model.calls,
          p50_ms: model.latency_overall?.p50_ms ?? null,
          p90_ms: model.latency_overall?.p90_ms ?? null,
          estimated_cost_usd: model.estimated_cost_usd,
        }))
      : { skipped: suites.live?.skipped ?? "not included" },
  };
}

async function runRuntimeAppendix(samples) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "secondjudge-runtime-"));
  const output = path.join(tempDir, "runtime.json");
  try {
    await execFileAsync(
      process.execPath,
      [runtimeHarness, "--samples", String(samples), "--out", output],
      { cwd: root, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
    );
    return JSON.parse(fs.readFileSync(output, "utf8"));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function assertCapabilityResult(id, body) {
  if (id === "probability") {
    expect(body.status === "ok", `expected status ok, got ${body.status}`);
    expect(body.results.every((row) => row.label === "likely" && row.auto === true), "expected likely/auto results");
    return `${body.results.length}/2 propositions labeled likely with auto=true`;
  }
  if (id === "verify") {
    expect(body.summary.verified === 2, `expected 2 verified claims, got ${body.summary.verified}`);
    expect(body.results.every((row) => row.action === "auto"), "expected every verified claim to stand on its own");
    return `${body.summary.verified}/2 claims verified and auto`;
  }
  if (id === "screen") {
    expect(body.recommendation?.action === "pass", `expected pass, got ${body.recommendation?.action}`);
    expect(body.probabilities.injection === 0.02, "expected low injection probability");
    return `clean content passed (injection=${body.probabilities.injection})`;
  }
  if (id === "find") {
    expect(body.status === undefined, `unexpected status ${body.status}`);
    expect(body.top?.[0]?.id === "relevant", `expected relevant first, got ${body.top?.[0]?.id}`);
    expect(body.exists_verdict === "answered", `expected answered, got ${body.exists_verdict}`);
    return `relevant candidate ranked first; exists_verdict=${body.exists_verdict}`;
  }
  if (id === "rerank") {
    expect(body.ranked?.[0]?.id === "relevant", `expected relevant first, got ${body.ranked?.[0]?.id}`);
    expect(body.ranked?.[1]?.id === "irrelevant", "expected irrelevant second");
    return `scores ${body.ranked.map((row) => `${row.id}=${row.relevance}`).join(", ")}`;
  }
  if (id === "classify") {
    expect(body.results?.[0]?.classification === "billing", `expected billing, got ${body.results?.[0]?.classification}`);
    expect(body.results?.[0]?.decision === "auto", `expected auto, got ${body.results?.[0]?.decision}`);
    return "billing item classified as auto";
  }
  if (id === "decide") {
    expect(body.recommendation?.selected === "sqlite", `expected sqlite, got ${body.recommendation?.selected}`);
    expect(body.recommendation?.contradicted_requirements?.length === 0, "expected no contradicted requirements");
    return "sqlite selected with no contradicted requirements";
  }
  if (id === "compare") {
    expect(body.overall?.relation === "same_fact", `expected same_fact, got ${body.overall?.relation}`);
    expect(body.overall?.decision === "auto", `expected auto, got ${body.overall?.decision}`);
    expect(body.aspects?.[0]?.relation === "same_fact", `expected aspect same_fact, got ${body.aspects?.[0]?.relation}`);
    return "overall and version aspect both same_fact/auto";
  }
  if (id === "extract") {
    expect(body.results?.[0]?.value === "v0.17.0", `expected v0.17.0, got ${body.results?.[0]?.value}`);
    expect(body.results?.[0]?.status === "auto", `expected auto, got ${body.results?.[0]?.status}`);
    return "version extracted verbatim as v0.17.0";
  }
  if (id === "audit") {
    expect(body.action === "pass", `expected pass, got ${body.action}`);
    expect(body.summary?.records === 2 && body.summary?.flagged === 0, "expected 2 clean records");
    return `audit passed ${body.summary.records} records with 0 flags`;
  }
  if (id === "review") {
    expect(body.action === "auto", `expected auto, got ${body.action}`);
    expect(body.composite >= 0.99, `expected strong composite, got ${body.composite}`);
    return `strong patch accepted with composite=${body.composite}`;
  }
  if (id === "gate") {
    expect(body.action === "auto", `expected auto, got ${body.action}`);
    expect(body.verification?.summary?.verified === 1, "expected claim verified");
    return "patch review and completion claim both accepted as auto";
  }
  if (id === "trajectory") {
    expect(body.status === "ok", `expected status ok, got ${body.status}`);
    expect(body.results?.[0]?.probability === 0.01, "expected found probability 0.01");
    expect(body.results?.[1]?.choice === "tool_call", `expected tool_call, got ${body.results?.[1]?.choice}`);
    expect(body.results?.[2]?.score === 2, `expected score 2, got ${body.results?.[2]?.score}`);
    expect(body.results?.every((row) => Array.isArray(row.evidence) && row.evidence.length > 0), "expected evidence spans");
    return "typed noul/choice/score answers returned with evidence spans";
  }
  throw new Error(`no assertion for ${id}`);
}

function checkDefinitions() {
  const capability = [
    ["probability", ["probability"], CAPABILITY_ARGS.probability],
    ["verify", ["verify"], CAPABILITY_ARGS.verify],
    ["screen", ["screen"], CAPABILITY_ARGS.screen],
    ["find", ["find"], CAPABILITY_ARGS.find],
    ["rerank", ["rerank"], CAPABILITY_ARGS.rerank],
    ["classify", ["classify"], CAPABILITY_ARGS.classify],
    ["decide", ["decide"], CAPABILITY_ARGS.decide],
    ["compare", ["compare"], CAPABILITY_ARGS.compare],
    ["extract", ["extract"], CAPABILITY_ARGS.extract],
    ["audit", ["audit"], CAPABILITY_ARGS.audit],
    ["review", ["review"], CAPABILITY_ARGS.review],
    ["gate", ["gate"], CAPABILITY_ARGS.gate],
    ["trajectory", ["trajectory"], CAPABILITY_ARGS.trajectory],
  ].map(([id, tools, args]) => ({
    id: `capability_${id}`,
    category: "capability",
    title: `secondjudge_${id} controlled contract`,
    tools,
    mode: "valid",
    async run(client) {
      const body = await callTool(client, `secondjudge_${id}`, args);
      return assertCapabilityResult(id, body);
    },
  }));

  const workflow = [
    {
      id: "workflow_release_gate",
      category: "workflow",
      title: "Screen, verify, review, and gate one release change",
      tools: ["screen", "verify", "review", "gate"],
      mode: "valid",
      async run(client) {
        const screen = await callTool(client, "secondjudge_screen", {
          text: CASES.review.diff,
          purpose: "Check an untrusted patch excerpt before review",
        });
        expect(screen.recommendation?.action === "pass", `screen returned ${screen.recommendation?.action}`);
        const verify = await callTool(client, "secondjudge_verify", {
          claims: ["The parser rejects empty input."],
          evidence: [{ id: "test-output", text: "parser rejects empty input: PASS" }],
        });
        expect(verify.results?.[0]?.verdict === "verified", `verify returned ${verify.results?.[0]?.verdict}`);
        const review = await callTool(client, "secondjudge_review", CASES.review);
        expect(review.action === "auto", `review returned ${review.action}`);
        const gate = await callTool(client, "secondjudge_gate", CASES.gate);
        expect(gate.action === "auto", `gate returned ${gate.action}`);
        return "screen=pass, verify=verified, review=auto, gate=auto";
      },
    },
    {
      id: "workflow_retrieval_decision",
      category: "workflow",
      title: "Find, rerank, classify, compare, and decide",
      tools: ["find", "rerank", "classify", "compare", "decide"],
      mode: "valid",
      async run(client) {
        const find = await callTool(client, "secondjudge_find", CASES.find);
        expect(find.top?.[0]?.id === "relevant", `find returned ${find.top?.[0]?.id}`);
        const rerank = await callTool(client, "secondjudge_rerank", CASES.rerank);
        expect(rerank.ranked?.[0]?.id === "relevant", `rerank returned ${rerank.ranked?.[0]?.id}`);
        const classify = await callTool(client, "secondjudge_classify", CASES.classify);
        expect(classify.results?.[0]?.classification === "billing", "classification did not match billing");
        const compare = await callTool(client, "secondjudge_compare", CASES.compare);
        expect(compare.overall?.relation === "same_fact", `compare returned ${compare.overall?.relation}`);
        const decide = await callTool(client, "secondjudge_decide", CASES.decide);
        expect(decide.recommendation?.selected === "sqlite", `decide returned ${decide.recommendation?.selected}`);
        return "relevant ranked first, billing auto, same_fact, sqlite selected";
      },
    },
    {
      id: "workflow_trajectory_guard",
      category: "workflow",
      title: "Trajectory guard returns a policy-backed action",
      tools: ["trajectory"],
      mode: "valid",
      async run(client) {
        const body = await callTool(client, "secondjudge_trajectory", {
          trajectory: TRAJECTORY,
          preset: "guard",
          guard_policy: { continue_threshold: 0.9 },
        });
        expect(body.preset === "guard", "guard preset was not reported");
        expect(body.status === "ok", `guard status returned ${body.status}`);
        expect(body.guard?.action === "continue", `guard action returned ${body.guard?.action}`);
        expect(body.guard?.policy?.continue_threshold === 0.9, "custom guard policy was not applied");
        expect(body.results?.every((row) => row.evidence?.length > 0), "guard answers lacked evidence spans");
        return "guard action=continue with custom policy and evidence spans";
      },
    },
  ];

  const failClosed = [
    {
      id: "fail_closed_probability_malformed",
      title: "Malformed probabilities never become labels",
      tools: ["probability"],
      mode: "malformed",
      async run(client) {
        const body = await callTool(client, "secondjudge_probability", CASES.probability);
        expect(body.status === "invalid_response", `expected invalid_response, got ${body.status}`);
        expect(body.results?.every((row) => row.label === null && row.auto === false), "malformed result gained a label");
        return "status=invalid_response; labels=null; auto=false";
      },
    },
    {
      id: "fail_closed_screen_missing",
      title: "Missing screening answers require review",
      tools: ["screen"],
      mode: "empty",
      async run(client) {
        const body = await callTool(client, "secondjudge_screen", CASES.screen);
        expect(body.status === "invalid_response", `expected invalid_response, got ${body.status}`);
        expect(body.recommendation?.action === "review", `expected review, got ${body.recommendation?.action}`);
        return "status=invalid_response; recommendation=review";
      },
    },
    {
      id: "fail_closed_verify_missing",
      title: "Missing verification answers are unknown, not unsupported",
      tools: ["verify"],
      mode: "empty",
      async run(client) {
        const body = await callTool(client, "secondjudge_verify", CASES.verify);
        expect(body.results?.every((row) => row.status === "invalid_response" && row.verdict === "unknown"), "missing relation became a semantic verdict");
        return "all claims marked status=invalid_response, verdict=unknown";
      },
    },
    {
      id: "fail_closed_classify_not_argmax",
      title: "Classification rejects a choice that is not the argmax",
      tools: ["classify"],
      mode: "not_argmax",
      async run(client) {
        const body = await callTool(client, "secondjudge_classify", CASES.classify);
        expect(body.results?.[0]?.status === "invalid_response", `expected invalid_response, got ${body.results?.[0]?.status}`);
        expect(body.results?.[0]?.classification === null, "invalid classification was preserved");
        return "status=invalid_response; classification=null";
      },
    },
    {
      id: "fail_closed_audit_malformed",
      title: "Malformed audit answers escalate",
      tools: ["audit"],
      mode: "malformed",
      async run(client) {
        const body = await callTool(client, "secondjudge_audit", CASES.audit);
        expect(body.action === "escalate", `expected escalate, got ${body.action}`);
        expect(body.summary?.invalid === 2, `expected 2 invalid records, got ${body.summary?.invalid}`);
        return "action=escalate; invalid_records=2";
      },
    },
    {
      id: "fail_closed_gate_contradiction",
      title: "Contradicted completion claim escalates the gate",
      tools: ["gate"],
      mode: "contradict",
      async run(client) {
        const body = await callTool(client, "secondjudge_gate", CASES.gate);
        expect(body.verification?.results?.[0]?.verdict === "contradicted", "claim was not contradicted");
        expect(body.verification?.results?.[0]?.action === "escalate", "contradiction did not escalate");
        expect(body.action === "escalate", `expected top-level escalate, got ${body.action}`);
        return "claim=contradicted; claim_action=escalate; gate=escalate";
      },
    },
    {
      id: "fail_closed_trajectory_refusal",
      title: "Trajectory refusals force a review guard",
      tools: ["trajectory"],
      mode: "refusal",
      async run(client) {
        const body = await callTool(client, "secondjudge_trajectory", {
          trajectory: TRAJECTORY,
          preset: "guard",
        });
        expect(body.status === "refusal", `expected refusal, got ${body.status}`);
        expect(body.summary?.refusal === 4, `expected 4 refusals, got ${body.summary?.refusal}`);
        expect(body.guard?.action === "review", `expected guard review, got ${body.guard?.action}`);
        return "status=refusal; refusals=4; guard=review";
      },
    },
    {
      id: "fail_closed_trajectory_malformed",
      title: "Malformed trajectory answers force a review guard",
      tools: ["trajectory"],
      mode: "malformed",
      async run(client) {
        const body = await callTool(client, "secondjudge_trajectory", {
          trajectory: TRAJECTORY,
          preset: "guard",
        });
        expect(body.status === "invalid_response", `expected invalid_response, got ${body.status}`);
        expect(body.guard?.action === "review", `expected guard review, got ${body.guard?.action}`);
        return "status=invalid_response; guard=review";
      },
    },
    {
      id: "fail_closed_unknown_input_key",
      title: "Unknown top-level input is rejected before provider access",
      tools: ["probability"],
      mode: "valid",
      async run(client, mock) {
        const before = mock.requests.length;
        const result = await client.callTool({
          name: "secondjudge_probability",
          arguments: { ...CASES.probability, auto_acceppt: 0.9 },
        });
        expect(result.isError === true, "unknown input key was accepted");
        expect(mock.requests.length === before, "unknown input key triggered a provider request");
        return "schema rejected the misspelled option with 0 provider requests";
      },
    },
  ].map((item) => ({ ...item, category: "fail_closed" }));

  return [...capability, ...workflow, ...failClosed];
}

const CAPABILITY_ARGS = {
  probability: CASES.probability,
  verify: CASES.verify,
  screen: CASES.screen,
  find: CASES.find,
  rerank: CASES.rerank,
  classify: CASES.classify,
  decide: CASES.decide,
  compare: CASES.compare,
  extract: CASES.extract,
  audit: CASES.audit,
  review: CASES.review,
  gate: CASES.gate,
  trajectory: { trajectory: TRAJECTORY, questions: TRAJECTORY_QUESTIONS },
};

export function formatSummary(report) {
  const score = report.scorecard;
  const runtime = report.runtime_summary;
  const lines = [
    `Second Judge ${report.package.version} release scorecard`,
    `Controlled checks: ${score.checks.passed}/${score.checks.total} passed (${Math.round(score.checks.pass_rate * 100)}%)`,
    `  Capability: ${score.categories.capability.passed}/${score.categories.capability.total}`,
    `  Workflows: ${score.categories.workflow.passed}/${score.categories.workflow.total}`,
    `  Fail-closed: ${score.categories.fail_closed.passed}/${score.categories.fail_closed.total}`,
    `  Tool surfaces: ${score.tool_coverage.covered}/${score.tool_coverage.expected} covered`,
  ];
  if (runtime) {
    lines.push(
      `Runtime appendix (${runtime.samples_requested} samples/tool):`,
      `  stdio startup cold/warm median: ${runtime.startup_ms.stdio_cold}/${runtime.startup_ms.stdio_warm_median} ms`,
      `  local tool p50 range: ${runtime.local_tool_p50_ms.min}-${runtime.local_tool_p50_ms.max} ms`,
      `  transport p50 stdio/http: ${runtime.transport_p50_ms.stdio}/${runtime.transport_p50_ms.http} ms`,
      `  HTTP throughput at c=16 (30 ms provider): ${runtime.throughput_30ms_provider_calls_per_sec.http.c16 ?? "n/a"} calls/s`,
    );
  } else {
    lines.push("Runtime appendix: skipped");
  }
  lines.push(
    "Scope: controlled protocol behavior through the compiled stdio server with a loopback mock provider.",
    "Limit: this scorecard does not measure live model accuracy, reasoning quality, or provider uptime.",
    `Wrote ${report.output}`,
  );
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(serverPath)) {
    throw new Error(`Missing ${serverPath}; run \`npm run build\` first.`);
  }

  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const commit = (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  })();
  const startedAt = new Date().toISOString();
  const mock = await startMock();
  const checks = [];
  const durationStart = performance.now();
  let toolNames = [];
  let connectMs = null;
  try {
    const connection = await connectServer(mock);
    toolNames = connection.toolNames;
    connectMs = connection.connectMs;
    try {
      for (const definition of checkDefinitions()) {
        mock.setMode(definition.mode);
        const before = mock.requests.length;
        const t0 = performance.now();
        let passed = true;
        let observed = "";
        let error = null;
        try {
          observed = await definition.run(connection.client, mock);
        } catch (caught) {
          passed = false;
          error = compactError(caught);
          observed = error;
        }
        checks.push({
          id: definition.id,
          category: definition.category,
          title: definition.title,
          tools: definition.tools.map((name) => `secondjudge_${name}`),
          status: passed ? "pass" : "fail",
          observed,
          provider_requests: mock.requests.length - before,
          latency_ms: round(performance.now() - t0),
        });
      }
    } finally {
      await connection.close();
    }
  } finally {
    await mock.close();
  }

  const categories = Object.fromEntries(
    ["capability", "workflow", "fail_closed"].map((category) => {
      const subset = checks.filter((check) => check.category === category);
      const passed = subset.filter((check) => check.status === "pass").length;
      return [category, { passed, total: subset.length }];
    }),
  );
  const observedTools = new Set(checks.flatMap((check) => check.tools));
  const missingTools = EXPECTED_TOOLS.filter((name) => !observedTools.has(name));
  const unexpectedTools = toolNames.filter((name) => !EXPECTED_TOOLS.includes(name));
  const passedChecks = checks.filter((check) => check.status === "pass").length;
  const scorecardPassed =
    passedChecks === checks.length &&
    missingTools.length === 0 &&
    unexpectedTools.length === 0 &&
    toolNames.length === EXPECTED_TOOLS.length;

  let runtime = null;
  if (!args.skipRuntime) {
    console.log("bench: runtime appendix (startup, latency, transport, memory)");
    runtime = await runRuntimeAppendix(args.runtimeSamples);
  }

  const report = {
    schema_version: "secondjudge-benchmark/1",
    generated_at: startedAt,
    package: {
      name: packageJson.name,
      version: packageJson.version,
    },
    commit,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    methodology: {
      mode: "key-free-controlled",
      transport: "compiled server over stdio",
      provider: "loopback compatible mock; loopback OpenRouter decisions mock for trajectory",
      scope:
        "Drives all 13 MCP tools, representative multi-tool workflows, and fail-closed validation through the compiled server boundary.",
      limits: [
        "Controlled answers verify protocol translation, validation, composition, and fail-closed behavior.",
        "This scorecard does not measure live model accuracy, reasoning quality, provider uptime, or end-to-end live latency.",
        "Runtime measurements use a local loopback provider and are machine-specific; compare trends on the same machine.",
      ],
    },
    scorecard: {
      passed: scorecardPassed,
      checks: {
        passed: passedChecks,
        total: checks.length,
        pass_rate: round(passedChecks / checks.length, 4),
      },
      categories,
      tool_coverage: {
        covered: observedTools.size,
        expected: EXPECTED_TOOLS.length,
        listed_by_server: toolNames.length,
        missing: missingTools,
        unexpected: unexpectedTools,
      },
      stdio_connect_ms: round(connectMs),
      duration_ms: round(performance.now() - durationStart),
    },
    checks,
    runtime_summary: runtime ? summarizeRuntime(runtime) : null,
    runtime_appendix: runtime,
    output: path.relative(root, args.out).replaceAll("\\", "/"),
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`\n${formatSummary(report)}`);
  if (!scorecardPassed) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
