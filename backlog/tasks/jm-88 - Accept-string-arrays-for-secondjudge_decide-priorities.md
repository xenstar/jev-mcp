---
id: JM-88
title: Accept string arrays for secondjudge_decide priorities
status: In Progress
assignee:
  - '@opencode'
created_date: '2026-12-18T09:23:35Z'
labels: []
dependencies: []
priority: high
type: bug
ordinal: 87000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Agents calling secondjudge_decide naturally pass priorities as a string array. The advertised MCP schema accepts only a string, so clients reject the call before the handler with the misleading "priorities is required" message. Accept and advertise both a non-empty string and a non-empty array of non-empty strings, normalize arrays to newline-joined text before enforcing the 2000-character cap, and align tool descriptions, docs, skill copies, and regression tests.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 secondjudge_decide advertises priorities as string or non-empty string array and accepts both through MCP.
- [ ] #2 Array priorities are preserved as newline-joined text; empty arrays, blank elements, non-string elements, and normalized text over 2000 characters are rejected before any model request with clear guidance.
- [ ] #3 Existing missing/invalid priorities behavior and all other decide fields are unchanged.
- [ ] #4 Tool description, docs/TOOLS.md, both skill/reference copies, and tests document and cover both shapes.
- [ ] #5 npm run build, npm run typecheck, and npm test pass and the fix is merged locally into main before any remote publish.
<!-- AC:END -->
