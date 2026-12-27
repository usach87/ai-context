# Feedback Lifecycle

The goal is better future tasks, not token savings. Collect actual post-task observations without
additional LLM calls, hooks, daemons, or GitHub writes. Existing local feedback commands still work.
The shared path does not require original local task archives or import shared reports into
trusted local evidence. All artifacts remain reported evidence, not authorization.

## Bind the code

Perform the actual task/checks; commit the reviewed code/configuration using normal Git workflow
before task finish. For Project Storage, finish captures optional codeEvidence {commit, treeHash}
when the non-ignored tracked/untracked working tree is clean outside .ai-context/. The SHA-256
digest covers paths, modes, types and Git blob/gitlink SHA-1 IDs of every non-evidence file in HEAD.
It does not prove tests ran or cover ignored environment/dependencies. Historical or dirty reports
without codeEvidence remain valid learning inputs, but cannot be automatically bound to PR feedback.
No SHA rewriting, staging, committing or pushing by the package. If code changes after finish,
start a new run with the same task ID. Evidence-only commits do not change this digest.

Optional stronger CI validation for ordinary PRs, when exact head/base commits are locally available:

```sh
npx --no-install ai-context storage validate --committed --base=BASE_SHA --head=HEAD_SHA --require-bound-report
```

At least one newly added report must match the exact head code tree and bytes; historical reports
may describe earlier runs. Do not pass the synthetic merge commit as head. This validates binding,
not authenticity or completeness of quality claims. Existing --require-report remains supported.
Activation/rollback candidates support this gate through the exact two-commit contract; see [Activation](../activation/README.md).

## Collect and publish

Configure the existing github.repository/baseBranch/workflow/requiredJobs. Use an already
authenticated gh CLI with read access; no new credentials stored by this package.

```sh
npx --no-install ai-context feedback pending
npx --no-install ai-context feedback collect --pr=42 --head-sha=FULL_HEAD_SHA
npx --no-install ai-context feedback preview --batch=BATCH_ID
npx --no-install ai-context feedback export --batch=BATCH_ID
```

collect can omit head-sha to inspect the current PR head; supplying it rejects unexpected changes.
It reads PR status, check rollup, reviews, added PR files and the exact remote commit tree. It
requires the local shared report to match a newly added report blob in that PR and its code tree.
It checks head and base again before recording. Old-head or legacy/unbound reports are skipped,
not relabeled. Same code tree with additional evidence-only commits can produce another head-specific
observation. GitHub reviews from another head cannot count as approval of the current one. Check
rollups are observations, not verification of required CI jobs for activation. No raw review bodies,
diffs, logs, authors, credentials or arbitrary API response files are persisted.

Output is a local immutable batch with exact ID. Inspect every record before exporting; export
writes only canonical feedback files into the current project's .ai-context/, never commits/pushes.
Use a normal reviewed PR (usually the next task) to publish; shared history is append-only.
Missing/changed heads or unreadable GitHub data never become passed checks. Merged is not user acceptance.
The current report must exist in Project Storage (including in a fresh clone after merge).
If a matching report from an unmerged PR is unavailable locally, collection defers the incomplete group. Independent clones on one machine
still need separate local state paths.

Explicit user or reviewer feedback without local archive:
```sh
npx --no-install ai-context feedback record-shared --task-id=ID --run-id=RUN_ID --event=/tmp/event.json
```
Same sanitized manual event fields as feedback record. Preview/export the returned batch.

## Checks that did not run

For every failed GitHub Actions check, collection reads the exact job and its run attempt. Two results
are neither a failure nor a pass:

- not_started: GitHub reports the job as failed, but it has no runner and no steps, for example because
  of billing, a spending limit or a configuration that GitHub refused to schedule;
- cancelled: the check was cancelled, or its job belongs to a cancelled run and started only after another job
  had been cancelled, like a final gate. A job that really failed before that stays failed.
  Whatever GitHub itself reports as cancelled is recorded so, whatever the reason for the cancellation.

The CI status is failed if any check really failed, including external checks; otherwise pending, not_started
or cancelled, in this order. Neither value counts in QA_FAILURES, observedCiFailures or Monitoring, and neither
proves that the code was checked. If the job or run cannot be read, collection stops with an error and records
nothing.

