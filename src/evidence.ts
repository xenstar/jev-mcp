import { closedBy, taskMetadata } from "./task-retention.js";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { askLocal, localError } from "./local.js";
import { basename, dirname, isAbsolute, join } from "node:path";
import { hash, inside, inspect, policySchema, repoHead, requireProof, Review, runChecks, snapshot, type Policy } from "./collector.js";
import { ConfigError, enhancedVerificationEnabled, evidenceSharingMode, requireZdr, zdrEnforced, zdrEnforcementError } from "./config.js";
import { configuredModel } from "./env.js";

const stale = "Evidence changed or expired. Run the checks again.";
const invalid = "Missing or invalid receipt. Run the checks again.";
const create = { flag: "wx", mode: 0o600 };
function read(path: string) {
  const stat = lstatSync(path);
  requireProof(stat.isFile() && stat.nlink === 1 && stat.size <= 128_000, "Check private state files.");
  return readFileSync(path, "utf8");
}

type Approval = { status: "approved"; confirmed: number; review: "local" | "cloud"; provider: string; model: string; route?: CloudRoute };
type Verdict = { status: "checks_only"; confirmed: 0 } | Approval;

type CloudRoute = { provider: string; requestedModel: string; requireZdr: boolean; zdr: boolean; endpoint: string };

function cloudRoute(provider: string, requestedModel: string): CloudRoute {
  const env = process.env;
  const endpoint = provider === "openrouter" ? (env.SECONDJUDGE_OPENROUTER_BASE_URL || "https://openrouter.ai/api")
    : provider === "openai-decisions" || provider === "compatible" ? (env.SECONDJUDGE_API_BASE_URL ?? "")
    : provider === "typesafe" ? (env.TYPESAFE_BASE_URL ?? "")
    : provider === "cloudflare" ? "https://api.cloudflare.com/client/v4"
    : provider === "vercel" ? "https://ai-gateway.vercel.sh/v4/ai/evaluation-model" : "";
  return { provider, requestedModel, requireZdr: requireZdr(env), zdr: zdrEnforced(provider, env), endpoint: hash(endpoint.trim()) };
}

function gateReview(policy: Policy, result: any, review: Approval["review"], provider: string, model: string, route?: CloudRoute): Approval {
  const confirmed = result.verification?.summary?.verified;
  const issues = policy.claims.flatMap((_, i) => {
    const claim = result.verification?.results?.[i];
    return claim?.action === "auto" && claim.verdict === "verified" ? [] : [i + 1];
  });
  requireProof(result.truncated === false, "Incomplete evidence. Check the review limits and split the change.");
  requireProof(!issues.length && confirmed === policy.claims.length,
    "Review the evidence for claim numbers: " + issues.join(", ") + ".");
  requireProof(result.action === "auto",
    `${review === "cloud" ? "Cloud" : "Local"} patch review needs attention. Inspect the change and required checks.`);
  return { status: "approved", confirmed, review, provider,
    model: typeof result.model === "string" && result.model ? result.model : model, ...(route ? { route } : {}) };
}

async function judge(policy: Policy, before: ReturnType<typeof snapshot>, checks: ReturnType<typeof runChecks>): Promise<Verdict> {
  if (!policy.local && evidenceSharingMode() !== "cloud") return { status: "checks_only", confirmed: 0 };
  const tests = inspect(checks.map(({ output }, i) =>
    `Check ${i + 1} ${JSON.stringify(policy.checks[i])}, exit 0:\n${output}`).join("\n"));
  const { evaluateGate } = await import("./server.js");
  const input = { request: policy.request, claims: policy.claims, tests, diff: before.diff,
    evidence: [{ id: "patch", text: before.diff }, { id: "checks", text: tests },
      ...before.extra.map(({ id, text }) => ({ id, text }))] };

  if (policy.local) {
    const { model, port } = policy.local;
    const response = await evaluateGate(input, async (state, questions) => {
      try { return await askLocal(port, model, state, questions); }
      catch { throw new Review(localError); }
    });
    return gateReview(policy, JSON.parse(response.content[0].text), "local", "local", model);
  }

  // Explicit cloud permission. Resolve and validate the route before any
  // evidence is sent; unsupported ZDR requirements fail closed here.
  let providerModule: typeof import("./provider.js");
  let provider: string;
  let model: string;
  try {
    providerModule = await import("./provider.js");
    provider = providerModule.resolveDecisionProvider();
    if (provider === "local") {
      throw new Review("SECONDJUDGE_EVIDENCE_SHARING=cloud requires a cloud provider. Configure policy.local for loopback review.");
    }
    const zdrProblem = zdrEnforcementError(provider);
    if (zdrProblem) throw new Review(zdrProblem);
    model = configuredModel();
  } catch (error) {
    if (error instanceof Review || error instanceof ConfigError) throw error;
    if (error instanceof Error && error.message.startsWith("SECONDJUDGE_")) throw new Review(error.message);
    throw new Review("Cloud review needs provider setup. Check your configured provider and model.");
  }
  let response;
  try {
    response = await evaluateGate(input, (state, questions, signal) =>
      providerModule.askDecisionModel(state, questions, model, signal));
  } catch (error) {
    if (error instanceof Review || error instanceof ConfigError) throw error;
    throw new Review("Cloud review failed. Check provider configuration and connectivity.");
  }
  return gateReview(policy, JSON.parse(response.content[0].text), "cloud", provider, model, cloudRoute(provider, model));
}

