#!/usr/bin/env node
// Builds a secondjudge_gate packet from real command output.
// Counts and exit codes are extracted and asserted before any output is written.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;
const PLACEHOLDER_RE = /{([A-Za-z0-9_]+)}/g;
const IDENTIFIER_RE = /^[A-Za-z0-9_]+$/;

export class PreflightError extends Error {
  constructor(message) {
    super(message);
    this.name = "PreflightError";
  }
}

export function escapeNonAscii(value) {
  return String(value).replace(/[^\x00-\x7f]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function asciiJson(value) {
  return escapeNonAscii(JSON.stringify(value, null, 2));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireObject(value, label) {
  if (!isPlainObject(value)) throw new PreflightError(label + " must be a JSON object.");
  return value;
}

function requireNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PreflightError(label + " must be a non-empty string.");
  }
  return value;
}

function normalizeNewlines(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n");
}

function isCommandSpec(value) {
  return (
    (typeof value === "string" && value.trim() !== "") ||
    (Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string"))
  );
}

function formatCommand(command) {
  if (Array.isArray(command)) {
    return command.map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part)).join(" ");
  }
  return command;
}

function runCommand(command, label) {
  if (!isCommandSpec(command)) {
    throw new PreflightError('Check "' + label + '" needs a non-empty command string or string array.');
  }
  const options = {
    cwd: process.cwd(),
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: MAX_CAPTURE_BYTES,
  };
  const result = Array.isArray(command)
    ? spawnSync(command[0], command.slice(1), { ...options, shell: false })
    : spawnSync(command, { ...options, shell: true });
  if (result.error) {
    throw new PreflightError('Check "' + label + '" command could not start: ' + result.error.message);
  }
  const stdout = normalizeNewlines(result.stdout);
  const stderr = normalizeNewlines(result.stderr);
  return {
    stdout,
    stderr,
    output: [stdout, stderr].filter((part) => part.length > 0).join("\n"),
    exitCode: typeof result.status === "number" ? result.status : null,
    signal: result.signal ?? null,
  };
}

function expectedExitCodes(value, label) {
  const expected = value === undefined ? [0] : Array.isArray(value) ? value : [value];
  if (expected.length === 0 || expected.some((code) => !Number.isInteger(code))) {
    throw new PreflightError('Check "' + label + '" has an invalid expectExit; use an integer or array of integers.');
  }
  return expected;
}

function checkExit(run, value, label) {
  const expected = expectedExitCodes(value, label);
  if (run.exitCode === null || !expected.includes(run.exitCode)) {
    const signal = run.signal ? " (signal " + run.signal + ")" : "";
    throw new PreflightError(
      'Check "' + label + '" command exited with code ' + (run.exitCode === null ? "null" : run.exitCode) + signal +
        "; expected " + expected.join(" or ") + ". No packet written.",
    );
  }
}

function renderClaim(template, values, label) {
  requireNonEmptyString(template, 'Claim "' + label + '"');
  return template.replace(PLACEHOLDER_RE, (_match, name) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) {
      throw new PreflightError('Claim "' + label + '" references unknown placeholder {' + name + "}.");
    }
    return String(values[name]);
  });
}

function formatCommandEvidence(command, run) {
  return "$ " + formatCommand(command) + "\n" + (run.output.length > 0 ? run.output : "(no output)") +
    "\n[exit code: " + (run.exitCode === null ? "null" : run.exitCode) + "]";
}

function extractValues(entry, run) {
  const extracted = {};
  if (entry.extract === undefined) return extracted;
  requireObject(entry.extract, 'Check "' + entry.id + '" extract');
  for (const [name, pattern] of Object.entries(entry.extract)) {
    if (!IDENTIFIER_RE.test(name)) {
      throw new PreflightError('Check "' + entry.id + '" extract field "' + name + '" must be an identifier.');
    }
    if (typeof pattern !== "string" || pattern === "") {
      throw new PreflightError('Check "' + entry.id + '" extract pattern for "' + name + '" must be a non-empty string.');
    }
    let regex;
    try {
      regex = new RegExp(pattern, "m");
    } catch (error) {
      throw new PreflightError('Check "' + entry.id + '" has an invalid extract regex for "' + name + '": ' + error.message);
    }
    const match = regex.exec(run.output);
    if (!match) {
      throw new PreflightError(
        'Check "' + entry.id + '" could not extract "' + name + '" from command output using /' + pattern + '/m.',
      );
    }
    const value = match[1] !== undefined ? match[1] : match[0];
    extracted[name] = normalizeNewlines(value).trim();
  }
  return extracted;
}

