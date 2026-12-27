# Portable Learning State

Reuse project learning across clones without synchronizing local storage. Goal: better future tasks.
No new service, database, daemon, model calls or automatic Git writes.

## Publish

When Project Storage is enabled, learning prepare or trigger prepare creates a local bounded snapshot
and returns a recipeId and artifact. The recipe contains its snapshotId, original source commit,
selection mode (head or trigger), producing package version, limit and ordered evidence references. It contains no duplicated
report excerpts, raw sessions or participant identities. Its ID and Project Storage envelope are
checksummed. Ordinary prepare reads committed HEAD; trigger prepare uses its configured committed
base. Local-only preparation is unchanged.

```sh
npx --no-install ai-context learning prepare
npx --no-install ai-context storage preview --artifact=learning/snapshot-recipes/RECIPE_ID.json
npx --no-install ai-context storage export --artifact=learning/snapshot-recipes/RECIPE_ID.json
npx --no-install ai-context storage preview --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage export --artifact=learning/proposals/PROPOSAL_ID.json
```

Create a proposal using learning propose and the returned snapshotId before exporting it. For a
trigger retrospective publish recipe, proposals, then retrospective; include genuine task report
where project CI requires it. Review all sanitized artifacts and commit them in the normal PR.
Publish review before evaluation plan, plan before evaluation result. For portable proposals,
shared link validation checks referenced evidence, review, plan and result identities. Legacy
observations without recipes remain valid. Nothing is committed/pushed by the package.

## Adoption without Evaluation

Records for paths 1 and 3 of [Path after review](../README.md#path-after-review). They need Project Storage
and a local independent PASS_FOR_EVALUATION review whose baseline is in the current history. If the target
changed on the base branch since that review, review again. A configured base ref and full Git history are required.
Path 2 uses the Activation records instead.

Create the adoption in the same PR as the change. adoption.json:

```json
{
  "reviewId": "REVIEW_ID",
  "path": "pull-request",
  "metric": {
    "description": "Independent review found weak tests",
    "eligible": "Tasks that changed tests and had independent review",
    "direction": "decrease"
  },
  "baseline": { "matched": 6, "eligible": 18, "runRefs": ["run:task-example:RUN_ID"] },
  "checkAfterTasks": 20
}
```

- path: pull-request (rejected for protected targets) or manual-review.
- metric.eligible fixes which tasks count before results are known. direction: decrease or increase.
- baseline: null when there is no earlier data; unknown is not zero. runRefs: up to 50 published reports.
- checkAfterTasks: required, 1–50 (one snapshot holds at most 50 runs and 120 KB; with long
  reports choose fewer), no default. The fallback is always 30 days from createdAt.

```sh
npx --no-install ai-context learning adopt --proposal=PROPOSAL_ID --adoption=/tmp/adoption.json
npx --no-install ai-context storage preview --artifact=learning/adoptions/ADOPTION_ID.json
npx --no-install ai-context storage export --artifact=learning/adoptions/ADOPTION_ID.json
npx --no-install ai-context learning adoptions
```

Export the proposal and its review first. A proposal can be adopted once. The adoption takes effect only
when its record reaches the configured `triggers.baseRef`: `learning status` shows PENDING_MERGE, then ACTIVE.
`learning adoptions` lists adoptions on that branch with progress and due dates. The
[ADOPTION_DUE rule](../triggers/README.md#rules) reminds about the check.

After the retrospective, save the result. result.json:

```json
{
  "snapshotId": "SNAPSHOT_ID",
  "observed": { "matched": 2, "eligible": 15 },
  "decision": "KEEP",
  "checkAfterTasks": null,
  "conclusion": "Short conclusion and limitations"
}
```

```sh
npx --no-install ai-context learning adoption-result --adoption=ADOPTION_ID --result=/tmp/result.json
npx --no-install ai-context storage preview --artifact=learning/adoption-results/RESULT_ID.json
npx --no-install ai-context storage export --artifact=learning/adoption-results/RESULT_ID.json
```

Prepare the snapshot after the adoption, or its last EXTEND, is merged and export its recipe before the result. observed.eligible cannot
exceed the snapshot tasks started since then; each result covers its own period. decision is KEEP, REVISE, REMOVE or EXTEND. EXTEND requires a new
checkAfterTasks and restarts both limits: only tasks started with the merged EXTEND result count. Other decisions
are final and take null. KEEP requires observed counts. If the 30 days passed with few eligible tasks, draw no
conclusion about benefit: use EXTEND or ask the owner.
The result is an observation on different tasks and a small sample, not proof, and a recommendation to the owner.
Changing or removing the rule is a separate PR; there is no automatic rollback. Records are immutable: when undoing
the change keep `.ai-context` as is and record the outcome as REMOVE; a full `git revert` fails validation.

If parallel PRs both add an adoption of one proposal or a final result, `storage validate --base` rejects the second PR
once it is updated from the base branch. If both were merged anyway, history stays readable: the effective adoption is
the one with a final result, else with any result, else the earliest; its earliest final result closes it. The others
are listed in `conflicts`. Results on an unmerged branch appear in `pendingResults` and change nothing yet.

## Restore in another clone

Use the same projectId, installed compatible package and separate local state path. Fetch normal
Git history and checkout a clean baseline containing the published records.

```sh
npx --no-install ai-context learning status --proposal=PROPOSAL_ID
npx --no-install ai-context learning restore --proposal=PROPOSAL_ID
npx --no-install ai-context review prepare --proposal=PROPOSAL_ID
```

Status lists recipe IDs, local cache presence and published review/evaluation/activation
observations. Restore reads committed HEAD, not uncommitted artifacts. It reconstructs the exact
snapshot using the historical source commit and frozen selection rules, checks snapshotId and
ordered evidence refs, normalizes the proposal and checks its original hash. Writes only immutable
local snapshot, proposal and recipe files; refuses conflicting existing bytes. Multiple recipes can
refer to the same snapshot; optionally specify --recipe=ID. Existing approvals are not imported.
Re-review against current baseline, then run fresh evaluation if needed. Published results are
reported evidence, not executable instructions, authorization, or a substitute for local trials.

Full history containing the original source commit is required (not a shallow clone missing that
commit). If a source commit was discarded by history rewriting or an old proposal lacks a recipe,
use original local evidence or create a new snapshot/proposal. If selection rules change in a later
package, reconstruction fails closed; use the original compatible version. No automatic migration,
local archive sync or resumption of incomplete evaluations or human approvals. A snapshot recipe
does not restore trigger preparation/record state. Monitoring reads shared evidence; see [guide](../monitoring/README.md).
