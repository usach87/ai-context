# Remote Agent reporting (v0.4.8)

English | [Русский](README.ru.md)

For agents using GitHub API without local CLI, copy [ai-context-report.yml](../../examples/project-storage/ai-context-report.yml) into the consumer's .github/workflows/ and merge it into the protected default branch with v0.4.8 and its lockfile. The bootstrap PR still needs a genuine local managed report. GitHub only starts issue_comment workflows from the default branch. No PAT, paid API, new server or repository write token is required.

## Protocol

Before editing, record the actual task ID, current base SHA, UTC start time and criteria in the agent context; check merged trigger state when CLI access is available (otherwise disclose unavailable). This pilot does not pretend a runner was started at that time. Complete the task, commit actual changes, then open a same-repository **Draft PR** targeting the configured base. Post one creation comment (not an edited comment):

```text
/ai-context report
{"taskId":"fix-example","base":"FULL_BASE_SHA","head":"FULL_CODE_SHA","startedAt":"2026-01-01T10:00:00.000Z","task":{"category":"maintenance","complexity":"small","acceptanceCriteria":[{"id":"review","description":"Inspect scope"}]},"summary":"Inspected change","status":"completed","details":{"outcome":{"criteria":[{"id":"review","status":"passed","source":"agent","evidence":"Inspected the diff"}]},"checks":[{"name":"Static inspection","result":"Inspected the diff"}]}}
```

Replace all sample values with real observations. Allowed statuses completed/failed/cancelled; optional findings, decisions, delegations and known outcome counts. No private data, credentials or raw logs. Criteria only claim source agent (or null); do not claim independent test/CI/user evidence. Actual CI feedback is collected separately. Manual source and unavailable/manual-mode telemetry, unknown model and tokens. Start time is agent-reported, recordedAt is comment creation, not a measured session boundary. The canonical report includes remote provenance (repository, PR, comment ID, request hash and timing). No local lifecycle receipts or model calls.

The trusted default-branch workflow installs only the locked ai-context Git commit with scripts disabled, uses a read-only token and checks actual collaborator write permission. Requires same-repo Draft PR, configured base and exact head, base equal to trusted checkout, ancestor relationship and unchanged config. Full checkout fetches same-repository branches; if the head is missing, fail closed. It reads committed Git objects, not PR code, preserves historical evidence and refuses an already bound report. No candidate scripts, checkout, automatic commit, approval or merge. API rechecks PR before returning.

Read the successful run's artifact ai-context-report-COMMENT_ID (JSON envelope) or the AI_CONTEXT_REPORT line from logs. Match repo, PR, comment ID, base/head and checksum. Review every field; content is exact canonical JSON. Re-read PR and ensure head still equals requested head, then create the second commit containing only the returned path/content using expected-head update. Do not reserialize or alter it. If changed, request a new report. Run normal PR CI with --require-bound-report and only then mark ready for review/owner merge. Retain the report as shared evidence, not trusted approval. Retries of the same comment produce identical content. Later feedback via existing CLI; no remote feedback/trigger orchestration or evaluation support in this pilot.

This workflow is intended for ordinary tasks, not learning activation/rollback or controlled interactive evaluation trials. Remote reports are manual evidence; they can count toward task volume, not interactive-session monitoring cohorts. The runner proves code binding and canonical format, not that agent claims are true. The connector must actually emit issue_comment as an actor with write permission. Test delivery in the consumer after bootstrap.