function checkExpectations(entry, extracted) {
  if (entry.expect === undefined) return;
  requireObject(entry.expect, 'Check "' + entry.id + '" expect');
  for (const [name, expected] of Object.entries(entry.expect)) {
    if (!Object.prototype.hasOwnProperty.call(extracted, name)) {
      throw new PreflightError(
        'Check "' + entry.id + '" expect references "' + name + '", but extract did not define it.',
      );
    }
    const actual = extracted[name];
    if (String(actual) !== String(expected)) {
      throw new PreflightError(
        'Check "' + entry.id + '" expected ' + name + "=" + JSON.stringify(expected) +
          " but extracted " + JSON.stringify(actual) + ". No packet written.",
      );
    }
  }
}

function checkFiles(files, claims, evidence, ids) {
  if (files === undefined) return;
  if (!Array.isArray(files)) throw new PreflightError("Spec files must be an array.");
  for (const rawEntry of files) {
    const entry = requireObject(rawEntry, "File check");
    const id = requireNonEmptyString(entry.id, "File check id");
    if (ids.has(id)) throw new PreflightError('Duplicate id "' + id + '".');
    ids.add(id);
    const path = requireNonEmptyString(entry.path, 'File check "' + id + '" path');
    const absolutePath = resolve(process.cwd(), path);
    let buffer;
    try {
      buffer = readFileSync(absolutePath);
    } catch (error) {
      throw new PreflightError('File check "' + id + '" could not read "' + path + '": ' + error.message);
    }
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw new PreflightError('File check "' + id + '" failed: "' + path + '" is not valid UTF-8.');
    }
    if (text.includes("\uFFFD")) {
      throw new PreflightError('File check "' + id + '" failed: "' + path + '" contains a U+FFFD replacement character.');
    }
    const contains = entry.contains ?? [];
    const notContains = entry.notContains ?? [];
    if (!Array.isArray(contains) || contains.some((item) => typeof item !== "string" || item === "")) {
      throw new PreflightError('File check "' + id + '" contains must be an array of non-empty strings.');
    }
    if (!Array.isArray(notContains) || notContains.some((item) => typeof item !== "string" || item === "")) {
      throw new PreflightError('File check "' + id + '" notContains must be an array of non-empty strings.');
    }
    for (const required of contains) {
      if (!text.includes(required)) {
        throw new PreflightError(
          'File check "' + id + '" failed: "' + path + '" does not contain ' +
            JSON.stringify(escapeNonAscii(required)) + ".",
        );
      }
    }
    for (const forbidden of notContains) {
      if (text.includes(forbidden)) {
        throw new PreflightError(
          'File check "' + id + '" failed: "' + path + '" contains forbidden text ' +
            JSON.stringify(escapeNonAscii(forbidden)) + ".",
        );
      }
    }
    const lines = [
      "File check: " + path,
      "valid UTF-8: true",
      "no U+FFFD replacement character: true",
      ...contains.map((item) => "contains " + JSON.stringify(item) + " (" + escapeNonAscii(item) + "): true"),
      ...notContains.map((item) => "does not contain " + JSON.stringify(item) + " (" + escapeNonAscii(item) + "): true"),
    ];
    evidence.push({ id, text: lines.join("\n") });
    if (entry.claim !== undefined) {
      claims.push(renderClaim(entry.claim, { path, exitCode: "0" }, id));
    }
  }
}

function checkEvidence(entries, evidence, ids) {
  if (entries === undefined) return;
  if (!Array.isArray(entries)) throw new PreflightError("Spec evidence must be an array.");
  for (const rawEntry of entries) {
    const entry = requireObject(rawEntry, "Evidence item");
    const id = requireNonEmptyString(entry.id, "Evidence item id");
    if (ids.has(id)) throw new PreflightError('Duplicate id "' + id + '".');
    ids.add(id);
    if (entry.text !== undefined) {
      if (entry.command !== undefined) {
        throw new PreflightError('Evidence item "' + id + '" must provide either text or command, not both.');
      }
      evidence.push({ id, text: requireNonEmptyString(entry.text, 'Evidence item "' + id + '" text') });
      continue;
    }
    const run = runCommand(entry.command, id);
    checkExit(run, entry.expectExit, id);
    evidence.push({ id, text: formatCommandEvidence(entry.command, run) });
  }
}

