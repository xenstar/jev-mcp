# Private evidence and local review

**Enhanced Verification** is an optional, off-by-default feature for tasks that need stronger proof that checks actually ran. It provides the separate `secondjudge-mcp evidence` command, which runs trusted checks locally in a protected task directory outside the repository and writes a signed receipt. `secondjudge-mcp evidence verify` can check that receipt offline before you accept a task.

Enable it with:

```sh
export SECONDJUDGE_ENHANCED_VERIFICATION=true
```

What stays the same:

- Standard MCP tool behavior is unchanged, and existing MCP calls still use your configured provider.
- This CLI adds no filesystem or execution tools to the MCP server.
- Use it only in a trusted Git working tree. Checks run with your account privileges and may use the network.

## Quick start

### 1. Create a private task directory

From the repository root, before editing, run:

```sh
secondjudge-mcp evidence init /absolute/private/T-1 T-1
```

Choose a new directory under a protected parent outside the checkout (on Windows, for example, `C:\Private\T-1`). Keep one directory per task and restrict access with OS permissions. The command creates a signing key, a verification key, and a `policy.json` containing the repository, task, base commit, and `target`. For work that is already committed, pin the full starting commit ID.

### 2. Fill in the policy

Keep the generated fields and fill in the rest. Example fields:

```json
{
  "target": "commit",
  "request": "Reject blank parser input",
  "claims": ["The parser test covers blank input"],
  "checks": [["/usr/bin/node", "--test", "test/parser.test.mjs"]],
  "files": []
}
```

Choose the target that matches the job:

- `"target": "working-tree"` (the default) reviews tracked, staged, and non-ignored new files in the working tree.
- `"target": "commit"` is recommended for completion or merge approval. It reviews the staged index and requires a clean working tree with no unstaged changes and no non-ignored untracked files. A file used by a check but left untracked is rejected in commit mode instead of silently passing the working-tree check.

After committing the exact tree you want reviewed, rerun `run` and `verify`. The receipt is bound to the candidate HEAD and tree.

### 3. Add checks and optional file comparisons

Use the absolute executable path for each trusted command, with arguments as separate strings. To compare an installed copy, add an entry to `files`:

```json
{ "root": "/absolute/installed/skill", "file": "SKILL.md", "matches": "skills/demo/SKILL.md" }
```

The optional `matches` path is relative to the repository. A mismatch stops the run.

### 4. Run checks and verify the receipt

```sh
secondjudge-mcp evidence run /absolute/private/T-1 T-1
secondjudge-mcp evidence verify /absolute/private/T-1 T-1
```

For a completion hook, **require exit 0 from `verify`** immediately before accepting the task. Verification repeats the snapshot and checks the signed receipt offline.

| Exit code | Meaning |
| --- | --- |
| `0` | Checks passed and the model review approved the result. |
| `2` | Local checks passed; claims still await review (for example, no local model and no cloud permission). |
| `1` | Something needs investigation. |

Only a successful checks run plus an approved model review yields exit 0 from `run` or `verify`. `init` is setup only: it does not install a harness hook or change Backlog status.

Cloud receipts bind the provider, requested model, ZDR requirement and enforcement, and endpoint route. Changing any of those makes an older cloud approval fail verification, so rerun the checks.

## Review choices

### Local only (default)

Add `"local": {"port": 8123, "model": "your-model"}` to the policy for local claim and patch review. Without a local model and cloud permission, the CLI issues a checks-only receipt (exit 2).

### Cloud, explicitly permitted

Set `SECONDJUDGE_EVIDENCE_SHARING=cloud` to let the evidence CLI use your configured MCP provider when no policy `local` model is set. Collected diff, check output, and selected files may leave the machine after the CLI's secret and path filters. Use a provider approved for your code.

To require zero-data-retention routing, set `SECONDJUDGE_REQUIRE_ZDR=true`:

- OpenRouter receives `provider.zdr: true`.
- Vercel additionally needs `SECONDJUDGE_VERCEL_ZERO_DATA_RETENTION=true`.
- Unsupported providers are refused before transfer.

ZDR limits routine storage, not processing. OpenRouter account privacy settings still govern its documented retention exceptions.

### Routing ordinary MCP judgments locally

Separately from the evidence CLI, launch the MCP server with `SECONDJUDGE_PROVIDER=local`, `SECONDJUDGE_LOCAL_PORT=8123`, and `SECONDJUDGE_MCP_MODEL=your-model`.

Both local routes need a trusted local service implementing `POST http://127.0.0.1:8123/decisions` with `{model, state, questions}` in and `{answers}` out, using the Jev-compatible Decisions format. A generic chat endpoint needs an adapter.

In local mode, the client sends no provider key, rejects redirects, and has no cloud fallback. Check the local service's own logging and network policy. Local MCP mode rejects attachments. The evidence policy controls the CLI independently of server settings.

## Retention and cleanup

Keep one protected directory per task and remove expired task directories explicitly.

From the reviewed Git root, preview cleanup with:

```sh
secondjudge-mcp evidence clean /absolute/private --older-than 7d --dry-run
```

The default is seven days after the latest recorded completion, task update, or evidence modification. Omit `--dry-run` to delete eligible private state. Cleanup requires one matching `Done` task in `backlog/tasks` or `.backlog/tasks` and a valid UTC timestamp. It preserves active, reopened, missing, ambiguous, busy, and unrelated state. For a separate board, set `SECONDJUDGE_BACKLOG_ROOT` to the absolute project directory containing `backlog/` and `SECONDJUDGE_EVIDENCE_REPO` to the absolute reviewed Git root. Receipt validity remains **15 minutes**; cleanup is a separate maintenance action. See [OpenCode signed completion](../examples/opencode-gate/README.md#signed-completion).

## Scope and limits

The CLI checks:

- Changes since the pinned base, including non-ignored new files in working-tree mode and the staged index in commit mode.
- The index fingerprint, selected files, and actual check exit codes and output.

It rejects common sensitive paths and secret patterns, binary changes, unsafe paths, excessive input, and some zero-test summaries. Detection is heuristic. Review output can include source, paths, arguments, and logs, so keep secrets out of commands and files.

The receipt retains hashes, check exits, snapshot metadata, time, and outcome; raw logs stay out of it. Reconcile files with both staged and unstaged edits first; commit mode additionally refuses any unstaged or non-ignored untracked file. Receipts expire after 15 minutes.

Current limits include 64 changed files, 12 extra files, 8 checks, 120 seconds per check, and 50,000 characters per patch or review item. Split larger changes for review.

With Enhanced Verification off, no collection work runs. Offline `verify` stays local and makes no model call. Enabling evidence collection adds snapshot, hashing, and check time (a small Windows one-file test added about 2.5 seconds for `run` plus `verify` over a direct check). Accuracy gains have not been benchmarked; compare both modes on your own tasks before relying on auto-approval.

## Trust boundary

Use only trusted projects, Git configuration, checks, policies, and local services. Checks run with your account privileges and may use the network.

A process with access to the signing key or verifier can undermine the receipt. Use an isolated runner and protected state for stronger assurance. Changes outside the snapshot (ignored outputs, remote services, database state, and deployments) need their own checks. Passing checks cannot establish test coverage or model accuracy.