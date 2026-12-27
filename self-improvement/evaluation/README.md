# Evaluation

Goal: sufficient evidence of a useful improvement for future tasks, not token savings or statistical
proof. The package does not run LLMs or approve changes. Evaluation is explicit, under the existing
candidate/rollback contract. Keep the trusted CLI in the reviewed baseline checkout. Use isolated
worktrees with no secrets or live services; Git is not a sandbox.

## Freeze a plan before trials

```sh
npx --no-install ai-context evaluation prepare --proposal=ID --candidate=FINAL_SHA --model=NAME --settings=TEXT --environment=TEXT --preparer-ref=ACTUAL_SESSION_UUID
```

The preparer reference must be the real candidate implementer session UUID. It must differ from
the recorded reviewer reference. Keep actual references, never random fabricated identifiers.
Optional --context-files=FILE accepts a JSON array of tracked regular paths explicitly used as
context (e.g. docs). --metric=criteria (default), revisionCount, humanInterventions or
unresolvedFindings; --min-delta=N (1–100, default 1; criteria fixed at 1). Freeze the metric before
seeing results. Exactly one target task and two controls means six trial executions; existing
proposals with multiple targets/controls retain their whole frozen catalog.

The plan includes exact commits and content-tree hashes (all committed non-evidence paths,
including dependencies' lockfiles, agent instructions, roles, skills and docs), versioned [instruction hashes](../telemetry/README.md#agent-files),
Node version/OS/architecture/Git version fingerprint, explicit settings/environment declarations,
participant refs, task prompts/criteria/slots and package version. Installed dependencies, actual
reasoning/budget, tool permissions and external service versions are not independently observable
by this CLI. Declare them accurately and have QA verify them; if unknown or mismatched, do not
attest comparability. No arbitrary commands, credential capture or network lookups.

## Execute and preserve each trial

Use one fresh actual interactive session per arm and task with the same supported trace adapter, different from the preparer, reviewer and QA. Built-in adapters are Codex and Claude Code; both arms of a trial use the same adapter, and other trace formats are not supported for trials. Never substitute manual or invented session/model evidence.
Use the frozen numeric slot and task JSON as in the main README. Create a JSON context file outside
the worktree with exactly the declared values, e.g.:

```json
{"settings":"same reasoning and budget","environment":"same locked dependencies and permissions"}
```

Pass --trial-context=/tmp/context.json to both report start and finish along with --evaluation-plan.
Start from the exact clean commit, finish with the same HEAD and unchanged index, and keep output
unstaged. Agent instructions, roles, skills and settings, proposal target, known infrastructure, controls and declared
context files must not change during the trial. The finish check hashes changed/deleted tracked
files and new non-ignored files by path, mode and contents; limits 1000 files / 32 MiB. Symlinks,
unsupported paths and hidden index entries are rejected. The snapshot does not cover ignored
files, effects outside the worktree, temporary modifications reverted before finish, or every
possible project-specific harness. A trusted environment and independent QA remain essential.
Preserve outputs and actual check results for review; the digest is not a substitute for them.
A failed integrity check does not produce a valid trial. Do not reset/discard user work or retry
experiments to select winners. Report incomplete and resolve separately.

Observed model identity from the compatible session trace still must match the plan. Token usage
may be absent; no token reduction is required.

## QA and verdict

```sh
npx --no-install ai-context evaluation trial-evidence --proposal=ID
```

Returns frozen slot reports, report hashes, output hashes, counts and criteria. Before reviewing each
preserved worktree, verify its actual output against the archived trial:

```sh
npx --no-install ai-context evaluation verify-output --proposal=ID --task=TASK_ID --arm=candidate --worktree=/absolute/trial/path
```

Repeat for both arms of every task. This command is read-only and rejects changed output. QA must inspect
actual retained outputs and evidence, ideally blind to arm labels. It checks matched settings,
model, dependencies, permissions, actual check results, process counts and candidate scope.
Provide actual QA session UUID as evaluatorRef, distinct from preparer, recorded reviewer and all
worker session IDs. Each pair in the record input contains taskId, baselineRunId, candidateRunId,
notes and the object qa:
```json
{
  "baselineReportHash": "FULL_SHA256",
  "candidateReportHash": "FULL_SHA256",
  "baselineOutputHash": "FULL_SHA256",
  "candidateOutputHash": "FULL_SHA256",
  "verified": true
}
```

Only set verified=true after actual independent checking; use false or abstain when unavailable.
Hash binding detects mismatched archives, not dishonest attestations. UUID inequality is not proof
of agent independence or authenticated identity.

Default criteria metric retains the target failed-to-passed rule. Process metrics require all
baseline and candidate criteria pass and known selected counts for every pair. Aggregate target
improvement must meet the frozen minimum; controls may not worsen. Any known increase in paired
revision/intervention/unresolved counts or failed candidate criterion is a regression. Unknown
non-selected counts are not treated as zero or evidence of improvement. Agent-only criterion
claims and unverified QA cannot pass. Incomplete or no improvement => INCONCLUSIVE; regression
=> FAILED; verified improvement without regression => PASS_FOR_APPROVAL. No weighted universal
score and no token-based approval gate.

Record/inspect as before. Local immutable evidence retains full identities and hashes.
Project Storage exports only sanitized policy, tree/runtime digests, context paths, output
digests, counts and criteria, not participant references or raw prompts, settings, environment,
trial files, or authorization receipts. Historical v1 plan/result shape remains readable under
its original policy; do not mix package versions within an experiment. Existing approvals are
not silently recomputed under the new rubric. Use the original package for old experiments if
other contracts differ. Tests are synthetic experiments, not evidence of actual improvement.
