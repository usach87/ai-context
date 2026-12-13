---
name: task-reporting
description: Run the deterministic task lifecycle and export reviewed, sanitized Project Storage artifacts for every pull request. Never push or approve learning changes through ai-context.
---

# Task lifecycle for every PR

These instructions are loaded on demand by AGENTS.md. No automatic LLM calls or automatic learning are required. Optional trusted consumer automation captures CI feedback and checks merged triggers. Follow the normal project developer, review and QA workflow.
Select the route by capabilities, not product or vendor: a trusted Git/Node checkout uses Local Agent;
GitHub-API-only access uses the Remote Agent section below. If neither route is available, report a blocker.
No supported trace adapter is required for an ordinary local task.

1. Select the intended named Git worktree/branch before starting. Use a unique task ID (or an
   explicitly linked Issue). Prepare a small sanitized task JSON at a unique per-task temporary
   path outside Git with category, complexity and measurable acceptance criteria.
   Run `npx --no-install ai-context task start --task-id=ID --task=/tmp/task.json`.
   Task start defaults to auto mode (manual if there is no recognized supported trace adapter/session). Token capture is
   best-effort diagnostics, not a task success criterion. Use explicit manual mode if appropriate.
   A missing or invalid trace leaves usage unknown; continue collecting real outcome evidence.
   The returned runId
   is the only identifier needed for subsequent task commands. Do not invent telemetry.
   If shared storage is enabled, run `npx --no-install ai-context feedback sync-pending` once at task
   start. It is disabled unless feedback.autoSync is enabled. For every returned batchId, inspect
   `feedback preview --batch=ID`, then explicitly `feedback export --batch=ID` only if sanitized.
   Include these late observations in the normal PR. If GitHub is unavailable, report the missing
   feedback and continue development; never invent results. The trigger still reads merged base only.
   Run `npx --no-install ai-context trigger check` once at task start. DISABLED or NOT_READY needs
   no further action. For READY, report the recommendationId and reasons to the owner; do not
   invoke Learning Agent automatically or interrupt the requested development task. If the base
   is unavailable or the policy is invalid, report the blocker; do not fetch or change refs.
2. Execute the task and actual checks under the project instructions. Record corrective user events as they occur with
   `task intervention --run-id=RUN_ID --event=/tmp/intervention.json` (local CLI). See the installed
   self-improvement/interventions/README.md for the stable opaque event ID and category contract.
   Do not count new requirements, approvals, merges or autonomous fixes. Task finish prints advisory
   `warnings` when intervention tracking is missing or an owner/user finding has no event; resolve or
   consciously accept them before preview. At finish declare complete
   coverage only if the entire run was observed; otherwise leave partial/null. Remote agents carry
   the same sanitized event list in details.outcome.interventionTracking of the report request.
   Import known historical interventions as append-only feedback, never rewrite reports. Keep local working drafts
   outside Git. If interrupted, inspect `npx --no-install ai-context task status` and use
   `npx --no-install ai-context task resume --run-id=RUN_ID` in the same checkout.
   Resume does not invent a missing task boundary or attribute new-session tokens to an old run.
3. Before opening or updating the PR, commit the actual reviewed code/config changes using the
   normal project Git workflow (no uncommitted non-ignored code, excluding .ai-context/).
   This allows task finish to capture the final code-tree hash. The package never commits.
   For an explicitly requested evidence-only retrospective under a per-PR report policy, no
   substantive code/config commit is needed: start the real local task before analysis, keep the
   committed non-evidence tree clean and unchanged, and report the actual analysis and publication
   checks. Follow the learning-agent skill for recipe/proposal/retrospective export order and
   the final committed-head validation. Never use a dummy change or bypass the report check.
   For incomplete/cancelled tasks preserve honest reports even when a bound code tree is unavailable.
   Prepare sanitized details (findings, checks, decisions,
   outcome, actual evidence). Run
   `npx --no-install ai-context task finish --run-id=RUN_ID --summary="Sanitized summary" --details=/tmp/details.json`.
   For failed or cancelled execution, explicitly pass --status=failed or --status=cancelled.
   The report distinguishes actual execution status from verified criteria.
4. If Project Storage is enabled, run
   `npx --no-install ai-context task preview --run-id=RUN_ID`. Inspect every proposed artifact
   for secrets, personal or proprietary information. The heuristic scanner is not proof of
   confidentiality. If unsafe, do not export; report the blocker. Confirm the exact previewId:
   `npx --no-install ai-context task export --run-id=RUN_ID --preview=PREVIEW_ID`.
   A changed payload requires a new preview. Include the new files in the normal reviewed PR.
   If Project Storage is disabled, the local finalized report is the final artifact.
