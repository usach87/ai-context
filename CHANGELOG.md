# Changelog

This is a summary of notable changes reconstructed from the repository's merge history.
Version labels describe the implementation milestones or Git tags, not npm Registry releases.
For exact historical contracts, use the documentation at the reviewed commit or tag.
See [GitHub Releases](https://github.com/usach87/ai-context/releases) for published release metadata.

## 0.9.1 — [PR #36](https://github.com/usach87/ai-context/pull/36)

Use this version instead of the v0.9.0 tag: the package under that tag still reports version 0.8.1.

- CI Feedback accepts an intentionally skipped required job listed in the new optional `github.conditionalJobs`
  when `github.gateJob` of the same attempt passed; the check stays skipped in the record. Without these fields
  nothing changes. Activation still accepts no skipped jobs ([#35](https://github.com/usach87/ai-context/issues/35)).
  Upgrade the consumer package before adding the fields: earlier versions ignore them.

## 0.8.1 — [PR #33](https://github.com/usach87/ai-context/pull/33), [PR #32](https://github.com/usach87/ai-context/pull/32)

Use this version instead of the v0.8.0 tag: the package under that tag still reports version 0.7.0.


- Keep agent-specific repository paths in one registry. Protect roles and settings of every registered agent at
  any directory level, and all agent files during trials ([#31](https://github.com/usach87/ai-context/issues/31)).
- Instruction fingerprint version 2 covers instructions, roles and all skill files; reports and plans carry
  instructionsHashVersion. Earlier records stay readable and are not compared with new ones. Upgrade consumers and
  trusted runners before writing new reports; finish active tasks, experiments and rollbacks with the original version.
- Projects can declare files of other agents in the `agents` config list; it only adds protection.
- Files such as CLAUDE.md are now instruction targets instead of documentation.
- Three paths after independent review: ordinary PR, Evaluation, manual decision. Adoption and adoption-result
  records with `learning adopt`, `adoption-result` and `adoptions`; `learning status` shows them
  ([#30](https://github.com/usach87/ai-context/issues/30)).
- Optional ADOPTION_DUE trigger rule, off by default: check an adopted proposal after its number of tasks or 30 days.
  Upgrade consumers and trusted runners before writing the first adoption records or enabling the rule.
- Name specific agents only in the telemetry adapter reference and in factual paths.

## 0.7.0 — [PR #28](https://github.com/usach87/ai-context/pull/28), [PR #26](https://github.com/usach87/ai-context/pull/26)

- Distinguish CI checks that did not start or were cancelled from failures in Feedback, triggers, Learning and
  Monitoring; an exact re-observation stops an earlier false failure from counting without changing its record.
  Upgrade consumers and trusted runners before writing the new values, and update the copied
  ai-context-automation.yml: its collector job now also fails on NOT_STARTED.
- Reorganize English and Russian documentation by current capability rather than release sequence.
- Centralize historical changes here; document the documentation lifecycle in AGENTS.md.
- Correct stale installation, telemetry and Feedback guidance; include this changelog in package contents.

## 0.6.0 — [PR #24](https://github.com/usach87/ai-context/pull/24)

- PR-level Feedback v2, per-run normalization, deduplication and exact-attempt reconciliation.
- Preserve immutable v1 records, evidence references, partial retrospective coverage and compatible learning snapshots.
- Upgrade consumers and trusted runners before writing v2.

## 0.5.1 — [PR #21](https://github.com/usach87/ai-context/pull/21), [PR #22](https://github.com/usach87/ai-context/pull/22)

- Read-only telemetry health check, historical coverage and evaluation preflight.
- Advisory finish warnings for missing intervention tracking.

## 0.5.0 — [PR #20](https://github.com/usach87/ai-context/pull/20)

- Stream trace records, validate complete-line boundaries and byte-prefix integrity, and replace whole-file size limits with bounded streaming guards.

## 0.4.14 — [PR #18](https://github.com/usach87/ai-context/pull/18), [PR #19](https://github.com/usach87/ai-context/pull/19)

- Claude Code telemetry adapter and vendor-neutral provider selection.
- Align package version with the release tag.

## 0.4.13 tag — [PR #17](https://github.com/usach87/ai-context/pull/17)

- Require real bound task reporting for retrospective publication.
- Historical tag/package discrepancy: this tag retains package version 0.4.12.

## 0.4.12 — [PR #16](https://github.com/usach87/ai-context/pull/16)

- Human Intervention Tracking, explicit coverage, stable event IDs and append-only historical feedback.
- Colocate matching module and test files in named directories; discover nested tests.

## 0.4.11 — [PR #15](https://github.com/usach87/ai-context/pull/15)

- Reconcile historical exact CI attempts against committed Feedback; recover missing records and report gaps.

## 0.4.10 — [PR #14](https://github.com/usach87/ai-context/pull/14)

- Trusted read-only Actions collection of exact CI attempts and merged Trigger Engine recommendations.

## 0.4.9 — [PR #13](https://github.com/usach87/ai-context/pull/13)

- Agent-independent reporting routes and isolated optional Codex telemetry adapter.

## 0.4.8 — [PR #12](https://github.com/usach87/ai-context/pull/12)

- Remote Agent report creation through a read-only Draft PR comment workflow.

## 0.4.7 — [PR #11](https://github.com/usach87/ai-context/pull/11)

- Disposable end-to-end integration fixture, with actual Git operations and synthetic agent/GitHub evidence.
- Complete bilingual Self-Improvement guide.

## 0.4.6 — [PR #10](https://github.com/usach87/ai-context/pull/10)

- Shared Monitoring from committed evidence, provenance-aware observations and fresh-clone history.

## 0.4.5 — [PR #9](https://github.com/usach87/ai-context/pull/9)

- Portable snapshot recipes and proposal restoration without importing local approval state.

## 0.4.4 — [PR #8](https://github.com/usach87/ai-context/pull/8)

- Frozen evaluation context, trial integrity, output-bound independent QA and quality/process gates.

## 0.4.3 — [PR #7](https://github.com/usach87/ai-context/pull/7)

- Two-commit shared activation candidates, exact CI verification and separately approved rollback.

## 0.4.2 — [PR #6](https://github.com/usach87/ai-context/pull/6)

- Code-tree-bound task reports, verified shared PR Feedback and reviewable export batches.

## 0.4.1 — [PR #5](https://github.com/usach87/ai-context/pull/5)

- Quality-first improvement objective and optional token capture without weakening trial identity checks.

## 0.4.0 — [PR #4](https://github.com/usach87/ai-context/pull/4)

- Deterministic recommendations from committed evidence and explicit retrospective coverage records.

## Earlier implementation milestones

- [PR #3](https://github.com/usach87/ai-context/pull/3): managed task lifecycle, context, recovery and preview validation (0.3.0).
- [PR #2](https://github.com/usach87/ai-context/pull/2): opt-in immutable Git-native Project Storage (0.2.0), replacing the earlier remote-write approach.
- [PR #1](https://github.com/usach87/ai-context/pull/1): reusable local-first Self-Improvement Layer.
- Initial context templates, progressive context loading, golden examples and context hygiene.
