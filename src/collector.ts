import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";

export class Review extends Error {}
export function requireProof(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Review(reason);
}
export const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const label = z.string().min(1).max(2000).refine(value => value.trim().length > 0);
export const policySchema = z.strictObject({
  repo: label,
  base: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  task: label,
  target: z.enum(["working-tree", "commit"]).default("working-tree"),
  request: label,
  claims: z.array(label).min(1).max(16),
  checks: z.array(z.array(label).min(1).max(32)).min(1).max(8),
  files: z.array(z.strictObject({ root: label, file: label, matches: label.optional() })).max(12).default([]),
  local: z.strictObject({ port: z.number().int().min(1).max(65535), model: label }).optional(),
});
export type Policy = z.infer<typeof policySchema>;

// No inherited provider credentials, shell initialization or Git overrides.
function environment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SYSTEMROOT|WINDIR|PATHEXT|TEMP|TMP|TMPDIR|LANG)$/i.test(key)));
}
function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", ["-c", "core.fsmonitor=false", "--no-pager", ...args], {
    cwd, env: { ...environment(), GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
    timeout: 15000, maxBuffer: 256_000, windowsHide: true,
  });
  requireProof(!result.error && result.status === 0, "Check Git, the pinned base and the size of the change.");
  return new TextDecoder("utf8", { fatal: true }).decode(result.stdout);
}
function samePath(a: string, b: string) {
  // Windows paths are case-insensitive, and realpathSync can preserve
  // different casing from Git's canonicalized output.
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
export function repoHead(repo: string) {
  requireProof(samePath(realpathSync.native(git(repo, "rev-parse", "--show-toplevel").trimEnd()), realpathSync.native(repo)), "Use the Git repository root.");
  return git(repo, "rev-parse", "--verify", "HEAD").trim();
}
export function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

// Best-effort exclusions. Sensitive-path matches stop the check; unmatched text can still be shared only when SECONDJUDGE_EVIDENCE_SHARING=cloud is explicitly set.
const privatePath = /(^|\/)(?:\.git|\.ssh|\.aws|\.gnupg|\.env[^/]*|\.npmrc|\.netrc|id_(?:rsa|ed25519)|[^/]*(?:credentials?|secrets?|private[_-]?key)[^/]*|[^/]+\.(?:pem|key|p12|pfx|kdbx))(?:\/|$)/i;
const privateText = /-----BEGIN [^\n]*PRIVATE KEY-----|\bBearer\s+[a-z0-9._~+/=-]{8,}|(?:api[_-]?key|password|token|secret)["']?\s*[:=]\s*["']?[^\s"']{6,}|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{12,}|:\/\/[^\s/:]+:[^\s/]+@/i;
export function inspect(text: string) {
  requireProof(!privateText.test(text), "Sensitive-looking text found. Remove it or review privately.");
  requireProof(!text.includes("\0") && text.length <= 50_000, "Review binary or oversized evidence manually.");
  return text;
}
function safeParts(file: string) {
  const parts = file.split("/");
  requireProof(!privatePath.test(file) && !/[\\:\x00-\x1f]/.test(file) && parts.every(p => p && !/[. ]$/.test(p)),
    "A path is excluded or unsafe. Inspect the change locally.");
  return parts;
}
function readScoped(root: string, file: string, state: string, deletionAllowed = false) {
  let path = root;
  for (const part of safeParts(file)) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat && deletionAllowed) return null;
    requireProof(stat && !stat.isSymbolicLink(), "Missing file or symbolic link. Check the allowed paths.");
  }
  const stat = lstatSync(path);
  requireProof(stat.isFile() && stat.nlink === 1 && inside(root, realpathSync(path)) && !inside(state, realpathSync(path)),
    "Only regular files inside the selected root are allowed.");
  requireProof(stat.size <= 1_000_000, "A file exceeds the local hashing limit. Review it manually.");
  const bytes = readFileSync(path);
  requireProof(!bytes.includes(0), "Binary change. Review it manually.");
  return { digest: hash(bytes), text: new TextDecoder("utf8", { fatal: true }).decode(bytes) };
}

