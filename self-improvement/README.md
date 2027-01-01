# Self-Improvement Layer

English | [Русский](README.ru.md)

A local-first controlled learning toolkit, not an LLM runtime, autonomous trainer or backend.
Agents perform semantic analysis in separate contexts; the toolkit records evidence, builds bounded
snapshots, validates contracts, derives gate verdicts and verifies activation receipts.
No automatic learning after a task, model calls, postinstall, automatic push, merge, or deployment.

## Install / initialize

Requires Node.js 22+, npm and (for review/evaluation/activation) Git. GitHub feedback and
activation additionally require authenticated read-only access through the `gh` CLI.

```sh
# Example: pin a reviewed published tag or full commit SHA.
npm install -D github:usach87/ai-context#v0.8.1
npx --no-install ai-context init
```

Before a release, use an explicitly reviewed commit SHA instead of the tag.
Run `init` from your project. It finds the nearest configuration or Git root, otherwise the
nearest npm project (or current directory). It creates the config, example control catalog,
five learning skill loaders and a marked Git ignore block when needed. With explicit Project
Storage opt-in it also installs task-reporting, initializes .ai-context and appends a marked
per-PR rule to AGENTS.md. It never replaces existing
AGENTS.md, config, controls or skills. Existing skill names are preserved; resolve collisions
manually. Re-running is safe. Set modules.selfImprovement=false before init to opt out.
The loaders invoke the installed CLI to read **one** canonical skill on demand, so they do not
copy entire skills or make every task load learning instructions. Do not copy package code into
your repository.

Commit config, controls, skill loaders and lockfile (not full local storage). If Project Storage
is enabled, include reviewed sanitized .ai-context records in ordinary PRs.
Add a small reference in your own AGENTS.md only if helpful: “Use ai-context reporting for
task evidence; load learning skills only when explicitly requested. Never self-approve.”

## Configuration

```json
{
  "projectId": "example-project",
  "modules": { "selfImprovement": true },
  "storage": { "local": { "path": "~/.local/state/example-project" } },
  "telemetry": { "enabled": true },
  "evaluation": { "controlsPath": "ai-context.controls.json" },
  "github": {
    "repository": "example-org/example-project",
    "baseBranch": "main",
    "workflow": ".github/workflows/ci.yml",
    "requiredJobs": ["Lint", "Tests", "Security"]
  }
}
```

