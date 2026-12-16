// Prototype probe: run the compiled server under Node and Bun (if available)
// and compare startup + a regex-extract call. Run from the repo root after build.
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverPath = path.join(root, "dist", "index.js");
const bun = process.env.BUN_BIN || "bun";

const http = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const answers = {};
    for (const [id, q] of Object.entries(body.questions ?? {})) {
      if (q.criteria) {
        const keys = Object.keys(q.criteria);
        answers[id] = {
          choice: keys[0],
          confidence: 0.95,
          probabilities: Object.fromEntries(keys.map((k, i) => [k, i === 0 ? 0.9 : 0.1 / Math.max(1, keys.length - 1)])),
        };
      } else answers[id] = { noul: 0.9 };
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ answers, usage: { input_tokens: 10, output_tokens: 10 }, model: body.model }));
  });
});
await new Promise((r) => http.listen(0, "127.0.0.1", r));
const mockUrl = "http://127.0.0.1:" + http.address().port + "/v1/systemone";

async function probe(label, command, args) {
  const client = new Client({ name: "probe", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command,
    args,
    env: {
      PATH: process.env.PATH ?? "",
      SECONDJUDGE_PROVIDER: "compatible",
      SECONDJUDGE_API_KEY: "x",
      SECONDJUDGE_API_BASE_URL: mockUrl,
      SECONDJUDGE_MCP_MODEL: "mock",
    },
  });
  const t0 = performance.now();
  await client.connect(transport);
  const t1 = performance.now();
  const { tools } = await client.listTools();
  const t2 = performance.now();
  const r1 = await client.callTool({
    name: "secondjudge_extract",
    arguments: { document: "Release v1.2.3", fields: [{ id: "version", pattern: "[0-9]+\\.[0-9]+\\.[0-9]+", description: "The release version" }] },
  });
  const t3 = performance.now();
  const r2 = await client.callTool({
    name: "secondjudge_extract",
    arguments: { document: "no version here", fields: [{ id: "version", pattern: "[0-9]+\\.[0-9]+\\.[0-9]+", description: "The release version" }] },
  });
  const t4 = performance.now();
  console.log(JSON.stringify({
    label,
    connect_ms: +(t1 - t0).toFixed(1),
    list_ms: +(t2 - t1).toFixed(1),
    extract_match_ms: +(t3 - t2).toFixed(1),
    extract_zero_ms: +(t4 - t3).toFixed(1),
    tools: tools.length,
    errors: [r1.isError ?? false, r2.isError ?? false],
  }));
  await client.close();
}

await probe("node", process.execPath, [serverPath]);
try {
  await probe("bun", bun, [serverPath]);
} catch (e) {
  console.log(JSON.stringify({ label: "bun", error: String(e).slice(0, 700) }));
}
http.close();