5. For a PR with Project Storage enabled, run
   `npx --no-install ai-context task validate --run-id=RUN_ID --base=FULL_BASE_SHA`
   against the actual reviewed PR base (not an arbitrary old commit).
   Validation is local and is not CI approval; revalidate after changes and follow the project's
   required independent CI. Inspect the diff. The package does not stage, commit, push or merge.
   Never overwrite or delete prior artifacts. For corrections, record a new run/feedback event.
6. After opening/updating a PR and observing actual results, run `feedback collect --pr=N
   --head-sha=HEAD_SHA` on one line. It verifies that the report was added in that PR, its exact
   bytes and code tree match the remote head, then prepares a sanitized batch. Preview/export as
   above; keep late observations for the next ordinary reviewed PR. New code changes require a
   new run for the same task ID, not edits to historical reports. For explicit user/reviewer
   observations on an existing shared report use `feedback record-shared --task-id=ID
   --run-id=RUN_ID --event=/tmp/event.json` on one line. A merged report is not a new task report.
   Do not fabricate acceptance from a merge. If feedback cannot be verified, report that limitation.
7. For an unfinished run that cannot be resumed, obtain the owner's decision before
   `task abandon --run-id=RUN_ID --reason="Reason"`. Abandon releases only that run's marker,
   records the reason locally, and creates no fabricated report. Start a new run explicitly.
   Never remove an active lock or evidence just to make a task proceed.

Do not load all historical reports into each task. Use the existing learning skills for explicitly
requested bounded retrospectives and independent review/evaluation. Never automatically change
instructions or perform human approval. Keep the full local archive and lifecycle state outside Git.
Exclude .ai-context/ from production, container and package outputs.

## Remote agents without a local CLI (optional)

Prefer the normal managed task lifecycle above whenever a trusted Git/Node checkout is available.
For GitHub-API-only tasks, use the Remote Agent protocol in the package's
self-improvement/remote/README.md (or read it from the pinned upstream tag through GitHub API).
Only use this route if the consumer has already installed the reviewed report workflow and compatible
package on its default branch. Before changes, record the actual task ID, baseline SHA, start time
and measurable criteria in the agent context. Do not claim a local task start, telemetry or trigger
check that did not occur. Work normally, create the substantive commit, then open a same-repo Draft PR
and send the exact structured /ai-context report creation comment from the guide. Never invent results.
Read the successful workflow envelope, review the canonical report content, re-check base/head and
commit only that returned artifact using an expected-head update. Do not hand-author an equivalent
report, run candidate code on the trusted runner, bypass required CI, or mark ready until CI succeeds.
The runner's manual report carries agent-reported timing and criteria, not verified tests or user acceptance.
This path does not replace local approval, activation, rollback or evaluation. When the optional
ai-context-automation.yml workflow is installed, check its trusted default-branch CI feedback
envelopes for the exact failed run and attempt before changing code or rerunning CI.
Follow the installed Remote Agent protocol to import immutable feedback into the same ordinary PR
with the correction and new bound report (same task ID). If no code changes are needed,
a feedback-only commit in the same PR may retain the existing bound report. Do not append a
commit solely for final successful CI; import the verified success in the next ordinary PR.
At task start, inspect the latest successful trusted reconciliation job (when supported by the installed version) and earlier
unimported collector envelopes. Import canonical missing events into the current ordinary PR;
verify parent checksums, current head and identical existing bytes. Explicitly report missing or
unavailable historical attempts and incomplete windows; never assume READY means full feedback.
Before requesting learning confirmation, report coverage gaps to the owner.
If automation is unavailable, use CLI feedback when possible and disclose missing evidence.
Read latest merged trigger summary; report READY and recommendation ID to owner, and start
learning-agent only on explicit user confirmation. Never relax CI or fabricate observations.
If workflow or authorization fails, report the blocker.

For PR-level Feedback v2, verify every data.reports binding in the trusted envelope,
not a single top-level runId. Check exact PR/head/attempt, parent checksum, code tree, and canonical
bytes. Use normalized per-run evidence links for deduplication against legacy records; never synthesize
or rewrite a canonical group. See the installed feedback and remote README. Do not import v2 into an
older consumer. All parents must be available; report missing parent/head coverage explicitly.
