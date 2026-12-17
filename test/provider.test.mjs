import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ask } from "@jkudish/jev-agent-tools";

test("shared wire validator distinguishes a malformed judgment from a failed request", async () => {
  const input = {
    state: "example",
    questions: { decision: { type: "choice", criteria: { yes: "yes", no: "no" } } },
    model: "jev-latest",
    signal: new AbortController().signal,
  };
  const invalid = await ask(input, { transport: {
    name: "fixture",
    async ask() {
      return { answers: { decision: { type: "choice", choice: "yes", probabilities: { yes: 0.1, no: 0.9 } } },
        usage: { input_tokens: 1, output_tokens: 1 }, model: "jev-latest" };
    },
  } });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, "invalid_choice");

  const failed = await ask(input, { transport: { name: "fixture", async ask() { throw new Error("offline"); } } });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "request_failed");
});

test("Vercel ZDR request adds gateway zeroDataRetention only when requested", async () => {
  const providerUrl = new URL("../dist/provider.js", import.meta.url).href;
  const script = `
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({
        answers: { q: { type: "boolean", probability: 0.9 } },
        usage: { inputTokens: 2, outputTokens: 1 },
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    Object.assign(process.env, {
      SECONDJUDGE_PROVIDER: "vercel", AI_GATEWAY_API_KEY: "fixture-key",
      SECONDJUDGE_REQUIRE_ZDR: "true", SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION: "true",
      SECONDJUDGE_MCP_MODEL: "jev-1.16.0",
    });
    const { askDecisionModel } = await import(${JSON.stringify(providerUrl)});
    const input = { sample: "synthetic" };
    const questions = { q: { type: "noul", question: "Is this synthetic?" } };
    const first = await askDecisionModel(input, questions, "jev-1.16.0");
    process.env.SECONDJUDGE_REQUIRE_ZDR = "false";
    process.env.SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION = "false";
    const second = await askDecisionModel(input, questions, "jev-1.16.0");
    console.log(JSON.stringify({ seen, first, second }));
  `;
  const output = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: process.cwd() });
  const { seen, first, second } = JSON.parse(output.stdout);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].url, "https://ai-gateway.vercel.sh/v4/ai/evaluation-model");
  assert.equal(seen[0].headers["ai-model-id"], "typesafe-ai/jev");
  assert.deepEqual(seen[0].body.providerOptions, { gateway: { zeroDataRetention: true } });
  assert.equal(seen[1].body.providerOptions, undefined);
  assert.equal(first.answers.q.noul, 0.9);
  assert.equal(second.answers.q.noul, 0.9);
});
