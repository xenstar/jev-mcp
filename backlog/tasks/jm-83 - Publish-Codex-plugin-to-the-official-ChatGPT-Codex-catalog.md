---
id: JM-83
title: Publish Codex plugin to the official ChatGPT/Codex catalog
status: To Do
assignee: []
created_date: '2026-12-17T16:45:13Z'
labels:
  - release
  - codex
  - marketplace
  - publication
dependencies:
  - JM-80
references:
  - .agents/plugins/marketplace.json
  - plugins/secondjudge/README.md
priority: medium
type: task
ordinal: 83000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Prepare and publish the Second Judge Codex plugin through the official OpenAI ChatGPT/Codex plugin catalog, separate from the repository-local marketplace. Validate official eligibility and publication requirements, submit a catalog-ready package, complete review/approval, and test discovery, installation, hook trust/activation, updates, and rollback from a clean account. Do not treat a GitHub push, merged PR, or local marketplace installation as official catalog availability.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Official submission eligibility, required package format, review criteria, trust/approval constraints, and listing ownership are confirmed from current OpenAI documentation.
- [ ] #2 A catalog-ready Codex plugin package and listing are prepared with metadata, docs, permissions/privacy disclosures, support/uninstall guidance, and versioned update/rollback steps.
- [ ] #3 The package is submitted through the official publisher workflow and submission/review evidence plus any requested changes are retained in the task.
- [ ] #4 A clean-account test confirms official catalog discovery, installation, hook trust and activation, completion-gate behavior, and dotted subtask IDs end to end.
- [ ] #5 The official listing URL, published version, verification date/results, and repo-local marketplace fallback are documented without claiming approval before it occurs.
<!-- AC:END -->
