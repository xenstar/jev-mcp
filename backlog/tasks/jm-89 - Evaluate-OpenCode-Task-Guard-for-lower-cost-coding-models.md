---
id: JM-89
title: Evaluate OpenCode Task Guard for lower-cost coding models
status: In Progress
assignee:
  - junior
created_date: '2026-12-18T12:59:01Z'
updated_date: '2026-12-18T13:22:31Z'
labels:
  - task-guard
milestone: m-0
dependencies: []
type: feature
ordinal: 88000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Experimental opt-in pilot. Test whether bounded Jev 1.16 decisions help cheaper agents stay on task at acceptable total cost. Work in child order. Junior handles steps 1 through 5 and records notes after each. Step 6 belongs to independent review. No publishing, tagging or automatic rollout.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Show evidence of corrections and regressions on realistic extended tasks with objective grading.
- [ ] #2 Quantify incremental benefit and overhead of local checks and decision calls separately.
- [ ] #3 Record independent packaged UAT and owner decision to proceed, revise or shelve.
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 Append handoff notes with decisions, files, external sources and licenses, commands, actual results, costs where relevant, limitations and reproduction steps. Leave release to owner.
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Handoff notes (2026-12-18, junior): Implemented JM-89.1 through JM-89.5 artifacts in worktree E:/AI Projects/OpenCode/JevMCP-task-JM-89 on branch task-JM-89 (baseline 00b33de). Added strict completion-reminder acceptance, opt-in bounded local Task Guard, capped Jev drift checks, predeclared plan/scenarios, offline synthetic metering harness, docs and tests. Commands: npm run build OK; npm run typecheck OK; node --test test/opencode-gate.test.mjs test/task-guard.test.mjs test/task-guard-bench.test.mjs -> 12/12 pass; node bench/task-guard.mjs --dry-run -> bench/results/task-guard-dry-run.json (synthetic:true, 150 runs, no network). Full npm test exits 1 with four unrelated pre-existing ClassEval dataset SHA-256 failures (dataset unmodified). No external code was copied; modules use existing repo code and Node built-ins, so no new licenses. Final secondjudge_gate attempt returned action=escalate (1 verified, 3 unsupported, review escalate) because the evidence packet lacked the full diff/files, so no subtask is marked Done, no AC is ticked, no commit/tag/release was made. Reviewer: inspect full worktree diff and run independent packaged UAT (JM-89.6); live measurement still awaits owner-approved spend (JM-89.5).
<!-- SECTION:NOTES:END -->
