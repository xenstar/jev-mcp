#!/usr/bin/env node
// secondjudge-mcp CLI: boots the MCP server over stdio (default) or stateless HTTP.
//
// This entry is the `secondjudge-mcp` bin; running it starts a transport. It is NOT
// the package's import entry: `exports` maps the root import to
// dist/server.js, which exposes `createServer()` without booting anything,
// so importing the package from another process never opens stdio or a
// listener.

import * as nodeModule from "node:module";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const wantsHelp = args.includes("--help") || args.includes("-h");
const wantsVersion = args.includes("--version") || args.includes("-v");

if (args[0]?.toLowerCase() === "trajectory-eval") {
  const { runTrajectoryEvalCli } = await import("./trajectory-eval.js");
  process.exitCode = await runTrajectoryEvalCli(args.slice(1));
} else if (args[0]?.toLowerCase() === "trajectory-hook") {
  const { runTrajectoryHookCli } = await import("./trajectory-hook.js");
  process.exitCode = await runTrajectoryHookCli(args.slice(1));
} else if (args[0]?.toLowerCase() === "trajectory-report") {
  const { runTrajectoryReportCli } = await import("./trajectory-hook.js");
  process.exitCode = await runTrajectoryReportCli(args.slice(1));
} else if (args[0]?.toLowerCase() === "connect") {
  const { runConnectCli } = await import("./connect.js");
  process.exitCode = await runConnectCli(args.slice(1));
} else if (args[0]?.toLowerCase() === "update") {
  const { runUpdateCli } = await import("./update.js");
  process.exitCode = await runUpdateCli(args.slice(1));
} else {

function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
}

const HELP = `secondjudge-mcp — judgment tools for MCP clients

Usage:
  secondjudge-mcp                 Start over stdio (one process per client)
  secondjudge-mcp stdio           Same as above, explicit
  secondjudge-mcp http            Start one shared stateless HTTP server (/mcp)
  secondjudge-mcp serve           Alias for http
  secondjudge-mcp --http          Legacy flag for http mode
  secondjudge-mcp evidence init|run|verify <directory> <task>   Opt-in Enhanced Verification
  secondjudge-mcp evidence clean <private-root> [--older-than 7d] [--dry-run]   Remove expired private state for Done tasks from the reviewed repo root
  secondjudge-mcp trajectory-eval --input <runs.jsonl> [options]
                                  Offline guard report; see trajectory-eval --help
  secondjudge-mcp trajectory-hook [options]
                                  Opt-in post-run Stop hook + mini report; see trajectory-hook --help
  secondjudge-mcp trajectory-report --input <observations.jsonl> [options]
                                  Aggregate hook observations; see trajectory-report --help
  secondjudge-mcp connect codex [--transport stdio|http] [--start]
                                  Register one canonical Codex entry using package paths
  secondjudge-mcp update [--check] [--json]
                                  Upgrade a global npm install (--check is read-only)
  secondjudge-mcp --version       Print the package version
  secondjudge-mcp --help          Show this help

Install once, launch either way:
  npm install -g secondjudge-mcp@latest
  npx -y secondjudge-mcp@latest

Modes:
  stdio (default)  Speaks MCP over stdin/stdout. Best for one desktop/agent
                   client; the client manages the process lifecycle.
  http             Speaks stateless Streamable HTTP at /mcp plus GET /health.
                   One process serves many concurrent users/clients; put a
                   reverse proxy or load balancer in front for public use.

HTTP configuration (environment):
  HOST, PORT                      Bind address (default 127.0.0.1:8080)
  SECONDJUDGE_MCP_AUTH_TOKEN          Bearer token; required when HOST is non-loopback
  SECONDJUDGE_MCP_MAX_CONCURRENCY     Max simultaneous requests (default 16)
  SECONDJUDGE_MCP_PATH_TOKEN=1        Also accept /mcp/<token> (opt-in)

Enhanced Verification (environment):
  SECONDJUDGE_ENHANCED_VERIFICATION=true   Enable the evidence CLI (disabled by default)
  SECONDJUDGE_EVIDENCE_SHARING=local|cloud  Allow collected evidence to reach your provider (default local)
  SECONDJUDGE_REQUIRE_ZDR=true             Require ZDR routing (OpenRouter; Vercel also needs
                                           SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true)

The same install exposes both modes: choose stdio or http at launch time.
`;

if (args[0] !== "evidence" && wantsHelp) {
  process.stdout.write(HELP);
  process.exit(0);
}
if (args[0] !== "evidence" && wantsVersion) {
  process.stdout.write(packageVersion() + "\n");
  process.exit(0);
}

if (args[0] === "evidence") {
  const { evidenceCli } = await import("./evidence.js");
  process.exitCode = await evidenceCli(args.slice(1));
} else {
  await startServer();
}

async function startServer() {
  // Enable Node's built-in compile cache before loading the MCP SDK/server so
  // repeated stdio spawns reuse compiled bytecode. Feature-detected for older
  // Node 22.x lines; failures (read-only temp, policy) are harmless.
  try {
    const mod = nodeModule as typeof nodeModule & { enableCompileCache?: () => unknown };
    if (typeof mod.enableCompileCache === "function") mod.enableCompileCache();
  } catch {}

  const positional = args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.toLowerCase());
  const wantsHttp =
    args.includes("--http") ||
    positional.includes("http") ||
    positional.includes("serve") ||
    (!args.includes("--stdio") && !positional.includes("stdio") && process.env.SECONDJUDGE_MCP_TRANSPORT?.toLowerCase() === "http");

  if (wantsHttp) {
    const [{ serveHttp }, { createServer, MODEL, MODEL_STATUS }] = await Promise.all([
      import("./http.js"),
      import("./server.js"),
    ]);
    const { url } = await serveHttp(createServer);
    console.error(`[secondjudge-mcp] ready — model ${MODEL} (${MODEL_STATUS}), stateless HTTP at ${url}`);
  } else {
    const [{ serveStdio }, { createServer, MODEL, MODEL_STATUS }] = await Promise.all([
      import("@modelcontextprotocol/server/stdio"),
      import("./server.js"),
    ]);
    serveStdio(createServer);
    console.error(`[secondjudge-mcp] ready - model ${MODEL} (${MODEL_STATUS})`);
  }
}
}
