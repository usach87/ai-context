# Trigger Engine

Optional deterministic recommendations. No model calls, daemon, hooks, remote
storage, fetch, automatic learning, instruction changes or merges. The existing
AGENTS.md -> task-reporting skill checks once at the beginning of a task.
The owner explicitly requests a retrospective if warranted.

## Enable

Merge the following configuration into the agreed base branch before use.
Keep the existing projectId, enabled Self-Improvement and opt-in Project Storage.
Triggers are disabled by default (including local-only projects).

```json
{
  "selfImprovement": {
    "triggers": {
      "enabled": true,
      "baseRef": "refs/heads/main",
      "taskVolume": { "enabled": true, "minNewTasks": 5 },
      "qaFailures": { "enabled": true, "minTasks": 3 },
      "humanInterventions": { "enabled": true, "minTasks": 3 },
      "adoptions": { "enabled": true }
    }
  }
}
```

Use a full, locally available branch or remote-tracking ref, e.g.
refs/remotes/origin/develop. The owner chooses and maintains this trusted ref;
the package does not fetch or prove that it is the latest server-side branch.
The effective policy and projectId must match the committed base config.
The engine reads bounded Git blobs at the resolved commit, not the current
working tree, index or feature branch. Missing base or artifacts fail closed.
Use the normal project workflow to update the base and review policy changes.

## Rules

- TASK_VOLUME: distinct completed task identities that have never had a completed
  run covered by a merged retrospective. Multiple runs of the same task do not
  inflate the count. Execution completion is not proof of verification success.
- QA_FAILURES: distinct tasks with a newly uncovered failed criterion explicitly
  sourced from test/CI, or newly uncovered GitHub CI failure feedback. A later
  passing result does not erase the observed failure. Checks that did not start or were
  cancelled do not count; see [Feedback](../feedback/README.md#checks-that-did-not-run). Agent-only claims of failed
  checks are not interpreted as QA failures.
- HUMAN_INTERVENTIONS: distinct tasks with a newly uncovered run reporting a
  positive humanInterventions count. Unknown/null is not zero or positive.
  Failed/cancelled runs can contribute to these two quality triggers.
- ADOPTION_DUE: an [adopted proposal](../learning/README.md#adoption-without-evaluation) is due for its check. Off
  unless `adoptions.enabled` is true. Counts distinct completed tasks whose baseCommit already contains the
  adoption record, or the last EXTEND result. Due on checkAfterTasks tasks or 30 days, whichever comes first;
  `due` in the output is TASKS or DAYS. Days are measured to the commit time of the base, not the clock, so the
  snapshot stays reproducible: a base without new commits, or with an earlier commit date, gives no date reminder.
  Only base commits in the history of the base branch count, so work started on a later squashed branch does not.
  A shallow clone is an error, not zero. The rule does not judge
  whether a task matches metric.eligible; the Learning Agent does. A merged final result closes the reminder.

Thresholds are integer 1–50 (ADOPTION_DUE takes its limit from the record), each rule can be disabled. Multiple signals produce
one recommendation. The ID depends on policy and full triggering evidence, not
an unrelated base commit. Output includes counts and at most ten example refs
per signal; it is bounded independently of corpus size. No semantic failure
classification, token regression, revision growth, or Monitoring integration in P0.

```sh
npx --no-install ai-context trigger check
npx --no-install ai-context trigger status
npx --no-install ai-context trigger explain
npx --no-install ai-context trigger history --limit=20
```

Check/status/explain return the same read-only report: DISABLED, NOT_READY or READY.
History returns bounded summaries in ID order (not chronological order).
No local state is created by these commands. A READY result is a recommendation,
not permission to invoke a model or change instructions.

## Explicit retrospective

After owner authorization:
```sh
npx --no-install ai-context trigger prepare --recommendation=RECOMMENDATION_ID
```

This prepares the existing bounded learning snapshot (default max 50 runs,
120 KB; max 12 feedback items per run). New triggering evidence is prioritized,
then other uncovered evidence, then historical context. Read the actual snapshot
and analyze it using the Learning Agent skill. Existing proposal and gate rules
are unchanged. Save any proposals through learning propose. A stale recommendation
fails; if the base advances during analysis, prepare again. No automatic retry
or model invocation.

After actually reviewing the selected snapshot, record a sanitized result file:
```json
{
  "outcome": "NO_PROPOSALS",
  "summary": "Reviewed recurring observations; no supported improvement.",
  "proposalIds": []
}
```

For PROPOSALS supply the IDs of 1–20 locally validated proposals from that snapshot.
```sh
npx --no-install ai-context trigger record --preparation=PREPARATION_ID --result=/tmp/result.json
npx --no-install ai-context storage preview --artifact=learning/retrospectives/RETROSPECTIVE_ID.json
npx --no-install ai-context storage export --artifact=learning/retrospectives/RETROSPECTIVE_ID.json
```

Preview and export referenced proposals **before** the retrospective. Review the
diff, then include it in the project's ordinary retrospective PR. For projects
requiring a new bound report on every PR, use the local managed task lifecycle:
start before analysis, record the actual criteria and results, preview/export and
validate the report against the real PR base. Keep the committed non-evidence tree
clean and unchanged; its existing tree hash is sufficient for code binding.
Commit the reviewed snapshot recipe, proposals (if any), retrospective and report,
then run the same strict storage validation as CI:
```sh
npx --no-install ai-context storage validate --committed --base=BASE_SHA --head=HEAD_SHA --require-report --require-bound-report
```
For an already-open PR with no report, resume a real active run or start a new
verification/publication task and report only its actual work. Do not backdate,
invent a report, introduce dummy code changes or use the remote report protocol
for evidence-only work. Any different consumer policy requires explicit owner
approval; do not disable checks to fix a failed PR. No automatic commit/push/merge.
Retrospectives and proposals are sanitized reported claims, not trusted gate
evidence or human approval. See the installed learning-agent and task-reporting skills.

Only committed retrospectives on the configured base suppress evidence.
Coverage is the exact included run and feedback references, not all reports in
the base, all matching triggers or truncated items. Old reports remain available
as context; late feedback and new runs can trigger again. Below-threshold leftovers
wait for more evidence. A bounded snapshot may cover only part of a recommendation.
Repeated checks are read-only and stable; a local preparation may only be recorded
once (identical retry is safe). Separate agents can still prepare overlapping
retrospectives before either PR merges; coordinate through normal PR review.
There is no distributed exactly-once guarantee. A committed result with no
proposals also consumes coverage. A failed/incomplete analysis must not be recorded.

trigger prepare returns a snapshot recipe artifact. Preview/export it before proposals and retrospective. The recipe reconstructs the exact trigger-selected evidence from the historical base; no trigger preparation or local gate state is imported. [Guide](../learning/README.md).
