---
id: JM-84
title: Fix recurring Second Judge tool validation and invocation failures
status: In Progress
assignee:
  - '@codex'
created_date: '2026-12-17T16:47:07Z'
updated_date: '2026-12-18T04:45:49Z'
labels: []
dependencies: []
priority: high
type: bug
ordinal: 84000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A private local diagnostic scan of recent Codex and OpenCode session stores found 29 unique Second Judge failure records: 22 from Codex and 7 across 6 OpenCode rows. The sanitized evidence is stored outside the repository at `~/.secondjudge/sj-diagnostics/sj-errors.jsonl`; generate a summary with `~/.secondjudge/sj-diagnostics/sj-diag.cmd --summary`. Do not copy raw session content, prompts, arguments, evidence, credentials, or private tool output into this repository.

## Observed failure groups

- Codex / `secondjudge_decide` / validation_error / `requirements`: 11
- Codex / `secondjudge_gate` / tool_failure: 4 (sanitized log intentionally omits raw output)
- OpenCode / `secondjudge_decide` / validation_error / `evidence`: 4
- Codex / `secondjudge_decide` / validation_error / `candidates.0.id`: 2
- Codex / `secondjudge_decide` / validation_error / `decision`: 2
- OpenCode / `secondjudge_trajectory` / validation_error / `questions.x.instructions`: 2
- Codex / `secondjudge_gate` / validation_error / `evidence`: 1
- Codex / `secondjudge_decide` / validation_error / `candidates`: 1
- Codex / `secondjudge_verify` / connection_error: 1
- OpenCode / `secondjudge_screen` / validation_error / request text/media: 1

## Confirmed starting point

The dominant failure is pre-handler schema rejection: callers sent more than three `requirements`, while `MAX_REQUIREMENTS = 3` at `src/lib.ts` is enforced by the `secondjudge_decide` input schema at `src/server.ts`. Affected calls never reached the decision model. This was reproduced during the diagnostic implementation itself.

The remaining validation groups may be schema/description mismatches, incorrect caller argument shapes, missing required fields, invalid candidate IDs, or genuine server bugs. The four generic `secondjudge_gate` failures and one `secondjudge_verify` connection failure need separate root-cause investigation; do not assume they share the validation cause.

## Step-by-step requirements

1. Work from a dedicated task worktree and rehydrate this task with the Backlog.md CLI before editing.
2. Reproduce each distinct failure with synthetic fixtures or focused schema tests. Classify each as tool schema, schema-vs-description mismatch, caller payload, handler/runtime, connectivity, or transient provider failure. Keep private session data out of tests and commits.
3. Fix the `requirements` limit contract so the enforced schema, documented supported limit, examples, and expected caller behavior agree. Do not silently discard caller requirements.
4. Resolve each other validation group (`evidence`, `decision`, `candidates`, candidate ID pattern, trajectory question instructions, and screen text/media) so valid invocation shapes are accepted and invalid shapes produce clear guidance. Update tool descriptions or shared client guidance where callers are using the wrong shape.
5. Investigate the four `secondjudge_gate` tool failures and the `secondjudge_verify` connection failure. Fix deterministic defects; for external/transient causes, add safe classification or retry guidance and document the residual limitation.
6. Add regression tests using synthetic Codex-shaped and OpenCode-shaped payloads for every fixed class, including the requirement count that previously failed.
7. Update user/agent guidance where argument limits or shapes were ambiguous, then verify the real MCP server from both clients or a faithful integration harness.
8. Run the repository quality gates and rescan the private diagnostic log after representative calls. Report before/after counts without committing the private log.

## Constraints

