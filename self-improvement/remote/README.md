# Remote Agent reporting

English | [Русский](README.ru.md)

For agents using GitHub API without local CLI, copy [ai-context-report.yml](../../examples/project-storage/ai-context-report.yml) into the consumer's .github/workflows/ and merge it into the protected default branch with the compatible reviewed package and its lockfile. The bootstrap PR still needs a genuine local managed report. GitHub only starts issue_comment workflows from the default branch. No PAT, paid API, new server or repository write token is required.

## Protocol

Before editing, record the actual task ID, current base SHA, UTC start time and criteria in the agent context; check merged trigger state when CLI access is available (otherwise disclose unavailable). This pilot does not pretend a runner was started at that time. Complete the task, commit actual changes, then open a same-repository **Draft PR** targeting the configured base. Post one creation comment (not an edited comment):

```text
/ai-context report
{"taskId":"fix-example","base":"FULL_BASE_SHA","head":"FULL_CODE_SHA","startedAt":"2026-01-01T10:00:00.000Z","task":{"category":"maintenance","complexity":"small","acceptanceCriteria":[{"id":"review","description":"Inspect scope"}]},"summary":"Inspected change","status":"completed","details":{"outcome":{"criteria":[{"id":"review","status":"passed","source":"agent","evidence":"Inspected the diff"}]},"checks":[{"name":"Static inspection","result":"Inspected the diff"}]}}
```

Replace all sample values with real observations. Allowed statuses completed/failed/cancelled; optional findings, decisions, delegations and known outcome counts. No private data, credentials or raw logs. Criteria only claim source agent (or null); do not claim independent test/CI/user evidence. Actual CI feedback is collected separately. Manual source and unavailable/manual-mode telemetry, unknown model and tokens. Start time is agent-reported, recordedAt is comment creation, not a measured session boundary. The canonical report includes remote provenance (repository, PR, comment ID, request hash and timing). No local lifecycle receipts or model calls.

The trusted default-branch workflow installs only the locked ai-context Git commit with scripts disabled, uses a read-only token and checks actual collaborator write permission. Requires same-repo Draft PR, configured base and exact head, base equal to trusted checkout, ancestor relationship and unchanged config. Full checkout fetches same-repository branches; if the head is missing, fail closed. It reads committed Git objects, not PR code, preserves historical evidence and refuses an already bound report. No candidate scripts, checkout, automatic commit, approval or merge. API rechecks PR before returning.

Read the successful run's artifact ai-context-report-COMMENT_ID (JSON envelope) or the AI_CONTEXT_REPORT line from logs. Match repo, PR, comment ID, base/head and checksum. Review every field; content is exact canonical JSON. Re-read PR and ensure head still equals requested head, then create the second commit containing only the returned path/content using expected-head update. Do not reserialize or alter it. If changed, request a new report. Run normal PR CI with --require-bound-report and only then mark ready for review/owner merge. Retain the report as shared evidence, not trusted approval. Retries of the same comment produce identical content. For automated CI feedback and trigger checks, enable the optional workflow below; otherwise use the existing CLI. Remote evaluation is not supported.

This workflow is intended for ordinary tasks, not learning activation/rollback or controlled interactive evaluation trials. Remote reports are manual evidence; they can count toward task volume, not interactive-session monitoring cohorts. The runner proves code binding and canonical format, not that agent claims are true. The connector must actually emit issue_comment as an actor with write permission. Test delivery in the consumer after bootstrap.

## Automated CI Feedback and READY notifications

Install the reviewed release (lock the exact Git SHA) and copy the optional
[ai-context-automation.yml](../../examples/project-storage/ai-context-automation.yml)
to the protected default branch at **.github/workflows/ai-context-automation.yml**.
Change the source workflow name in workflow_run and the default push branch to match
the consumer. Existing github.workflow, requiredJobs, baseBranch, feedback.autoSync
and trigger policy remain authoritative. Do not grant the runner repository write
permissions or install/execute PR code.

