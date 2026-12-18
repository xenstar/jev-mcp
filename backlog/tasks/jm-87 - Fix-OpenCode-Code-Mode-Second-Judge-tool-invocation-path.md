---
id: JM-87
title: Fix OpenCode Code Mode Second Judge tool invocation path
status: In Progress
assignee:
  - '@opencode'
created_date: '2026-12-18T09:11:22Z'
labels: []
dependencies: []
priority: high
type: bug
ordinal: 86000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Agents following the Second Judge rule block and OpenCode plugin reminders called bare secondjudge_gate inside OpenCode Code Mode and received Unknown tool 'secondjudge_gate' because MCP tools live at tools.secondjudge.<name>. Update the OpenCode plugin reminder and denial texts, shipped install rule and skill guidance, and the user's global OpenCode AGENTS.md to state the Code Mode namespaced invocation while keeping bare names valid where tools are exposed directly. Add regression assertions for the reminder text.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 OpenCode plugin reminders and denial text state that Code Mode invokes Second Judge tools as tools.secondjudge.<name> while preserving behavior and existing tests.
- [ ] #2 Shipped install rule block and Second Judge skill/reference guidance explain the Code Mode namespaced path without invalidating bare tool names in other harnesses.
- [ ] #3 The global OpenCode AGENTS.md rule includes the Code Mode namespaced invocation instruction.
- [ ] #4 Regression tests assert the updated reminder/denial guidance; npm run build, npm run typecheck, and npm test pass.
- [ ] #5 Installed OpenCode plugin copy matches the merged source and the fix is merged locally into main before any remote publish.
<!-- AC:END -->