function init(dir: string, repo: string, task: string) {
  const base = repoHead(repo);
  mkdirSync(dir, { mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(join(dir, "sign.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), create);
  writeFileSync(join(dir, "verify.pem"), publicKey.export({ type: "spki", format: "pem" }), create);
  writeFileSync(join(dir, "policy.json"), JSON.stringify({ task, repo, base, target: "working-tree", request: "", claims: [],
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
  const proof = JSON.parse(payload) as { at: number; identity: string; status: string; confirmed?: number;
    review?: string; provider?: string; model?: string; route?: CloudRoute };
  const age = Date.now() - proof.at;
  requireProof(identity === proof.identity && age >= 0 && age <= 900_000, stale);
  const count = policy.checks.length;
  if (proof.status === "checks_only") {
    console.log(`Second Judge: ${count} local check(s) passed. Claims still need review. No model called.`);
    return 2;
  }
  const localApproval = proof.review === "local" && Boolean(policy.local);
  const cloudApproval = proof.review === "cloud" && evidenceSharingMode() === "cloud";
  requireProof(proof.status === "approved" && proof.confirmed === policy.claims.length &&
    (localApproval || cloudApproval) && typeof proof.provider === "string" && typeof proof.model === "string", invalid);
  if (cloudApproval) {
    let current: CloudRoute;
    try {
      const { resolveDecisionProvider } = await import("./provider.js");
      const provider = resolveDecisionProvider();
      requireProof(provider !== "local", invalid);
      const zdrProblem = zdrEnforcementError(provider);
      requireProof(!zdrProblem, "Review settings changed. Run the checks again.");
      current = cloudRoute(provider, configuredModel());
    } catch (error) {
      if (error instanceof Review || error instanceof ConfigError) throw error;
      throw new Review("Review settings changed or cannot be resolved. Run the checks again.");
    }
    const issued = proof.route;
    requireProof(issued && typeof issued === "object" && issued.provider === current.provider &&
      issued.requestedModel === current.requestedModel && issued.requireZdr === current.requireZdr &&
      issued.zdr === current.zdr && issued.endpoint === current.endpoint,
      "Review settings changed. Run the checks again.");
    console.log(`Second Judge: approved by cloud review (${proof.provider}/${proof.model}). ${count} check(s) passed; ${proof.confirmed} claim(s) confirmed. Receipt ${hash(payload).slice(0, 16)}.`);
  } else {
    console.log(`Second Judge: approved by local review. ${count} check(s) passed; ${proof.confirmed} claim(s) confirmed. Receipt ${hash(payload).slice(0, 16)}.`);
  }
  return 0;
}

const stateFiles = ["policy.json", "receipt.json", "sign.pem", "verify.pem"];

function eligible(dir: string, entries: string[], repo: string, board: string, cutoff: number) {
  try {
    if (!["policy.json", "sign.pem", "verify.pem"].every(file => entries.includes(file))) return false;
    for (const file of entries) {
      if (!stateFiles.includes(file)) return false;
      const stat = lstatSync(join(dir, file));
      if (!stat.isFile() || stat.nlink !== 1 || stat.mtimeMs > cutoff) return false;
    }
    const policy = JSON.parse(read(join(dir, "policy.json")));
    return policy?.repo === repo && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(policy.base) &&
      read(join(dir, "sign.pem")).startsWith("-----BEGIN PRIVATE KEY-----") &&
      read(join(dir, "verify.pem")).startsWith("-----BEGIN PUBLIC KEY-----") &&
      closedBy(board, policy.task, cutoff);
  } catch { return false; }
}

function clean(args: string[]) {
  let pathArg: string | undefined;
  let days = 7;
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--older-than") {
      const match = args[++i]?.match(/^(0|[1-9]\d{0,4})d$/);
      requireProof(match, "Use --older-than <days>d, for example 7d.");
      days = Number(match[1]);
    }
    else if (arg.startsWith("--") || pathArg) throw new Review("Usage: evidence clean <absolute private root> [--older-than 7d] [--dry-run]");
    else pathArg = arg;
  }
  requireProof(pathArg && isAbsolute(pathArg), "Usage: evidence clean <absolute private root> [--older-than 7d] [--dry-run]");
  const rootStat = lstatSync(pathArg, { throwIfNoEntry: false });
  requireProof(rootStat && rootStat.isDirectory() && !rootStat.isSymbolicLink(), "Use an existing non-link private root directory.");
  const root = realpathSync(pathArg);
  const repo = realpathSync(process.cwd());
  requireProof(!inside(repo, root) && !inside(root, repo), "Use a private root outside the repository.");
  const board = process.env.SECONDJUDGE_BACKLOG_ROOT ?? repo;
  requireProof(isAbsolute(board) && lstatSync(board).isDirectory(), "Use an absolute Backlog project root.");
  if (realpathSync(board) !== repo) {
    const expected = process.env.SECONDJUDGE_EVIDENCE_REPO;
    requireProof(expected && isAbsolute(expected) && realpathSync(expected) === repo,
      "For an external board set SECONDJUDGE_EVIDENCE_REPO to the reviewed repository root.");
  }
  const top = readdirSync(root);
  requireProof(!top.some(name => stateFiles.includes(name)), "Pass the parent directory that contains private task directories.");
  const cutoff = Date.now() - days * 86_400_000;
  let removed = 0;
  let kept = 0;
  for (const name of top.sort()) {
    const dir = join(root, name);
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) { kept++; continue; }
    const real = realpathSync(dir);
    requireProof(inside(root, real), "A child directory escapes the private root.");
    // Leave unrelated and active directories untouched. Recheck after locking.
    if (!eligible(dir, readdirSync(dir), repo, board, cutoff)) { kept++; continue; }
    const lock = join(dir, "busy");
    if (!dryRun) {
      try { mkdirSync(lock); } catch { kept++; continue; }
      try {
        const entries = readdirSync(dir).filter(file => file !== "busy");
        if (!eligible(dir, entries, repo, board, cutoff)) { kept++; continue; }
        for (const file of entries) unlinkSync(join(dir, file));
      } finally { rmdirSync(lock); }
      rmdirSync(dir);
    }
    console.log(`Second Judge: ${dryRun ? "would remove" : "removed"} expired private state: ${name}`);
    removed++;
  }
  const noun = removed === 1 ? "directory" : "directories";
  console.log(`Second Judge: ${dryRun ? "dry run would remove" : "removed"} ${removed} expired private state ${noun}; kept ${kept}.`);
  return 0;
}

export async function evidenceCli(args: string[]) {
  try {
    requireProof(enhancedVerificationEnabled(),
      "Enhanced Verification is disabled. Set SECONDJUDGE_ENHANCED_VERIFICATION=true to enable the evidence CLI.");
    if (args[0] === "clean") return clean(args.slice(1));
    const [mode, path, task] = args;
    const completion = mode === "verify" && args.length === 4 && args[3] === "--completion";
    requireProof((args.length === 3 || completion) && ["init", "run", "verify"].includes(mode) && isAbsolute(path) && task.trim(),
      "Usage: evidence init|run|verify <absolute private directory> <task>, or evidence clean <absolute private root> [--older-than 7d] [--dry-run]");
    const repo = realpathSync(process.cwd());
    if (mode === "init") {
      requireProof(!inside(repo, join(realpathSync(dirname(path)), basename(path))), "Use a directory outside the repository.");
      init(path, repo, task);
      return 0;
    }
    if (completion) {
      const board = process.env.SECONDJUDGE_BACKLOG_ROOT ?? repo;
      requireProof(isAbsolute(board) && lstatSync(board).isDirectory() && taskMetadata(board, task),
        "Missing, ambiguous or mismatched Backlog task. Check the board and task ID.");
    }
    const dir = realpathSync(path);
    requireProof(!inside(repo, dir) && !inside(dir, repo) && !lstatSync(path).isSymbolicLink(), "Use a separate private directory.");
    const lock = join(dir, "busy");
    mkdirSync(lock);
    try {
      const code = await perform(mode, dir, repo, task);
      if (completion && code === 0) console.log(JSON.stringify({ approved: true, task }));
      return code;
    }
    finally { rmdirSync(lock); }
  } catch (e) {
    const reason = e instanceof Review || e instanceof ConfigError
      ? e.message
      : "Check setup, policy, receipt and file access. Rerun after resolving any active check.";
    console.error(`Second Judge: needs review. ${reason}`);
    return 1;
  }
}