* On completion of the configured same-repository PR workflow, the trusted runner
  reads the exact Actions run ID and attempt, immutable head tree and GitHub PR
  association (including fallback through commits/{sha}/pulls), not the latest PR
  check rollup. Only reports added in that PR, whose blob is unchanged and whose
  code tree matches that head, are eligible. Cancelled/superseded runs and runs
  before any report was bound are ignored; unavailable/ambiguous evidence fails
  closed. Only configured required jobs are collected. A partial failed rerun
  preserves its actual failure; a partial successful rerun cannot attest a full
  green gate. Manual replay: dispatch the default-branch automation with run_id
  and attempt while GitHub retains the historical run and objects.
* From the automation run read artifact ai-context-feedback-RUN_ID-ATTEMPT or
  the AI_CONTEXT_FEEDBACK JSON log line. Check repository, PR number, exact
  run/attempt/head, each checksum, all report bindings, and every canonical path/content.
  Use only a successful trusted automation workflow run, never an artifact from
  PR code. Before correcting a red CI head, import every verified failed event
  into the **same PR**. Preserve old reports and evidence; after a code correction
  create a new report with the same task ID, then include the old Feedback files
  in that report/evidence commit. With no code correction an evidence-only commit
  in the same PR is allowed: the existing bound report must still match the code
  tree. Never create an evidence-only PR or relax the required CI gate.
  Check current PR head and parent report bytes before writing with expected-head.
  Do not overwrite any artifact, skip identical existing bytes, stop on conflict.
  Replaying an attempt produces the same event ID and bytes.
* Do not create another commit merely to record the final successful run (or
  endlessly append an event for each evidence-only rerun). Keep the success
  envelope and import it in the next normal reviewed PR, along with any earlier
  verified unimported feedback whose parents are present. Feedback artifacts have
  a 30-day retention; replay historical run/attempt if still available. Temporary
  artifacts are not Project Storage; only merged feedback counts.
