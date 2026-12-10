# Portable Learning State v0.4.5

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
does not restore trigger preparation/record state. Monitoring reads shared evidence since v0.4.6; see [guide](../monitoring/README.md).