export function snapshot(policy: Policy, state: string) {
  const { repo, base } = policy;
  const head = repoHead(repo);
  requireProof(!git(repo, "ls-files", "-u"), "Resolve conflicts before checking.");
  const names = (s: string) => s.split("\0").filter(Boolean);
  const options = ["--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=none", "--no-color"];
  const staged = new Set(names(git(repo, "diff", "--cached", ...options, "--name-only", "-z", "HEAD", "--")));
  let tracked: string[];
  let untracked: string[];
  let diff: string;
  if (policy.target === "commit") {
    const unstaged = names(git(repo, "diff", ...options, "--name-only", "-z", "--"));
    requireProof(!unstaged.length, "Commit verification requires all changes to be staged. Stage or remove unstaged files before review.");
    untracked = names(git(repo, "ls-files", "--others", "--exclude-standard", "-z"));
    requireProof(!untracked.length, "Commit verification requires no untracked files. Stage or remove them before review.");
    tracked = names(git(repo, "diff", "--cached", ...options, "--name-only", "-z", base, "--"));
    diff = git(repo, "diff", "--cached", ...options, base, "--");
  } else {
    if (staged.size) {
      const unstaged = names(git(repo, "diff", ...options, "--name-only", "-z", "--"));
      requireProof(!unstaged.some(path => staged.has(path)), "Reconcile staged and working copies of the same file before review.");
    }
    tracked = names(git(repo, "diff", ...options, "--name-only", "-z", base, "--"));
    untracked = names(git(repo, "ls-files", "--others", "--exclude-standard", "-z"));
    diff = git(repo, "diff", ...options, base, "--");
  }
  const paths = [...new Set([...tracked, ...untracked])].sort();
  requireProof(paths.length > 0 && paths.length <= 64, "Provide a nonempty change of at most 64 files against the pinned base.");
  requireProof(!untracked.some(file => staged.has(file) || tracked.includes(file)), "Reconcile deleted and untracked copies before review.");
  const files = paths.map(path => ({ path, data: readScoped(repo, path, state, tracked.includes(path)) }));
  requireProof(!/^Binary files |^GIT binary patch|^[-+]Subproject commit /m.test(diff), "Review binary or submodule changes manually.");
  for (const { path, data } of files) {
    if (untracked.includes(path)) diff = inspect(diff + `\nNew file ${path}:\n${data!.text}\n`);
  }
  requireProof(inspect(diff).trim(), "No reviewable patch. Check the pinned base.");
  const extra = policy.files.map(({ root, file, matches }, i) => {
    requireProof(isAbsolute(root) && !lstatSync(root).isSymbolicLink(), "Allow only absolute non-link roots.");
    requireProof(!privatePath.test(realpathSync(root).split(sep).join("/")), "Private root excluded. Review locally.");
    const data = readScoped(realpathSync(root), file, state)!;
    if (matches) requireProof(data.digest === readScoped(repo, matches, state)!.digest, "An external file differs from its required repository copy.");
    return { id: `file${i}`, digest: data.digest, text: inspect(`${file} SHA256 ${data.digest}\n${data.text}`) };
  });
  const manifest = { head, base, patch: hash(diff), index: hash(git(repo, "diff", "--cached", ...options, "--raw", "--no-abbrev", "-z", "HEAD", "--")),
    files: files.map(({ path, data }) => [hash(path), data?.digest ?? null]), extra: extra.map(f => f.digest) };
  return { manifest, diff, extra };
}

export function runChecks(policy: Policy) {
  return policy.checks.map(([command, ...args], i) => {
    requireProof(isAbsolute(command), "Configure absolute paths to trusted check executables.");
    const result = spawnSync(command, args, { cwd: policy.repo, windowsHide: true, env: environment(),
      timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 50_000, shell: false });
    requireProof(!result.error && result.status === 0, `Check ${i + 1} failed (exit ${result.status ?? "unavailable"}). Inspect it locally and rerun.`);
    const output = inspect(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat([result.stdout, result.stderr])));
    requireProof(output.trim(), `Check ${i + 1} produced no output. Configure a reporting check.`);
    requireProof(!/^\s*(?:(?:#|ℹ)\s*tests\s+0\b|0 tests?\b|no tests? (?:found|collected|ran)\b)/im.test(output),
      `Check ${i + 1} reported no tests. Fix test discovery.`);
    return { exit: result.status, output, digest: hash(output) };
  });
}