* After each default-branch push, and on manual dispatch with empty run_id,
  the workflow checks the exact merged commit and publishes all trigger counts
  to its Actions summary and AI_CONTEXT_TRIGGER log. READY emits a GitHub Actions
  notice and a marker ai-context-ready-RECOMMENDATION_ID; the same recommendation
  is not announced again while the trusted marker exists (90-day retention).
  This is an Actions UI notification, not guaranteed external email/inbox delivery.
  No model is invoked: report the recommendation ID/reasons to the owner, wait
  for explicit confirmation, then use the existing learning-agent skill,
  trigger check/prepare/record and reviewed export. A stale recommendation must
  be checked again; only merged retrospectives consume analyzed evidence.
  Independent Review, the gates of the [chosen path](../README.md#path-after-review) and CI remain mandatory.

The workflow is optional and provider-neutral at the coding/learning-agent
boundary. No automatic push, merge, model calls, policy changes or evidence-only
PR exemption. Do not confuse runner capture with merged feedback coverage.
Upgrade the consumer package and trusted workflow together before exporting exact CI provenance or Feedback v2; older validators may not understand these formats.

### Conditional jobs

If CI intentionally skips a required job for some changes, and a final job fails unless that skip was
allowed, describe this in the github section of the config:

```json
"requiredJobs": ["code-quality", "browser-quality", "quality-gate"],
"conditionalJobs": ["browser-quality"],
"gateJob": "quality-gate"
```

A skipped conditional job is accepted only if the run and gateJob of the same attempt succeeded. The
event status is then passed, while the check itself stays skipped. Any other skipped job, a missing
job or a skipped gateJob still gives UNVERIFIED_REQUIRED_JOBS; a failed conditional job is still
recorded as failed. conditionalJobs must be a nonempty subset of requiredJobs, and gateJob another
required job. The gate job must really check the reason for a skip: the collector relies on its result.
Without these fields every required job must pass. Activation ignores them and accepts no skipped jobs.

## CI Feedback reconciliation and historical backfill

Update the installed package and the reviewed ai-context-automation.yml template together.
Every default-branch push and manual dispatch with empty run_id starts a read-only reconciliation
job alongside the existing merged trigger check. It scans the configured CI workflow's PR runs
(default 20, at most 50 per page; at most 50 attempts per execution), including every retained
attempt, not just the latest result. Use manual dispatch page/limit and optional created
(YYYY-MM-DD..YYYY-MM-DD) for older windows; use exact run_id/attempt replay for individual runs
or a run with more attempts than the scan budget. A bounded window is never proof of global coverage.
No schedule, write token, PR code execution, model calls or automatic import is added.

PR discovery combines event associations, commit associations and branch-filtered open/closed PRs;
membership of the exact historical commit (or exact PR head) must be verified, with an unambiguous
same-repository/base/branch match. Branch names alone are not evidence. The report blob must
be a new immutable report in that PR and match the original CI code tree. Missing or ambiguous
association, expired run/job data or missing bound reports remain explicit gaps. A cancelled
attempt is ignored; never attach a pre-report failure to different code or fabricate CI status.

Inspect the successful trusted reconciliation run's artifact ai-context-reconciliation-RUN_ID-ATTEMPT
or log lines AI_CONTEXT_RECONCILIATION (summary) and AI_CONTEXT_RECONCILED_FEEDBACK (one canonical
record each). CAPTURED_NOT_IMPORTED identifies an unmerged record with an existing trusted
collector artifact; RECOVERED_NOT_IMPORTED reconstructs the same evidence from GitHub Actions
even if the artifact expired or the collector failed. Artifact metadata is only a discovery
hint: canonical content is reconstructed from the authoritative run, jobs and report, not
downloaded from untrusted artifacts. IMPORTED means the observation's per-run evidence links are already covered by committed v1/v2 records.
WAITING_FOR_PARENT means at least one linked report is not yet merged; use the normal same-PR collection protocol.
NOT_STARTED means required jobs failed, and every failed job of the attempt had no runner and no steps: nothing is recorded
and the attempt stays a gap.
UNAVAILABLE, NO_BOUND_REPORT, UNVERIFIED_REQUIRED_JOBS, NOT_STARTED and PENDING_CI are not green results.
The summary also lists reports without any exact CI attempt, even if they have legacy feedback.

At task start, root checks the latest trusted reconciliation result and previous unimported
collector envelopes. Import safe canonical paths/content with matching parent checksum and current
PR head into the ordinary PR's evidence commit. Skip identical files already in the current
branch, stop on conflicts; never add a separate feedback-only PR. If a red CI happens during
the task, preserve its event in that same PR, independently of this merged-history scan.
Do not add another commit solely for the final green CI. Subsequent reconciliation will find it.
Reconciliation compares against committed base only; evidence in an open PR remains unmerged
until reviewed merge. Legacy v1 records retain their original bytes; equivalent v2 links preserve their evidence IDs. Legacy snapshot feedback is not proof of attempt completeness.

Trigger readiness remains based only on merged evidence and is not an assurance of complete
CI coverage. Review reported gaps and import recoverable evidence before confirming Learning
Agent; the existing explicit confirmation and independent gates are unchanged.

## Human Intervention Tracking

See [the tracking contract](../interventions/README.md) for recording corrective user events, explicit coverage, stable IDs and append-only historical reconciliation.

## PR-level Feedback

The trusted CI collector emits one schemaVersion 2 artifact per exact PR/head/run/attempt, with all
report bindings in data.reports. Check every parent issue/runId/checksum/codeTreeHash, not just one.
Compare projected links with existing v1/v2 feedback; skip already covered observations. Reconciliation
recognizes both versions and waits for all parents before import. Legacy artifacts remain immutable.
Update the consumer and trusted default branch before importing v2. Workflow/envelope names unchanged.
See [Feedback Lifecycle](../feedback/README.md).
