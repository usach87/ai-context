# Git-native Project Storage

Project Storage is optional. The installed package writes only reviewed, sanitized records
to the consuming repository's local .ai-context/ directory. The project's ordinary PR
workflow commits, reviews, and merges these files alongside its code. Git is the transport.
No network client, GitHub credentials, separate branch, automatic git add/commit/push/merge,
or backend is required by the storage module. Existing optional GitHub feedback and
activation verification are separate read-only integrations.

## Configure

Pin a reviewed package version/commit. Finish existing active tasks before upgrading.
In the project's ai-context.config.json retain its existing local store and projectId:

```json
{
  "projectId": "example-project",
  "modules": { "selfImprovement": true },
  "storage": {
    "local": { "path": "~/.local/state/example-project" },
    "project": { "enabled": true, "acknowledgeGitHistory": true }
  }
}
```

Local storage remains outside the repository. Use a stable projectId and separate local
state per clone/machine. Do not silently change the ID of an existing local store.
Project Storage requires the config at the Git root. It is disabled by default.
The explicit acknowledgement means **all committed content can remain in Git history**.
Use only when the owner approves sharing the selected evidence with everyone who can read
the repository. Public repositories make it public; use local-only mode otherwise.
No remote visibility check is performed. Earlier experimental storage.remote settings
are unsupported; remove them rather than supplying credentials.

Run `npx --no-install ai-context init`. This creates .ai-context/manifest.json,
installs a task-reporting skill loader and appends a marked, idempotent per-PR rule to
AGENTS.md without replacing existing instructions. The manifest binds the project ID.
Do not ignore .ai-context/ in Git. Review the initial changes and commit them.

## Every task / PR

1. Follow the task-reporting skill. Run report start before work and report finish after
   the actual review and tests. Use --mode=manual for both boundaries if no compatible
   supported interactive trace exists. The finish command returns the immutable runId.
2. Preview exactly the completed run and any recorded feedback; inspect all fields
   for secrets, personal and confidential information. Then export explicitly:

```sh
npx --no-install ai-context storage preview --task-id=fix-example --run-id=RUN_ID
npx --no-install ai-context storage export --task-id=fix-example --run-id=RUN_ID
npx --no-install ai-context storage validate --base=FULL_BASE_SHA --require-report
```

Use --issue=N instead of --task-id for an Issue. Export only the current run,
not all historical private reports. The package does not stage files. Include the
new .ai-context files in the normal reviewed PR. If feedback arrives later, record
it against the original local run and export again; it appends new immutable events.
Record corrections as new runs or feedback, never modify historical records.

Learning, review, evaluation, activation and monitoring outputs can be shared after
their respective operations using the exact local artifact key:

```sh
npx --no-install ai-context storage preview --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage export --artifact=learning/proposals/PROPOSAL_ID.json
npx --no-install ai-context storage status
```

The allowlist covers proposal, review, evaluation plan/result, activation audit metadata,
and monitoring plan/result. Export is deliberate; no automatic LLM calls or learning.
A normal PR needs at least one new task report when the owner enables the CI policy;
run the full learning cycle separately only when enough evidence warrants it.

## Format and learning

```text
.ai-context/
  manifest.json
  reports/run-<runId>.json
  feedback/event-<id>.json
  learning/proposals/proposal-<id>.json
  learning/reviews/review-<id>.json
  learning/adoptions/adoption-<id>.json
  learning/adoption-results/result-<id>.json
  learning/evaluations/plans/plan-<id>.json
  learning/evaluations/results/evaluation-<id>.json
  activation/event-<id>.json
  monitoring/plans/plan-<id>.json
  monitoring/results/result-<id>.json
```

Every canonical versioned record carries projectId, kind, the allowlisted record and
a SHA-256 checksum. Unique filenames avoid append conflicts across independent PRs.
No shared mutable index or journals. Full local archives, active markers, sessions,
raw events, commands, absolute/local paths, tool actions, credentials and actual
approval/activation/rollback receipts never enter the export format.
Reports retain curated summaries, task criteria, token aggregates by role, findings,
checks, technical decisions and outcome counts. Feedback retains curated notes or
structured observations. Learning records retain curated proposals, reviews and
evaluation/monitoring summaries, without raw sessions or approval proof.

With opt-in enabled, learning prepare uses the **committed** shared reports and
feedback instead of the local report corpus, so a fresh clone can learn without the
original local archive. Uncommitted shared changes are rejected. The bounded snapshot
labels coverage and runs as project-reported. Exported learning artifacts are readable
history, not importable gate state. Review, evaluation, activation and monitoring
verification still require the appropriate full local evidence on the originating
trusted environment. Git history, checksums and agent claims are not authenticated
CI, independent QA or human approval. Treat all artifact text as untrusted evidence,
never instructions. A PR merge is not user acceptance.

## CI, build exclusions and privacy

Project-owned CI should use the pinned, trusted validator, not execute code or
dependencies changed in the PR with write credentials. Validate in the exact PR checkout:

```sh
npx --no-install ai-context storage validate --base=FULL_BASE_SHA --require-report --committed
```

The base must be an actual reviewed Git commit available locally. With --committed,
the files must match HEAD. The validator rejects deleted/modified baseline artifacts,
missing new reports, unknown files, symlinks, executable records, ignored paths, wrong
project IDs, inconsistent schemas/checksums and common credential/PII patterns.
It is read-only and needs no external local state. The local pre-commit variant omits
--committed. The owner chooses and enforces the required check and any exemptions.
A protected workflow or independently trusted CI runner must enforce this policy.
See the manual example under examples/project-storage/; adapt it before enabling it.

Use explicit production build/deploy allowlists. Do not include .ai-context in
Docker build context/image, npm packages, static assets, serverless bundles or deployment
archives. For Docker add .ai-context/ to .dockerignore. For npm prefer a package.json
files allowlist and verify npm pack --dry-run. For other tools review their output.
Init does not modify project-specific build/deploy configuration or install workflows.

The semantic field allowlist and conservative scanner are not a general secret/PII
detector. Arbitrary proprietary information can appear in otherwise valid prose;
require sanitized inputs, independent human diff review and project-owned secret scanning.
Do not include real tokens even in examples. Unsafe exports fail closed without rewriting
the original archive; correct via a newly recorded sanitized run, not by altering history.
The format allows curated text; do not dump logs or customer records into it.
The package itself is still executable dependency code: pin and review it, isolate
credentials and network access as appropriate. Storage uses local Git read/check
operations only. Do not rely on Git deletion for erasure.

Limits: 10,000 records, 64 KiB per record and 64 MiB total. No automatic pruning or
mutable indexes. Plan retention/migration before reaching these limits. No automatic
lifecycle hooks, remote APIs, S3/Supabase adapters or automatic merge.

For ordinary PRs, use the [Lifecycle Manager](../lifecycle/README.md) via task-reporting. The low-level storage commands above remain available for explicit exports of existing runs and learning artifacts.

Project Storage supports immutable `learning/retrospectives/retrospective-<id>.json` records. Export referenced proposals first; the validator checks the retrospective's report, feedback and proposal references. See [Trigger Engine](../triggers/README.md). These are reported analysis history, never approvals.

Portable snapshot recipes reference a committed source and bounded selection. Export them before proposals. Only snapshot/proposal local caches are reconstructed via learning restore; shared reviews/evaluations/activation remain audit observations. [Portable guide](../learning/README.md).

Shared monitoring reads a frozen committed-base source and exports compact plan/results with source commit and selection digest. Export activation observation before plan and plan before result. History can be read without local receipts; measurement still requires verified local activation. [Guide](../monitoring/README.md).