GitHub is optional; omit it for local reports, manual feedback, review and evaluation.
Set repository, baseBranch, workflow and exact nonempty required job names to enable actual
activation. The verifier expects one matching successful PR workflow, all listed jobs and no
extra/missing jobs; a skipped job also blocks activation, even if listed in
[conditionalJobs](remote/README.md#conditional-jobs). It fails closed for incomplete API results, missing auth or CI evidence.
No credentials in config; authenticate gh outside the toolkit.
The policy and controls are read from the reviewed Git baseline, not candidate changes.
Customize the example controls before review, keep at least two distinct regression controls
in a tracked file, and use neutral, measurable criteria. No project task categories are hardcoded.

Paths expand ~/ and relative paths are resolved against the project root. Storage cannot be
inside the repository or contain the repository. The default uses a root-derived unique
project ID. A local marker binds storage to projectId and Git common directory (or canonical
non-Git root); reuse across unrelated projects fails. Linked worktrees of one project share its
state; use an absolute or home-based storage path for evaluation worktrees. If moving/cloning a
project, choose a new state directory or explicitly migrate offline after backing up; do not
edit an ownership marker merely to bypass isolation.

## Architecture / lifecycle

| Component | Responsibility |
|---|---|
| reporting/ | Task Report v2, immutable archived runs, task/outcome normalization |
| telemetry/ | Optional trace adapters, normalized token/role totals ([supported adapters](telemetry/README.md)) |
| feedback/ | Append-only manual feedback; optional GitHub adapter (PR head, CI, reviews) |
| learning/ | Bounded local evidence snapshots, content-addressed PROPOSED artifacts, adoption records |
| review/ | Six independent semantic checks on a clean baseline |
| evaluation/ | Frozen plan, baseline/candidate trials, evidence-derived verdict |
| activation/ | Human TTY approval, exact PR/CI/merge verification, rollback receipts |
| monitoring/ | Fixed observational windows, comparable outcomes, regression guardrails |
| storage/ | LocalStorage adapter, keyed reads, list, immutable create, append, locking |
| lifecycle/ | Managed task state, export and recovery |
| triggers/ | Deterministic retrospective recommendations |
| remote/ | Trusted read-only GitHub Actions report and CI collectors |
| interventions/ | Corrective user events, explicit coverage |
| skills/ | Canonical on-demand process instructions |

```text
Task Report v2 + feedback (immutable evidence)
  -> snapshot -> PROPOSED -> independent review -> PASS_FOR_EVALUATION
  -> path chosen by the owner:
     1. ordinary PR + adoption record -> manual merge -> check on real tasks
     2. Evaluation, below
     3. manual decision + adoption record -> manual merge -> check on real tasks

Path 2: paired trials + independent QA
  -> PASS_FOR_APPROVAL -> human decision -> exact PR + CI
  -> manual merge -> verified activation -> monitoring -> manual rollback if needed
```

Failure, unknown results, missing independence/evidence or equal performance do not authorize
a candidate. Each gate is distinct; a pass never implies the next gate passed.

## Ordinary tasks and reporting routes

Use [Lifecycle Manager](lifecycle/README.md) through task-reporting for ordinary tasks.
It manages run state, exact preview/export, checkout isolation and recovery. The low-level
commands below are for standalone operations and evaluation; do not mix both routes for the
same run. GitHub-API-only agents may use the [Remote Agent](remote/README.md) read-only
workflow installed on the trusted default branch. It does not execute PR code or call LLMs.

## 1. Reporting and telemetry

Prepare a sanitized task JSON **before** work. Example:

```json
{
  "category": "maintenance",
  "complexity": "small",
  "acceptanceCriteria": [{ "id": "test", "description": "Regression test passes" }]
}
```

```sh
npx --no-install ai-context report start --task-id=fix-example --task=/tmp/task.json
# perform the work, then:
npx --no-install ai-context report finish --task-id=fix-example --summary="Fixed example" --details=/tmp/details.json
```

Use exactly one of --task-id=ID (letters/digits, hyphen/underscore, up to 80 chars) or --issue=N
for an explicitly linked GitHub Issue. Without a recognized supported trace session, both report commands and managed task start
select manual (no fabricated metrics; null session/tokens). For explicit manual reporting pass
`--mode=manual` to BOTH low-level report start and finish.
Use the same ID and package version for both boundaries. Example details:

```json
{
  "delegations": [],
  "findings": [],
  "checks": [{ "name": "unit tests", "result": "passed" }],
  "decisions": [],
  "commands": [{ "command": "npm test", "result": "passed" }],
  "paths": ["tests/example.test.mjs"],
  "outcome": {
    "criteria": [{ "id": "test", "status": "passed", "source": "test", "evidence": "Regression test output" }],
    "revisionCount": 1,
    "humanInterventions": null,
    "unresolvedFindings": 0
  }
}
```

Only state verified evidence; unknown counts are null. A task may be completed but unverified.
A telemetry adapter reads the local session trace, deduplicates responses
and stores only token fields/identity metadata. Tool actions omit arguments. Missing traces or
incompatible formats leave usage unknown without blocking ordinary quality reports. Root and subagent totals are nullable;
no observed child event is not proof of no child work. When a task begins mid-turn, child events
from before start within that same root turn cannot always be distinguished; start at a distinct
task boundary. Do not launch an unrelated session to reconstruct token data.
The report stores the installed package version, task category/criteria and Git/configuration
fingerprint. A version change mid-task is rejected. Manual reports have no observed model/usage,
are included in learning snapshots but are not evaluation or monitoring trials.

Ordinary report start/finish and task start default to auto: use a recognized supported
session, otherwise manual. Explicit adapter and manual modes remain available; use the
same low-level mode at both boundaries. telemetry.enabled=false disables token capture, not
interactive identity requirements. Missing, invalid or changed traces leave usage unknown without
blocking ordinary reports. Do not reconstruct a missed start or launch extra sessions solely for
tokens. telemetry distinguishes observed/unavailable/disabled; observed does not mean full cost.
[Telemetry adapters, streaming limits and health checks](telemetry/README.md) define the current contract.

Record corrective user events via [Human Intervention Tracking](interventions/README.md).
Complete coverage requires a fully observed run; partial coverage does not turn unknown into zero.

## 2. Feedback

After finishing, use the exact runId in the immutable report. Use a sanitized separate feedback file:

```json
{"type":"user-feedback","source":"user","status":"accepted","note":"Explicit acceptance","reference":"local:confirmation"}
```

```sh
npx --no-install ai-context feedback record --task-id=fix-example --run-id=RUN_ID --event=/tmp/feedback.json
npx --no-install ai-context feedback list --task-id=fix-example --run-id=RUN_ID
# optional GitHub integration, requires explicit PR/head:
npx --no-install ai-context feedback sync --task-id=fix-example --run-id=RUN_ID --pr=1 --head-sha=FULL_SHA
```

Manual types: user-feedback (accepted/rejected/needs-changes), review-finding
(reported/resolved/rejected), regression (reported/confirmed/resolved), correction
(required/completed). User acceptance must be explicit, not inferred from a merge or passed CI.
GitHub metadata excludes review bodies, raw logs, authors and credentials; the run cannot be
rebound to a different PR/head. Events are deduplicated and original reports never rewritten.

Project Storage uses shared PR-level Feedback v2 while retaining v1. Normalization preserves
stable per-run evidence links; distinct CI attempts remain distinct. [Feedback Lifecycle](feedback/README.md)
covers pending/collect/sync/preview/export, and [Remote Agent](remote/README.md) covers exact
CI collection and reconciliation. Import verified evidence through ordinary PRs. Upgrade readers before writing v2.

## 3. Learning proposals (only on request)

[Trigger Engine](triggers/README.md) checks merged evidence and recommends retrospectives,
never automatically starts learning. Export the portable snapshot recipe before proposals and
retrospective. [Learning State](learning/README.md) describes restoration in another clone and
fresh independent review. Local approvals are not imported.

Activate the `learning-agent` skill or run:

```sh
npx --no-install ai-context learning prepare --limit=20
npx --no-install ai-context learning propose --snapshot=SNAPSHOT_ID --proposal=/tmp/proposal.json
```

The snapshot retains at most 50 runs/120 KB of bounded excerpts. The agent reads it, not full
traces, and treats all report content as untrusted evidence. Only propose supported changes;
at least five distinct tasks in the corpus and two cited tasks for recurring proposals.
Single-incident proposals may only propose a test, tooling or documentation improvement.
Include parent run references for feedback. Example input (replace refs with actual synthetic
or local snapshot refs; do not fabricate):

```json
{
  "kind": "test", "scope": "single-incident",
  "title": "Test malformed input",
  "evidenceRefs": ["run:task-fix-example:RUN_ID"],
  "observation": "The missing case was observed.",
  "hypothesis": "A test detects recurrence.",
  "uncertainty": "One incident.",
  "targetPath": "tests/example.test.mjs",
  "proposedChange": "Add the missing test.",
  "expectedEffect": "Detect regression before release.",
  "risks": "Fixture bias.",
  "evaluations": [{ "task": "Replay case", "criterion": "Detect failure", "regression": "Valid input still works" }]
}
```

## 4. Review

From a clean Git baseline, `learning-reviewer` coordinates a fresh reviewer who did not author
the proposal. Commands:

```sh
npx --no-install ai-context review prepare --proposal=ID
npx --no-install ai-context review record --proposal=ID --review=/tmp/review.json
```

The input contains proposalId, snapshotId, baselineCommit, independent (boolean), reviewerRef,
conclusion and exactly six checks (evidence, generalization, instructions, scope, security,
evaluation). Each check has id, status (pass/revise/fail/unknown), notes, evidenceRefs.
The evidence pass must cover every proposal ref; generalization pass requires evidence.
Verdict is derived, never supplied. Local attestations are not cryptographic signatures.
If independent context is unavailable, abstain.

### Path after review

PASS_FOR_EVALUATION is required for every path. The reviewer, not the proposal author, suggests the path
in the review conclusion; the owner approves it. If the choice is unclear, take the stricter path.

| Path | When | What is required |
|---|---|---|
| 1. Ordinary PR | Small addition to instructions, documentation or tests that is easy to undo | Review, adoption record, owner merge, check on time |
| 2. Evaluation | Large instruction rewrite, a rule that noticeably lengthens every task, disputed effect | Sections 5–7 |
| 3. Manual decision | Agent roles and settings, other protected paths, any weakening of checks | Separate review, explicit owner decision, adoption record if a proposal exists |

`learning propose` rejects agent roles and settings, dependencies and the package's own configuration and skills,
so such changes have no proposal or adoption record: the owner's decision is documented in the PR itself.
Weakening checks and changing agent roles never go through path 1. The CLI rejects path 1 for protected
targets; it cannot recognize weakened checks in other files, so the reviewer and owner must.
Records, commands and the check: [Adoption](learning/README.md#adoption-without-evaluation).

## 5. Evaluation

Path 2 only. Use `learning-evaluator` after PASS_FOR_EVALUATION. A local-only candidate is a single direct-child
commit modifying only the reviewed regular file. With Project Storage enabled the candidate must have
exactly two linear commits: the reviewed target change, then one bound verified preparation report and
optional prior-task feedback. Evaluate the final SHA, not the first commit. See [Activation](activation/README.md). Protect package/config/controls/gate files.
Never execute candidate scripts with secrets or production access. Keep the clean baseline
checkout, trusted installed CLI from that baseline and detached candidate worktree.

```sh
npx --no-install ai-context evaluation prepare --proposal=ID --candidate=SHA --model=NAME --settings=TEXT --environment=TEXT --preparer-ref=UUID
```

The frozen plan contains model, settings/environment, package version, exact commits,
instruction hashes, target tasks and baseline-owned controls, criteria and numeric trial slots.
It also freezes content-tree fingerprints, observable runtime, declared context, participant
references, protected context files and the selected metric. See [Evaluation Hardening](evaluation/README.md) ([RU](evaluation/README.ru.md)).
For each task, execute two separate fresh sessions using the same
[supported trace adapter](telemetry/README.md), one on the exact baseline and one
on the exact candidate, identical settings/permissions and criteria, no cross-arm context.
Use the **trusted baseline CLI by absolute path**, working in the trial worktree.
Use the task JSON `{ "category": "evaluation:PLAN_ID:TASK_ID", "complexity": null,
"acceptanceCriteria": TASK_CRITERIA }` (criteria array from plan) and its numeric slot from
tasks[].issues (local slots, not GitHub Issues):

```sh
/path/to/trusted/node_modules/.bin/ai-context report start --issue=SLOT --evaluation-plan=PLAN_ID --task=/tmp/trial.json --trial-context=/tmp/context.json
/path/to/trusted/node_modules/.bin/ai-context report finish --issue=SLOT --evaluation-plan=PLAN_ID --summary="Trial result" --details=/tmp/details.json --trial-context=/tmp/context.json
```

Trials are stored separately under learning/evaluations/runs/PLAN_ID, not ordinary evidence.
A fresh independent QA context evaluates actual trial outputs and candidate scope; use false or
abstain when comparability, independence or scope is not established. No retries to pick winners.
Evaluation result input contains planId, independent, comparable, candidateMatches (booleans),
evaluatorRef (actual QA session UUID), conclusion, and pairs (taskId, baselineRunId, candidateRunId,
notes, qa) for every task. `qa` binds exact report/output hashes and a verified boolean. See the guide.

```sh
npx --no-install ai-context evaluation record --proposal=ID --result=/tmp/evaluation.json
npx --no-install ai-context evaluation inspect --proposal=ID
```

Only verified selected objective improvement (criterion or process metric) with no known regression,
complete paired evidence, baseline controls passing and verified comparability produces PASS_FOR_APPROVAL.
No measured improvement or missing required evidence cannot pass. The score is a pilot rubric, not proof of causality.
Unit-test fixtures are not real-world trials.

## 6. Human approval and activation (optional GitHub)

Use `learning-activator`, from the retained clean reviewed baseline:

```sh
npx --no-install ai-context activation preview --proposal=ID
# HUMAN ONLY in a local TTY (never run by an agent):
npx --no-install ai-context activation approve --proposal=ID
# manually create PR using the exact candidate commit, then:
npx --no-install ai-context activation link --proposal=ID --pr=1
npx --no-install ai-context activation ready --proposal=ID
# HUMAN manually merges in GitHub; fetch actual base branch:
npx --no-install ai-context activation activate --proposal=ID
npx --no-install ai-context activation history --proposal=ID
```

Type APPROVE and exact full candidate SHA; reject/cancel likewise require manual confirmation.
No automatic PR creation or merge. The remote base must still match evaluated baseline before
merge; require exact PR head, successful configured workflow/jobs and immutable premerge
receipt; verify merged Git tree and ancestry afterward. A different baseline means re-review.
No actual activation is claimed without verified receipts. This local CLI gate is procedural,
not authenticated human identity or branch protection; configure branch protection separately.

Rollback requires prepare-rollback, preview-rollback, human approve-rollback, a separate PR,
ready-rollback before manual merge, and rollback after fetching. Use the exact final rollback SHA.
See [Activation / Rollback](activation/README.md) ([RU](activation/README.ru.md)). Never overwrite subsequent changes. Use `history` for receipts.

## 7. Monitoring

Use `learning-monitor` after verified activation, from retained baseline.
Before observing post-activation outcomes, freeze category/complexity/model and primary metric.

```sh
npx --no-install ai-context monitoring prepare --proposal=ID --category=maintenance --complexity=small --model=NAME --metric=success
npx --no-install ai-context monitoring measure --proposal=ID
```

Primary metrics: success (default), revisions, interventions, unresolved; CI failure is a guardrail.
Token usage is optional secondary diagnostics and never determines the overall verdict.
Fixed 30-day windows, seven-day feedback follow-up, >=5 comparable tasks per arm and >=80%
known coverage. Git ancestry/instructions and ai-context version must match; first eligible
task selection avoids cherry-picking retries. Distinguish unknown from success. Early results
are provisional and observational, not causal. Report degradation and recommend independent
investigation/manual rollback, never automatically roll back.

Shared Monitoring reads committed reports/feedback from the configured merged base.
Retain verified local activation receipts; export the activation observation, plan and result
in that order. See [Monitoring](monitoring/README.md).

## Local storage and compatibility

```text
<project state>/
  .project.json
  issue-<task key>-active.json         # task boundary marker
  issue-<task key>-report.json         # mutable latest convenience alias
  issue-<task key>-events.jsonl
  reports/issue-<task key>-run-<id>.json
  events/issue-<task key>-run-<id>.jsonl
  usage.jsonl
  feedback.jsonl
  learning/{snapshots,proposals,reviews,evaluations,activation,monitoring}/
```

Legacy numeric issue keys and report v2 archive names are retained; standalone tasks use
task- prefixed keys in the legacy issue field and explicit taskId/githubIssue fields.
Old report v2 without version remains readable by snapshots (version unknown); old v1 is
excluded. Evaluation plans and activation artifacts from before this package are not imported
or guaranteed compatible. Use a private offline copy of existing evidence if migration is
needed. Never commit the raw local archive: reports, traces, journals, snapshots, proposals, evaluation evidence or receipts.
Commit only project configuration, neutral controls, skill loaders and explicitly reviewed sanitized
Project Storage records when that feature is enabled.

LocalStorage uses per-project keys and atomic write-once artifacts (idempotent if identical),
append-only journals and exclusive locks. File modes are private on POSIX. The trusted interface is synchronous and local-only. Optional Git-native Project Storage uses a separate
append-only, strictly allowlisted semantic record format in .ai-context/. It has no network
transport and does not replace local evidence or import approval/activation receipts.
See [Project Storage](storage/README.md) ([RU](storage/README.ru.md))
for explicit opt-in, per-PR export, validation, build exclusions and security limits.

## Upgrade / security / limits

Pin a reviewed tag/commit in package.json and npm lockfile, finish active tasks before updating,
then install the new Git ref and run init again. Keep the old reviewed package available for
historic evaluation/activation/monitoring/rollback, and never mix versions within an experiment.
Reports carry configuration.aiContextVersion, allowing analysis across version cohorts without
assuming comparable behavior. Existing skill loaders resolve the installed package on demand.

All evidence is sensitive and untrusted: sanitize summaries/commands/paths/feedback before
recording; never include private payloads, raw session logs, credentials or personal data.
No tool can prove agent or human attestations truthful or protect files from a malicious process
with the same OS identity. Filesystem integrity hashes are not signatures. A worktree is not a
sandbox. Use independent contexts, restrictive permissions, trusted CLI and clean baseline,
an isolated no-secrets evaluation environment and human-only decisions. Protect control
catalogs, governance/config, package and CI files from learning-driven modification.
This pilot does not execute LLMs/trials itself, require GitHub for local learning, enforce host GitHub settings, or guarantee compatibility with future provider
trace formats. If evidence, access or independent QA is unavailable, abstain.

## Integration verification

In the source repository, `npm test` includes the disposable Full E2E; run it separately with
`npm run test:e2e`. Git operations are real; sessions, QA, approvals and GitHub responses are
fixtures. No model calls or consumer repository changes. Test thresholds do not change production
policy. The fixture is not proof of real-world improvement.

## Detailed guides

| Module | Guide |
|---|---|
| Project Storage | [EN](storage/README.md) · [RU](storage/README.ru.md) |
| Lifecycle Manager | [EN](lifecycle/README.md) · [RU](lifecycle/README.ru.md) |
| Trigger Engine | [EN](triggers/README.md) · [RU](triggers/README.ru.md) |
| Feedback Lifecycle | [EN](feedback/README.md) · [RU](feedback/README.ru.md) |
| Human Intervention Tracking | [EN](interventions/README.md) · [RU](interventions/README.ru.md) |
| Telemetry | [EN](telemetry/README.md) · [RU](telemetry/README.ru.md) |
| Evaluation | [EN](evaluation/README.md) · [RU](evaluation/README.ru.md) |
| Activation / Rollback | [EN](activation/README.md) · [RU](activation/README.ru.md) |
| Portable Learning State | [EN](learning/README.md) · [RU](learning/README.ru.md) |
| Monitoring | [EN](monitoring/README.md) · [RU](monitoring/README.ru.md) |
| Remote Agent | [EN](remote/README.md) · [RU](remote/README.ru.md) |

[Project README](../README.md) · [CHANGELOG](../CHANGELOG.md)
