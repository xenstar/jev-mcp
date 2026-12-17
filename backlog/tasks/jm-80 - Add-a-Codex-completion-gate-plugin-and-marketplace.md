---
id: JM-80
title: Add a Codex completion gate plugin and marketplace
status: In Progress
assignee:
  - '@codex'
created_date: '2026-12-17T15:16:14Z'
updated_date: '2026-12-17T15:16:42Z'
labels:
  - codex
  - gate
  - plugin
dependencies: []
priority: high
type: feature
ordinal: 1000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Add a Codex plugin under plugins/secondjudge that ports the OpenCode Second Judge completion gate to Codex hooks: block Backlog Done transitions without an accepted gate receipt, inject the DoD gate item after backlog init, track unjudged edits, remind on UserPromptSubmit and Stop, and write audit JSONL. Publish it through .agents/plugins/marketplace.json so new users can install with codex plugin marketplace add and codex plugin add without adding a second MCP registration.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Codex plugin manifest and hooks.json register PreToolUse, PostToolUse, Stop, and UserPromptSubmit command hooks
- [ ] #2 PreToolUse denies backlog task edit Done without an accepted receipt and allows it with one
- [ ] #3 PostToolUse tracks dirty/judged session state and injects the DoD gate item after backlog init
- [ ] #4 UserPromptSubmit reminds when unjudged edits exist; Stop is advisory by default and blocks only with SECONDJUDGE_GATE_STRICT=1 unless stop_hook_active
- [ ] #5 Audit JSONL records judge calls, blocked transitions, and session outcomes; the plugin bundles no MCP server
- [ ] #6 Marketplace manifest and docs explain install, hook trust, and the single MCP registration rule
- [ ] #7 Offline tests pass plus npm run build, npm run typecheck, and npm test
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Rehydrate and claim JM-80 in the task worktree. 2. Add shared gate logic and Codex hook entry scripts under plugins/secondjudge. 3. Add plugin.json, hooks.json, skills copy/wiring, and .agents/plugins/marketplace.json. 4. Add offline tests for PreToolUse, PostToolUse, Stop, UserPromptSubmit, audit, and manifest wiring. 5. Document install and trust steps; run build, typecheck, full tests, and smoke the built manifests.
<!-- SECTION:PLAN:END -->