function checkDiff(diff, evidence, ids) {
  if (diff === undefined || diff === null || diff === false) return undefined;
  let entry;
  if (isCommandSpec(diff)) {
    entry = { command: diff, expectExit: 0 };
  } else {
    entry = requireObject(diff, "Spec diff");
    if (!isCommandSpec(entry.command)) {
      throw new PreflightError("Spec diff needs a command string or string array.");
    }
  }
  if (ids.has("diff")) throw new PreflightError('Duplicate id "diff" for diff evidence.');
  ids.add("diff");
  const run = runCommand(entry.command, "diff");
  checkExit(run, entry.expectExit, "diff");
  if (run.output.trim() === "") throw new PreflightError("Diff command produced empty output.");
  evidence.push({ id: "diff", text: formatCommandEvidence(entry.command, run) });
  return run.output;
}

function collectTests(tests, evidence) {
  if (tests === undefined) return undefined;
  if (!Array.isArray(tests) || tests.some((id) => typeof id !== "string" || id === "")) {
    throw new PreflightError("Spec tests must be an array of evidence/claim ids.");
  }
  if (tests.length === 0) return undefined;
  const byId = new Map(evidence.map((item) => [item.id, item]));
  const parts = tests.map((id) => {
    const item = byId.get(id);
    if (!item) throw new PreflightError('Spec tests references unknown id "' + id + '".');
    return item.text;
  });
  return parts.join("\n\n");
}

export function buildPacket(rawSpec) {
  const spec = requireObject(rawSpec, "Spec");
  const request = requireNonEmptyString(spec.request, "Spec request");
  const claims = [];
  const evidence = [];
  const ids = new Set();

  if (spec.claims !== undefined && !Array.isArray(spec.claims)) {
    throw new PreflightError("Spec claims must be an array.");
  }
  for (const rawEntry of spec.claims ?? []) {
    const entry = requireObject(rawEntry, "Claim");
    const id = requireNonEmptyString(entry.id, "Claim id");
    if (ids.has(id)) throw new PreflightError('Duplicate id "' + id + '".');
    ids.add(id);
    const run = runCommand(entry.command, id);
    checkExit(run, entry.expectExit, id);
    const extracted = extractValues(entry, run);
    checkExpectations(entry, extracted);
    const values = {
      ...extracted,
      exitCode: run.exitCode === null ? "null" : String(run.exitCode),
    };
    claims.push(renderClaim(entry.claim, values, id));
    evidence.push({ id, text: formatCommandEvidence(entry.command, run) });
  }

  checkFiles(spec.files, claims, evidence, ids);
  checkEvidence(spec.evidence, evidence, ids);
  const diff = checkDiff(spec.diff, evidence, ids);

  if (claims.length === 0) {
    throw new PreflightError("Spec must produce at least one claim (add claims[] or a files[] entry with claim).");
  }
  if (evidence.length === 0) {
    throw new PreflightError("Spec must produce at least one evidence item.");
  }
  const tests = collectTests(spec.tests, evidence);
  const packet = { request, claims, evidence };
  if (diff !== undefined) packet.diff = diff;
  if (tests !== undefined) packet.tests = tests;
  return packet;
}

function usage() {
  return [
    "Usage: node scripts/gate-preflight.mjs <spec.json> --out <packet.json>",
    "",
    "Runs declared commands, validates extracted values and exit codes, and writes an",
    "ASCII-safe JSON packet for secondjudge_gate only when every check passes.",
  ].join("\n");
}

function parseArgs(argv) {
  let specPath;
  let outPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--out") {
      if (outPath !== undefined || i + 1 >= argv.length) throw new PreflightError("--out needs one path.");
      outPath = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) {
      if (outPath !== undefined) throw new PreflightError("--out was provided twice.");
      outPath = arg.slice("--out=".length);
      continue;
    }
    if (arg.startsWith("-")) throw new PreflightError("Unknown option: " + arg);
    if (specPath !== undefined) throw new PreflightError("Unexpected argument: " + arg);
    specPath = arg;
  }
  if (specPath === undefined || outPath === undefined || outPath === "") {
    throw new PreflightError(usage());
  }
  return { specPath, outPath };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const specPath = resolve(process.cwd(), args.specPath);
  const outPath = resolve(process.cwd(), args.outPath);
  let rawSpec;
  try {
    rawSpec = JSON.parse(readFileSync(specPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new PreflightError('Could not read spec "' + args.specPath + '": ' + error.message);
  }
  const packet = buildPacket(rawSpec);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, asciiJson(packet) + "\n", "utf8");
  console.log("Wrote gate packet: " + args.outPath + " (" + packet.claims.length + " claims, " +
    packet.evidence.length + " evidence items)");
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isMainModule()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write("gate-preflight: " + escapeNonAscii(message) + "\n");
    process.exitCode = 1;
  }
}