Earlier releases recorded such checks as failures. Those records stay unchanged. Run feedback collect --pr=N for
the PR, then preview and export: the new observation stops the old failure from counting only when its checks had
completed before the old record was made and every check that record calls failed was interrupted. A failure observed
later, for example after a rerun, carries its completion time and counts. Without a new observation the old
failure keeps counting; local-journal Monitoring also ignores a correction recorded after its feedback horizon. Exact CI attempts and replaced PR heads are not corrected.
Export a correction before collecting the same PR again; an unexported one is not taken into account.
Upgrade all readers and trusted runners first: releases up to 0.6.0 reject records with these values.

## Optional task-start sync

Opt in with `"feedback": {"autoSync": true}` in ai-context.config.json. With GitHub policy and
Project Storage enabled, task-reporting skill runs feedback sync-pending (default five PRs; max ten).
It checks known pending PRs and a bounded recent PR list against local shared reports. The command
returns batch IDs for explicit preview/export; errors are surfaced without blocking task work.
No implicit network request if disabled. Pending is a local view, not a live GitHub assertion.
Terminal observed CI and closed/merged PR are not guaranteed final forever; explicitly collect again
for later changes. Discovery is bounded and not a historical backfill; use explicit collect for
older PRs. An old head replaced before collection cannot be reconstructed by current-head rollup;
collect failures before revising code. More than 299 PR files or truncated trees fail closed.

Stable normalized observation IDs deduplicate repeated captures across devices after merge.
Concurrent unmerged captures of the same observation may differ by actual recordedAt; resolve by
retaining the first reviewed version, never overwrite merged history. There is no distributed lock.
Trigger Engine sees only feedback merged into its configured base, so newly exported feedback
in the next task PR is not visible to triggers until merge. Monitoring reads committed shared evidence; see [guide](../monitoring/README.md).

Quality and security gates are unchanged; no automatic learning, acceptance, activation or rollback.

## PR-level shared Feedback

Shared GitHub observations (CI, PR state, review) use record schemaVersion 2 and scope pr.
The Project Storage envelope remains version 1. data.pr contains repository, number and headSha;
data.reports contains all verified issue/runId/reportChecksum/codeTreeHash bindings for that exact head.
One sanitized observation is written once, not once per task report. CI run/attempt provenance is
preserved for the exact Actions collector; the local PR snapshot remains an aggregate observation
and must not substitute for an exact attempt. Changes in status or observation payload are new facts.

Run-level/manual feedback and local journals keep v1. The normalization layer expands v2 only in memory
into per-run evidence links with the same deterministic IDs as equivalent v1 records. Existing v1 records
are preferred on overlap and never changed. Full legacy coverage suppresses a new grouped artifact;
partial legacy coverage permits one grouped record, without duplicate logical links. A conflicting
binding or observation for the same exact CI attempt is rejected. Local collection defers incomplete
groups, and reconciliation waits until all parents are present in merged storage.

Learning snapshots, proposals and retrospectives refer to the logical per-run evidence IDs, not the
physical v2 artifact ID. This preserves legacy snapshot recipes and avoids consuming unselected runs
when a shared observation is reviewed. Trigger coverage.feedback and unreviewedFeedback count logical
links; physicalFeedbackRecords counts actual files. QA_FAILURES remains distinct tasks; observedCiFailures
remains affected runs, not unique workflow attempts. Reconciliation counts exact attempts and physical
missing artifacts separately. Activation/rollback require all linked parents to be previously committed.

Collectors verify every linked report blob and code tree against the exact PR head. Storage validates
all bindings and independently rechecks locally available historical Git heads. If the original head is
absent (e.g. squash merge/fresh clone), storage validate exposes unverifiedFeedbackHeads; this is not
independent head verification. Use trusted collector envelopes and explicitly recover Git history if needed.
No automatic fetch, mutation, migration or deletion of old records. Upgrade all readers and trusted
runners before writing v2; older releases cannot read it. The CLI commands and envelope format are unchanged.
