import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const serverPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const TOOL_NAMES = [
  "secondjudge_screen",
  "secondjudge_verify",
  "secondjudge_probability",
  "secondjudge_find",
  "secondjudge_rerank",
  "secondjudge_classify",
  "secondjudge_decide",
  "secondjudge_compare",
  "secondjudge_extract",
  "secondjudge_audit",
  "secondjudge_review",
  "secondjudge_gate",
  "secondjudge_trajectory",
];

test("server initialize instructions advertise Ask SJ routing", async () => {
  const client = new Client({ name: "ask-sj-test", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { TYPESAFE_API_KEY: "test-key" },
  });
  await client.connect(transport);
  try {
    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /ask sj/i);
    for (const name of TOOL_NAMES) assert.ok(instructions.includes(name), `missing ${name} in server instructions`);
    assert.equal((await client.listTools()).tools.length, 13);
  } finally {
    await client.close();
  }
});

test("skill, README, and docs document Ask SJ routing for all thirteen tools", () => {
  const skill = read("skills/secondjudge/SKILL.md");
  const reference = read("skills/secondjudge/reference/tools.md");
  const readme = read("README.md");
  const docs = read("docs/TOOLS.md");

  assert.match(skill, /"ask sj"/);
  const skillFrontmatter = skill.split("---")[1] ?? "";
  assert.doesNotMatch(
    skillFrontmatter,
    /^\s*mcpServers\s*:/m,
    "skill frontmatter must not spawn a duplicate MCP server",
  );
  assert.match(readme, /Shortcut: `ask sj`/);
  assert.ok((readme.match(/ask sj/g) ?? []).length >= 13, "README needs an example for every tool");
  for (const name of TOOL_NAMES) {
    assert.ok(skill.includes(name), `missing ${name} in SKILL.md`);
    assert.ok(reference.includes(name), `missing ${name} in reference/tools.md`);
    assert.ok(readme.includes(name), `missing ${name} in README.md`);
    assert.ok(docs.includes(name), `missing ${name} in docs/TOOLS.md`);
  }
});

test("mid-task decision trigger stays synchronized across agent prompt surfaces", () => {
  const surfaces = [
    ["AGENTS.md", read("AGENTS.md"), /before committing to a consequential mid-task choice/i],
    ["install rule", read("docs/install/README.md"), /Before committing to a consequential next step/i],
    ["skill", read("skills/secondjudge/SKILL.md"), /consequential mid-task choice/i],
    ["agent policy", read("skills/secondjudge/reference/agent-policy.md"), /consequential mid-task choice/i],
    ["tool docs", read("docs/TOOLS.md"), /Use it mid-task/i],
    ["server instructions", read("src/server.ts"), /Before committing to a consequential mid-task choice/i],
    ["OpenCode reminder", read("examples/opencode-gate/secondjudge-gate.js"), /Before choosing a consequential next step/i],
  ];

  for (const [name, text, trigger] of surfaces) {
    assert.match(text, trigger, `${name} is missing the mid-task decision trigger`);
    assert.match(text, /secondjudge_decide|call `secondjudge_decide`/, `${name} must route the trigger to secondjudge_decide`);
    assert.match(text, /deterministic/i, `${name} must preserve the deterministic exemption`);
  }
});
