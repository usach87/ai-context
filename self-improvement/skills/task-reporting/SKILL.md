---
name: task-reporting
description: Record task evidence and export reviewed, sanitized Project Storage artifacts for every pull request. Never push or approve learning changes through ai-context.
---

# Task reporting for every PR

1. At task start, read the applicable project instructions. Use a unique task ID (or explicit Issue).
   Prepare a small sanitized task JSON at a unique per-task temporary path outside the repository with category, complexity and measurable acceptance criteria.
   Run `npx --no-install ai-context report start --task-id=ID --task=/tmp/task.json`.
   Use `--mode=manual` on BOTH start and finish if a compatible live Codex trace is unavailable.
   Do not fabricate token usage, reviewer work or QA results.
2. Execute the requested task under the project's normal developer/review/QA workflow.
   Before finalizing the PR, prepare sanitized details (findings, checks, decisions, outcome, actual evidence)
   outside the repository; no credentials, customer records, personal data, raw prompts or session traces.
3. Run `npx --no-install ai-context report finish --task-id=ID --summary="Sanitized summary" --details=/tmp/details.json`
   (with the same mode). Record the returned runId. Keep the full local archive outside Git.
4. Run `npx --no-install ai-context storage preview --task-id=ID --run-id=RUN_ID`.
   Inspect every exported field independently for sensitive material. The scanner is only a tripwire,
   not proof of confidentiality. If anything is unsafe, do not export; report the blocker.
   Then run `npx --no-install ai-context storage export --task-id=ID --run-id=RUN_ID`.
   Use --issue=N instead of --task-id for an Issue. Include new .ai-context files in the ordinary PR diff.
5. Run `npx --no-install ai-context storage validate --base=FULL_BASE_SHA --require-report`
   when the project requires a report per PR. Review the diff, including the artifacts, with the normal PR reviewers.
   Never overwrite or delete previous reports. For subsequent corrections, record a new run/feedback event.
   The package does not stage, commit, push or merge; follow the project's ordinary authorized Git workflow.
6. If feedback arrives later, record it against the original local run and export that run again to append new events.
   Publish sanitized learning artifacts only by explicit selection after their respective gates.
   Keep the full local approval and evaluation evidence separate; exported metadata is not authority.

Do not load all historical reports into every task. Use the learning skill for an explicit bounded retrospective.
Do not start a self-improvement cycle automatically in every PR. Exclude .ai-context from production,
container and package outputs according to the project's build rules.
