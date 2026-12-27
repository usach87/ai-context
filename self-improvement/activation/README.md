# Activation / Rollback

The objective is verified improvements to future tasks, not mandatory token savings.
All operations are explicit; no automatic rule changes, commits, push, approval or merge.

## Candidate contract

For Project Storage, use exactly two linear commits from the reviewed baseline:

1. Code commit: add or edit exactly one reviewed regular target file (no mode change).
2. Evidence commit: exactly one new completed preparation report, with passed verification and at
   least one test/CI/user criterion; optional new feedback for already committed reports only.
   The report must bind the baseline SHA, exact code commit SHA and codeTreeHash. All shared
   records are canonical, validated from committed Git objects and append-only.

Use a named candidate branch/worktree. Start an ordinary preparation task before the first commit,
perform real scope/quality checks, commit the target, finish the task, preview/export/validate and
commit the evidence. Keep the retained baseline checkout clean. The preparation report describes
only preparation, not the later experiment, approval or CI. Evaluation trials stay isolated.
Evaluation, approval and CI refer to the final second commit SHA. Do not append more commits after
evaluation. A changed candidate requires new reviewed evaluation; immutable plan conflicts are
not solved by deleting history. A fresh proposal/baseline may be needed.

Without Project Storage the existing one-commit contract remains. No learning artifacts are
required in the local-only candidate. Protected paths include package/lockfiles, ai-context
configuration and internals, learning skills, [agent roles and settings](../telemetry/README.md#agent-files), .github, scripts/validation,
scripts/local-codex, controls and common build/test/lint configuration. This is a conservative
known-path check, not a sandbox or exhaustive dependency analysis. Independent review must also
protect project-specific harnesses and reject weakened checks. No automatic evaluation of workflow
changes. Candidate reports are claimed evidence, not proof of actual test execution.

## Activation

From retained baseline, use evaluation prepare/record and require PASS_FOR_APPROVAL.
Run activation preview; inspect target diff AND the reported evidence paths/checksums.
The human alone runs activation approve in a local TTY and types APPROVE plus the full final SHA.
Only then open the PR manually, run activation link, wait for actual CI completion, and require
activation ready. The configured remote base, head, workflow and exact required jobs must match.
The human manually merges. Fetch Git history and run activation activate from retained baseline.
Supported merges: normal merge commit or squash; local-only one-commit direct merge is also
supported. No rebase merge. The merged full tree must match the approved candidate, including
evidence, and be reachable from the remote base. No change of base without re-review/evaluation.
Export evaluation and activation audit metadata in later reviewed PRs, never into their own
candidate. No circular SHA dependency.

## Rollback

All commands below are subcommands of ai-context activation and take --proposal=ID.
Use prepare-rollback from retained baseline; create a separate worktree from the returned current
remote base SHA. Refuse if the target has subsequently changed or the relevant project/CI policy
changed. Restore only the original target (including deleting a file originally added).
For shared storage use the same two-commit contract and a new preparation report.
Then:

```sh
npx --no-install ai-context activation preview-rollback --proposal=ID --head=SHA
# HUMAN ONLY, interactive TTY, type APPROVE ROLLBACK and full SHA
npx --no-install ai-context activation approve-rollback --proposal=ID --head=SHA
# Human creates PR after approval; after CI:
npx --no-install ai-context activation ready-rollback --proposal=ID --pr=N --head=SHA
# Human merges; fetch actual base and record:
npx --no-install ai-context activation rollback --proposal=ID --pr=N --head=SHA
```

The receipt binds exact approval, prepared base, CI run/attempt, pre-merge verification and
actual merged tree. Historical reports/feedback remain unchanged. Later changes to target
require separate manual conflict review. Reuse of old approvals for a changed head is forbidden.
A conflicting approval on the same rollback baseline is immutable; separate manual resolution
is required rather than rewriting receipts.

## Limits and integration

Use ordinary project CI, including storage validate --committed --base=BASE_SHA --head=HEAD_SHA
--require-bound-report. No special bypass for learning or rollback PRs. Use the actual PR head,
not a synthetic merge commit. CLI checks are procedural/local; branch protection, required status
checks, trusted CI and operator review must be configured separately. A GitHub User actor may
include service accounts; the local TTY is not identity authentication. CLI does not enforce
GitHub merges, verify real human identity, or transfer private approval receipts across devices.
Legacy receipts remain readable; use the original package for historical experiments if contracts
differ. Tests exercise real local Git and mocked read-only GitHub; live project integration and
independent trials are separate. Monitoring consumes local verified receipts and committed shared evidence; see [guide](../monitoring/README.md).