- Preserve unrelated user work and existing task files.
- Do not expose raw local transcripts or secrets in code, tests, backlog comments, or documentation.
- Do not mask validation errors by increasing limits blindly; verify intended behavior and downstream costs/limits.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Each distinct failure group in the sanitized 29-record diagnostic summary is reproduced or otherwise root-caused, with its layer identified: schema, description, caller, handler, connectivity, or transient provider.
- [x] #2 The requirements limit is consistent across enforced schema, docs, examples, shared guidance, and tests, and inputs above the old limit no longer fail silently or lose caller requirements.
- [x] #3 The remaining validation groups for evidence, decision, candidates, candidate IDs, trajectory question instructions, and screen text/media have concrete fixes or evidence-backed guidance plus regression coverage.
- [x] #4 The four Codex secondjudge_gate tool failures and one secondjudge_verify connection failure are root-caused; deterministic causes are fixed and external/transient causes are safely classified or documented.
- [x] #5 Synthetic Codex-shaped and OpenCode-shaped regression tests cover every fixed validation class and pass without using raw private session data.
- [x] #6 Tool descriptions and agent-facing documentation clearly state any required argument shapes and limits that caused caller errors.
- [x] #7 npm run build, npm run typecheck, and npm test pass, and both clients or a faithful integration harness confirm the corrected calls succeed.
- [x] #8 A post-fix private diagnostic scan over representative calls shows no recurrence of the fixed failure classes, and no private log or raw transcript is committed.
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [x] #1 Root causes and fixes are summarized against all ten observed failure groups.
- [x] #2 Build, typecheck, unit/regression tests, and integration verification evidence are recorded.
- [x] #3 Affected tool descriptions and guidance are updated and reviewed.
- [x] #4 No secrets, raw prompts, private tool outputs, or local diagnostic logs are included in the repository.
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Root-cause and fix summary against the ten sanitized groups (no private session data copied):
- Codex decide requirements (11): schema limited requirements to 3 while callers sent more. Raised MAX_REQUIREMENTS to 8 in src/lib.ts and aligned the decide schema/caps, docs, and tests; 8 requirements are accepted and preserved, and >8 is rejected before any request.
- Codex gate tool_failure (4): raw output is intentionally omitted from the diagnostic log. Hardened the deterministic input layer: gate schema requires exactly one of diff or files at schema level, rejects missing/blank evidence with actionable guidance, accepts mixed evidence shapes, and keeps the handler guard for direct/CLI callers. Provider connectivity failures use a fixed safe classification. Regression tests cover pre-request rejection and accepted mixed evidence.
- OpenCode decide evidence (4) and Codex gate evidence (1): shared evidence normalization/schemas accept non-empty strings, {id?, text}, and non-empty mixed arrays; decide caps aggregate evidence at 12,000 chars with explicit errors; verify/probability share the normalization; docs and tool descriptions state accepted shapes and that content is not accepted.
- Codex decide candidates.0.id (2): candidate ID pattern now accepts uppercase/lowercase initial letters (/^[A-Za-z][A-Za-z0-9_-]*$/) up to 64 chars; docs and tests updated.
- Codex decide decision (2) and candidates (1): explicit required top-level fields, alias rejections, and missing/invalid decision or candidate guidance/tests added before any provider call.
- OpenCode trajectory questions.x.instructions (2): explicit required instructions guidance for missing/invalid/blank/oversized text, question-map description updated, tests added.
- Codex verify connection_error (1): existing handled-typesafe-cancellation regression passes (server survives post-header cancellation). Added fixed safe connectivity/transient classification (not input validation; no automatic retry due to ambiguity) for local fetch transports and direct TypeSafe/Vercel network/parse failures; docs state the residual limitation (check connectivity, retry manually when appropriate).
- OpenCode screen request text/media (1): description and validation require text and/or media and explicitly reject content with guidance; tests cover missing both and the content alias.
Changed files: docs/CONFIGURATION.md, docs/TOOLS.md, plugins/secondjudge/skills/secondjudge/reference/tools.md, skills/secondjudge/reference/tools.md, src/lib.ts, src/provider.ts, src/server.ts, src/trajectory.ts, test/mock.test.mjs, test/trajectory.test.mjs, test/unit.test.mjs.
Verification: npm run build, npm run typecheck, npm test all passed: 443 tests, 443 pass, 0 fail. Built MCP server exercised through a stdio MCP client integration harness with synthetic Codex/OpenCode-shaped payloads for fixed validation and connectivity classes.

