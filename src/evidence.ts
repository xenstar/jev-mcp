import { generateKeyPairSync, sign, verify } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { askLocal, localError } from "./local.js";
import { basename, dirname, isAbsolute, join } from "node:path";
import { hash, inside, inspect, policySchema, repoHead, requireProof, Review, runChecks, snapshot, type Policy } from "./collector.js";

const stale = "Evidence changed or expired. Run the checks again.";
const invalid = "Missing or invalid receipt. Run the checks again.";
const create = { flag: "wx", mode: 0o600 };
function read(path: string) {
  const stat = lstatSync(path);
  requireProof(stat.isFile() && stat.nlink === 1 && stat.size <= 128_000, "Check private state files.");
  return readFileSync(path, "utf8");
}

async function judge(policy: Policy, before: ReturnType<typeof snapshot>, checks: ReturnType<typeof runChecks>) {
  if (!policy.local) return { status: "checks_only", confirmed: 0 };
  const { model, port } = policy.local;
  const tests = inspect(checks.map(({ output }, i) =>
    `Check ${i + 1} ${JSON.stringify(policy.checks[i])}, exit 0:\n${output}`).join("\n"));
  const { evaluateGate } = await import("./server.js");
  const response = await evaluateGate({ request: policy.request, claims: policy.claims, tests, diff: before.diff,
    evidence: [{ id: "patch", text: before.diff }, { id: "checks", text: tests },
      ...before.extra.map(({ id, text }) => ({ id, text }))] }, async (state, questions) => {
    try { return await askLocal(port, model, state, questions); }
    catch { throw new Review(localError); }
  });
  const result = JSON.parse(response.content[0].text);
  const confirmed = result.verification?.summary?.verified;
  const issues = policy.claims.flatMap((_, i) => {
    const claim = result.verification?.results?.[i];
    return claim?.action === "auto" && claim.verdict === "verified" ? [] : [i + 1];
  });
  requireProof(result.truncated === false, "Incomplete evidence. Check the review limits and split the change.");
  requireProof(!issues.length && confirmed === policy.claims.length,
    "Review the evidence for claim numbers: " + issues.join(", ") + ".");
  requireProof(result.action === "auto", "Local patch review needs attention. Inspect the change and required checks.");
  return { status: "approved", confirmed };
}

function init(dir: string, repo: string, task: string) {
  const base = repoHead(repo);
  mkdirSync(dir, { mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(join(dir, "sign.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), create);
  writeFileSync(join(dir, "verify.pem"), publicKey.export({ type: "spki", format: "pem" }), create);
  writeFileSync(join(dir, "policy.json"), JSON.stringify({ task, repo, base, request: "", claims: [],
    checks: [], files: [] }, null, 2), create);
  console.log("Second Judge: private setup created. Fill in request, claims and checks in policy.json.");
}

async function perform(mode: string, dir: string, repo: string, task: string) {
  const receipt = join(dir, "receipt.json");
  const policyFile = join(dir, "policy.json");
  const publicKey = read(join(dir, "verify.pem"));
  const raw = read(policyFile);
  const parsed = policySchema.safeParse(JSON.parse(raw));
  requireProof(parsed.success, "Check policy.json. Supply task, repository, base, request, claims and checks.");
  const policy = parsed.data;
  requireProof(policy.repo === repo && policy.task === task, "Wrong task or repository. Check the policy.");
  if (mode === "run") rmSync(receipt, { force: true });
  for (const value of [policy.request, ...policy.claims, ...policy.checks.flat(), policy.local?.model ?? ""]) inspect(value);
  const before = snapshot(policy, dir);
  const identity = JSON.stringify({ version: 1, policy: hash(raw), snapshot: before.manifest });
  if (mode === "run") {
    const checks = runChecks(policy);
    const unchanged = () => requireProof(read(policyFile) === raw &&
      JSON.stringify(snapshot(policy, dir).manifest) === JSON.stringify(before.manifest), stale);
    unchanged();
    const verdict = await judge(policy, before, checks);
    unchanged();
    const payload = JSON.stringify({ identity, at: Date.now(), ...verdict,
      checks: checks.map(({ exit, digest }) => ({ exit, digest })) });
    const signature = sign(null, Buffer.from(payload), read(join(dir, "sign.pem"))).toString("base64");
    writeFileSync(receipt, JSON.stringify({ payload, signature }), create);
  }
  requireProof(lstatSync(receipt, { throwIfNoEntry: false })?.isFile(), invalid);
  const { payload, signature } = JSON.parse(read(receipt));
  requireProof(typeof payload === "string" && typeof signature === "string" &&
    verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64")), invalid);
  const proof = JSON.parse(payload);
  const age = Date.now() - proof.at;
  requireProof(identity === proof.identity && age >= 0 && age <= 900_000, stale);
  const count = policy.checks.length;
  if (proof.status === "checks_only") {
    console.log(`Second Judge: ${count} local check(s) passed. Claims still need review. No model called.`);
    return 2;
  }
  requireProof(policy.local && proof.status === "approved" && proof.confirmed === policy.claims.length, invalid);
  console.log(`Second Judge: approved by local review. ${count} check(s) passed; ${proof.confirmed} claim(s) confirmed. Receipt ${hash(payload).slice(0, 16)}.`);
  return 0;
}

export async function evidenceCli(args: string[]) {
  try {
    const [mode, path, task] = args;
    requireProof(args.length === 3 && ["init", "run", "verify"].includes(mode) && isAbsolute(path) && task.trim(),
      "Usage: evidence init|run|verify <absolute private directory> <task>");
    const repo = realpathSync(process.cwd());
    if (mode === "init") {
      requireProof(!inside(repo, join(realpathSync(dirname(path)), basename(path))), "Use a directory outside the repository.");
      init(path, repo, task);
      return 0;
    }
    const dir = realpathSync(path);
    requireProof(!inside(repo, dir) && !inside(dir, repo) && !lstatSync(path).isSymbolicLink(), "Use a separate private directory.");
    const lock = join(dir, "busy");
    mkdirSync(lock);
    try { return await perform(mode, dir, repo, task); }
    finally { rmdirSync(lock); }
  } catch (e) {
    const reason = e instanceof Review ? e.message : "Check setup, policy, receipt and file access. Rerun after resolving any active check.";
    console.error(`Second Judge: needs review. ${reason}`);
    return 1;
  }
}
