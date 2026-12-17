---
id: JM-79
title: Build the v0.17.0 release benchmark scorecard
status: Done
assignee:
  - '@codex'
created_date: '2026-12-17T00:00:00Z'
updated_date: '2026-12-17T15:24:50Z'
labels:
  - benchmark
  - release
milestone: m-8
dependencies: []
modified_files:
  - README.md
  - bench/README.md
  - bench/release.mjs
  - bench/results/latest.json
  - docs/BENCHMARKS.md
  - docs/RUNTIME-EFFICIENCY.md
  - package.json
  - test/bench-release.test.mjs
priority: high
type: feature
ordinal: 79000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Replace the narrow eight-tool runtime presentation with a key-free v0.17.0 release benchmark that prospective users can understand and reproduce. Drive the compiled MCP server over stdio for all 13 tools, representative end-to-end workflows, and fail-closed cases, while retaining a compact runtime appendix. Emit machine-readable JSON and a concise human summary without claiming live model accuracy from mocked tests.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A key-free benchmark drives the compiled stdio server and covers all 13 documented secondjudge_* tools
- [x] #2 Representative user workflows and fail-closed response cases are verified through the MCP boundary
- [x] #3 Existing runtime measurements are preserved and summarized alongside capability results
- [x] #4 JSON output and a concise human-readable report clearly distinguish controlled checks from live model accuracy
- [x] #5 README, benchmark documentation, and npm scripts describe the new benchmark and reproducible command
- [x] #6 npm run build, npm run typecheck, npm test, and the new benchmark pass
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Rehydrate and claim JM-79, then inspect the current tool schemas, mocks, and benchmark helpers.
2. Add a key-free release benchmark harness with representative workflow and fail-closed fixtures.
3. Integrate the existing runtime harness as an appendix and emit JSON plus readable console output.
4. Document methodology, results, and limits in README and benchmark docs.
5. Run build, typecheck, full tests, targeted benchmark checks, and final diff review.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
External research reviewed MCPBench, OpenMCP, DynamicMCPBench, MCPMark, and WebdriverIO browser benchmark patterns. The strongest presentation combines user-facing outcomes, explicit method and limits, latency/cost context, and reproducible JSON rather than a single unexplained score. Implemented bench/release.mjs as a key-free compiled-stdio scorecard with loopback compatible and trajectory providers, 13 tool capability checks, 3 multi-tool workflows, 9 fail-closed checks, and the existing runtime harness as an appendix. Added test/bench-release.test.mjs and updated README, bench documentation, runtime notes, and npm scripts. Latest recorded run: 25/25 controlled checks, 13/13 tools covered, 35.0 s controlled scorecard, 8.2-9.3 ms local tool p50 range, and 188.1 HTTP calls/s at c=16 with a synthetic 30 ms provider delay.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Built the v0.17.0 release benchmark scorecard. npm run bench now runs 25 key-free controlled checks across all 13 tools through the compiled MCP stdio boundary, plus 3 multi-tool workflows and 9 fail-closed cases, while retaining the existing runtime measurements as an appendix. npm run bench:runtime preserves the original harness. Verified with build, typecheck, the full 426-test suite, targeted benchmark tests, and a complete npm run bench pass.
<!-- SECTION:FINAL_SUMMARY:END -->
