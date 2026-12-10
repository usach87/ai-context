---
name: task-reporting
description: Run the deterministic task lifecycle and export reviewed, sanitized Project Storage artifacts for every pull request. Never push or approve learning changes through ai-context.
---

# Task lifecycle for every PR

These instructions are loaded on demand by AGENTS.md. No hooks, background workers, extra LLM calls,
or automatic learning are required. Follow the normal project developer, review and QA workflow.

1. Select the intended named Git worktree/branch before starting. Use a unique task ID (or an
   explicitly linked Issue). Prepare a small sanitized task JSON at a unique per-task temporary
   path outside Git with category, complexity and measurable acceptance criteria.
   Run `npx --no-install ai-context task start --task-id=ID --task=/tmp/task.json`.
   Task start defaults to auto mode (manual if there is no recognized Codex session). Token capture is
   best-effort diagnostics, not a task success criterion. Use explicit manual mode if appropriate.
   A missing or invalid trace leaves usage unknown; continue collecting real outcome evidence.
   The returned runId
   is the only identifier needed for subsequent task commands. Do not invent telemetry.
   Run `npx --no-install ai-context trigger check` once at task start. DISABLED or NOT_READY needs
   no further action. For READY, report the recommendationId and reasons to the owner; do not
   invoke Learning Agent automatically or interrupt the requested development task. If the base
   is unavailable or the policy is invalid, report the blocker; do not fetch or change refs.
2. Execute the task and actual checks under the project instructions. Keep local working drafts
   outside Git. If interrupted, inspect `npx --no-install ai-context task status` and use
   `npx --no-install ai-context task resume --run-id=RUN_ID` in the same checkout.
   Resume does not invent a missing task boundary or attribute new-session tokens to an old run.
3. Before opening or updating the PR, prepare sanitized details (findings, checks, decisions,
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
6. If feedback arrives later, record it against the original local run and repeat preview,
   export, and appropriate validation. A run already merged is not a new report for a later PR;
   use the project's feedback-only policy or a new task report.
7. For an unfinished run that cannot be resumed, obtain the owner's decision before
   `task abandon --run-id=RUN_ID --reason="Reason"`. Abandon releases only that run's marker,
   records the reason locally, and creates no fabricated report. Start a new run explicitly.
   Never remove an active lock or evidence just to make a task proceed.

Do not load all historical reports into each task. Use the existing learning skills for explicitly
requested bounded retrospectives and independent review/evaluation. Never automatically change
instructions or perform human approval. Keep the full local archive and lifecycle state outside Git.
Exclude .ai-context/ from production, container and package outputs.
