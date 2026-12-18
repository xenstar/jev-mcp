---
id: JM-86
title: Add update command and @latest install path
status: In Progress
assignee:
  - '@opencode'
created_date: '2026-12-18T08:44:56Z'
updated_date: '2026-12-18T09:10:26Z'
labels: []
dependencies: []
priority: high
type: feature
ordinal: 85000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Users on 0.17/0.18 are not pulled forward because docs use unpinned npx and there is no update CLI. Add @latest install guidance and a safe package-owned update command with a read-only --check mode, global npm upgrade, and refresh of existing managed Windows HTTP task and copied skills; no background reminder layer.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Install docs and MCP config examples use npx -y secondjudge-mcp@latest for auto-latest behavior.
- [ ] #2 secondjudge-mcp update --check prints installed/latest versions and update availability without modifying files or installing; supports --json.
- [ ] #3 secondjudge-mcp update upgrades a global npm install, verifies the installed version, and fails safely with guidance for npx caches and local checkouts.
- [ ] #4 update refreshes an existing managed Windows HTTP task and copied skill directories when present; no background work, timers, polling, or telemetry.
- [ ] #5 Tests cover version comparison, check/online failure, global upgrade, npx/local refusal, service/skill refresh; build, typecheck, and npm test pass.
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
PR #15 opened against main (branch task-JM-86): https://github.com/xenstar/second-judge/pull/15. Left open to merge together with the future release. Automated patch review flagged src/update.ts for human review; task remains In Progress.
<!-- SECTION:NOTES:END -->