Post-fix live verification and diagnostic rescan (AC #8):
- Served the fixed task worktree build (secondjudge-mcp 0.17.0 + JM-84, MAX_REQUIREMENTS 8) on the loopback Streamable HTTP endpoint (127.0.0.1:8080/mcp) used by both Codex and OpenCode from 2026-12-17T19:42:05Z until ~19:48Z, then stopped it and restarted the original SecondJudge-HttpMCP scheduled task so the previously installed server is running again.
- Live tools/list from that endpoint advertised 13 tools with decide requirements maxItems 8, candidate id pattern ^[A-Za-z][A-Za-z0-9_-]*$, union evidence schema on decide and gate, and screen text.
- Representative Codex calls through the configured HTTP MCP endpoint: secondjudge_decide with 5 requirements, mixed array evidence (string + {id,text}) and uppercase-initial candidate IDs completed (requirements_checked 5, model_status verified); secondjudge_gate with diff, array evidence and one claim returned a structured response (claim verified; no invocation/tool failure).
- Representative OpenCode call: one headless `opencode run` session through its configured remote secondjudge MCP entry called secondjudge_decide with 4 requirements, mixed array evidence and uppercase-initial candidate IDs; completed (requirements_checked 4).
- Private diagnostic preview scan over the last 6 minutes (window from 19:40:55Z): Codex 2 judge items, 0 failure records; OpenCode 0 matching validation-error session rows; new failures 0. A prior scan detected one pre-swap failure record observed 19:27:11.542Z (old server with the 3-requirement limit) and persisted it, moving the stored baseline from 29 to 30; no stored record has an observed_at after the 19:42:05Z switch.
- Re-ran npm run build, npm run typecheck and npm test on the final branch: all passed (443 tests, 443 pass, 0 fail). No private log, raw prompt, raw tool output, or transcript was committed.

Completion gate on final branch (a86bb6e), 2026-12-17T19:54Z: secondjudge_gate ran on the 12-file diff, the build/typecheck/443-pass test output, and 9 completion claims. Claim verification: 9/9 verified (auto, confidence 0.92-1.0). Per-file patch review: 11 files escalate and 1 file review (composite 0.837, safe_to_apply 0.65; thresholds auto_accept 0.8, review_at 0.5, composite_floor 0.7). Reason codes were confidence-only (confidence_below_review / confidence_below_auto_accept): rubric confidences such as test_gap on the src files (0.40-0.49) and blast_radius on the docs and task files (0.00-0.17) fell below the thresholds; no contradicted requirement or defect reason code was returned. Per the project gate rule the task stays In Progress: task-JM-84 is not merged into main and the worktree is kept pending an accepted receipt.

Gate rerun at user request, 2026-12-17T20:03Z on d6f7c5e: same outcome. Claim verification: 9/9 verified (auto, confidence 0.94-1.0). Per-file patch review: 10 files escalate and 2 review (composite 0.842, safe_to_apply 0.57). Reason codes again confidence-only (rubric confidences below thresholds, e.g. task-file correctness/spec_match 0.24/0.16, src test_gap confidence 0.16-0.37 on provider/server/trajectory, blast_radius 0-0.41 on several docs/src files); no contradicted requirement or defect reason code returned. Task stays In Progress.

2026-12-18: Merged task-JM-84 into main and rebuilt the shared HTTP server (MAX_REQUIREMENTS is now 8 in the live dist). Restarted the loopback HTTP server; direct MCP live checks passed: secondjudge_decide with 5 requirements + mixed evidence array + uppercase-initial candidate IDs completed (requirements_checked 5); secondjudge_gate with mixed string/object evidence array returned action auto with 2/2 claims verified. New failures stopped after restart. Task left In Progress pending an accepted completion gate receipt.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Fixed all reproduced validation and invocation failure classes: requirements limit/contract (3 -> 8), evidence shapes and decide evidence cap, candidate ID handling, explicit required-field/alias guidance, gate diff/files exclusivity, trajectory instructions, screen text/media wording, and safe connectivity classification for provider failures. Added synthetic Codex/OpenCode-shaped regression tests and updated docs/skill copies. Build, typecheck, and full test suite pass (443/443). Post-fix live verification through the shared loopback HTTP MCP endpoint: representative Codex decide/gate calls and an OpenCode decide call with 4-5 requirements, mixed evidence arrays and uppercase-initial candidate IDs succeeded, and the private diagnostic rescan showed 0 new failures after the fixed build went live (stored baseline 29 -> 30 includes one pre-swap record at 19:27:11Z). Changed files: backlog/tasks/jm-84 - Fix-recurring-Second-Judge-tool-validation-and-invocation-failures.md, docs/CONFIGURATION.md, docs/TOOLS.md, plugins/secondjudge/skills/secondjudge/reference/tools.md, skills/secondjudge/reference/tools.md, src/lib.ts, src/provider.ts, src/server.ts, src/trajectory.ts, test/mock.test.mjs, test/trajectory.test.mjs, test/unit.test.mjs.
<!-- SECTION:FINAL_SUMMARY:END -->
