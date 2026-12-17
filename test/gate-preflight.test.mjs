import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "scripts", "gate-preflight.mjs");

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "gate-preflight-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runPreflight(dir, spec, outName = "packet.json") {
  const specPath = join(dir, "spec.json");
  const outPath = join(dir, outName);
  writeFileSync(specPath, JSON.stringify(spec), "utf8");
  const result = spawnSync(process.execPath, [script, specPath, "--out", outPath], {
    cwd: dir,
    encoding: "utf8",
  });
  return { result, outPath, rawPacket: existsSync(outPath) ? readFileSync(outPath, "utf8") : null };
}

test("builds one claim per check with raw evidence, diff, tests, and ASCII-safe JSON", () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, "plugin.js"), "plugin receipt: \u{1F9D1}\u200D\u2696\uFE0F \u2705\n", "utf8");
    const spec = {
      request: "Prove the sample checks.",
      diff: [process.execPath, "-e", "console.log('diff --git a/x b/x\\n+ok')"],
      claims: [
        {
          id: "new-tests",
          claim: "Running the sample tests reports tests {tests}, pass {pass}, fail {fail}.",
          command: [
            process.execPath,
            "-e",
            "console.log('\u2705 tests 5\\npass 5\\nfail 0')",
          ],
          extract: {
            tests: "^.*tests (\\d+)$",
            pass: "^pass (\\d+)$",
            fail: "^fail (\\d+)$",
          },
          expect: { tests: 5, pass: 5, fail: 0 },
          expectExit: 0,
        },
      ],
      files: [
        {
          id: "plugin-utf8",
          path: "plugin.js",
          contains: ["\u{1F9D1}\u200D\u2696\uFE0F", "\u2705"],
          notContains: ["FORBIDDEN"],
          claim: "File {path} is valid UTF-8 and contains the expected receipt emoji.",
        },
      ],
      evidence: [{ id: "note", text: "Plain evidence item." }],
      tests: ["new-tests", "plugin-utf8"],
    };

    const { result, rawPacket } = runPreflight(dir, spec);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Wrote gate packet/);
    assert.equal(rawPacket.includes("\\u2705"), true);
    assert.match(rawPacket, /^[\x00-\x7F]*$/);

    const packet = JSON.parse(rawPacket);
    assert.equal(packet.claims.length, 2);
    assert.equal(packet.claims[0], "Running the sample tests reports tests 5, pass 5, fail 0.");
    assert.equal(packet.claims[1], "File plugin.js is valid UTF-8 and contains the expected receipt emoji.");
    assert.equal(packet.evidence.map((item) => item.id).includes("new-tests"), true);
    assert.equal(packet.evidence.map((item) => item.id).includes("plugin-utf8"), true);
    assert.equal(packet.evidence.map((item) => item.id).includes("note"), true);
    assert.equal(packet.evidence.map((item) => item.id).includes("diff"), true);
    assert.match(packet.diff, /\+ok/);
    assert.match(packet.tests, /tests 5/);
    assert.equal(packet.tests.includes("plugin.js"), true);
    const pluginEvidence = packet.evidence.find((item) => item.id === "plugin-utf8");
    assert.equal(pluginEvidence.text.includes("\u{1F9D1}\u200D\u2696\uFE0F"), true);
    assert.equal(pluginEvidence.text.includes("\u2705"), true);
    assert.equal(pluginEvidence.text.includes("\uFFFD"), false);
  });
});

test("rejects a claimed count that differs from the extracted command output", () => {
  withTempDir((dir) => {
    const spec = {
      request: "Reject mismatched count.",
      claims: [
        {
          id: "new-tests",
          claim: "The sample suite has {tests} tests.",
          command: [process.execPath, "-e", "console.log('tests 5')"],
          extract: { tests: "^tests (\\d+)$" },
          expect: { tests: 6 },
        },
      ],
    };
    const { result, rawPacket } = runPreflight(dir, spec);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expected tests=6/);
    assert.match(result.stderr, /extracted "5"/);
    assert.match(result.stderr, /No packet written/);
    assert.equal(rawPacket, null);
  });
});

test("rejects a nonzero exit code and does not write a packet", () => {
  withTempDir((dir) => {
    const spec = {
      request: "Reject failed command.",
      claims: [
        {
          id: "builder",
          claim: "The build command exited {exitCode}.",
          command: [process.execPath, "-e", "process.stderr.write('boom\\n'); process.exit(3)"],
        },
      ],
    };
    const { result, rawPacket } = runPreflight(dir, spec);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /exited with code 3/);
    assert.match(result.stderr, /expected 0/);
    assert.equal(rawPacket, null);
  });
});

test("rejects files with replacement characters or missing required emoji", () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, "bad-replacement.js"), "bad \uFFFD char\n", "utf8");
    const replacementSpec = {
      request: "Reject replacement character.",
      files: [{ id: "bad-file", path: "bad-replacement.js", claim: "File {path} is valid." }],
    };
    const replacementRun = runPreflight(dir, replacementSpec, "replacement.json");
    assert.equal(replacementRun.result.status, 1);
    assert.match(replacementRun.result.stderr, /U\+FFFD replacement character/);
    assert.equal(replacementRun.rawPacket, null);

    writeFileSync(join(dir, "no-emoji.js"), "plain text only\n", "utf8");
    const emojiSpec = {
      request: "Reject missing emoji.",
      files: [
        {
          id: "missing-emoji",
          path: "no-emoji.js",
          contains: ["\u2705"],
          claim: "File {path} contains the receipt emoji.",
        },
      ],
    };
    const emojiRun = runPreflight(dir, emojiSpec, "emoji.json");
    assert.equal(emojiRun.result.status, 1);
    assert.match(emojiRun.result.stderr, /does not contain/);
    assert.match(emojiRun.result.stderr, /u2705/);
    assert.equal(emojiRun.rawPacket, null);
  });
});
