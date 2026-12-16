// Compare Node's MCP stdio handshake/startup/RSS floor against the minimal
// Rust probe (bench/prototypes/rust-mcp-probe.rs). Run after npm run build:
//   rustc -O bench/prototypes/rust-mcp-probe.rs -o bench/prototypes/rust-mcp-probe.exe
//   node bench/prototypes/rust-probe.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverPath = path.join(root, "dist", "index.js");
const rustPath = process.argv[2] || path.join(root, "bench", "prototypes", "rust-mcp-probe.exe");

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
      return Number.isFinite(bytes) ? +(bytes / (1024 * 1024)).toFixed(1) : null;
    }
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
    const kb = Number(out);
    return Number.isFinite(kb) ? +(kb / 1024).toFixed(1) : null;
  } catch {
    return null;
  }
}

async function run(label, command, args, env) {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const client = new Client({ name: "rust-probe", version: "0.1.0" });
    const transport = new StdioClientTransport({ command, args, env });
    const t0 = performance.now();
    await client.connect(transport);
    const t1 = performance.now();
    const tools = (await client.listTools()).tools;
    const t2 = performance.now();
    const rss = readRssMb(transport.pid);
    runs.push({
      connect_ms: +(t1 - t0).toFixed(1),
      list_tools_ms: +(t2 - t1).toFixed(1),
      total_ms: +(t2 - t0).toFixed(1),
      rss_mb: rss,
      tools: tools.length,
    });
    await client.close();
    await new Promise((r) => setTimeout(r, 100));
  }
  const sorted = (key) => runs.map((r) => r[key]).filter(Number.isFinite).sort((a, b) => a - b);
  const median = (arr) => arr.length ? arr[Math.floor(arr.length / 2)] : null;
  return {
    label,
    tools: runs[0]?.tools,
    connect_ms_median: median(sorted("connect_ms")),
    list_tools_ms_median: median(sorted("list_tools_ms")),
    total_ms_median: median(sorted("total_ms")),
    rss_mb: runs.map((r) => r.rss_mb),
    runs,
  };
}

if (!fs.existsSync(rustPath)) {
  console.error("Rust probe binary not found: " + rustPath);
  process.exit(2);
}
const childEnv = {
  PATH: process.env.PATH ?? "",
  SECONDJUDGE_MCP_MODEL: "benchmark-model",
  SECONDJUDGE_MCP_TRANSPORT: "stdio",
};
const results = {
  generated_at: new Date().toISOString(),
  node: process.version,
  tests: [
    await run("node", process.execPath, [serverPath], childEnv),
    await run("rust-minimal-probe", rustPath, [], childEnv),
  ],
};
const outPath = path.join(root, "bench", "results", "2026-12-16-rust-probe.json");
fs.writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results.tests.map(({ runs, ...rest }) => rest), null, 2));
console.log("Wrote " + outPath);
