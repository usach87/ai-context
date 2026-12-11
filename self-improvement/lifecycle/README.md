# Lifecycle Manager v0.3.0

A synchronous local orchestrator for ordinary tasks. No LLM client, background process,
scheduler, hooks, external storage API, automatic Git mutation or instruction updates.
The project opts in to shared storage as before; no new config is required.
The normal task-reporting skill is invoked by the existing per-PR AGENTS.md rule.
Its loader resolves the installed package on demand. Existing custom skills/rules are
not overwritten; manually review collisions. Local-only consumers can explicitly
invoke `ai-context skill task-reporting` and use the same task CLI without export.

## Upgrade and usage

Finish outstanding tasks before upgrading. Pin a reviewed commit or (once created)
v0.3.0 tag. Re-run explicit init if needed; it preserves existing instructions.
Start in the intended named branch/worktree before doing work. Shared tasks require
the already-initialized .ai-context manifest. Use an explicit task ID or Issue.

```sh
npx --no-install ai-context task start --task-id=fix-example --task=/tmp/task.json
# or --mode=manual at start when no supported interactive trace is available
npx --no-install ai-context task finish --run-id=RUN_ID --summary="Fixed example" --details=/tmp/details.json
npx --no-install ai-context task preview --run-id=RUN_ID
# review every field; use the exact previewId returned:
npx --no-install ai-context task export --run-id=RUN_ID --preview=PREVIEW_ID
npx --no-install ai-context task validate --run-id=RUN_ID --base=FULL_BASE_SHA
```

Use `task context --run-id=RUN_ID` to inspect the frozen task definition and configuration
fingerprint; it does not fetch history or generate context. All commands after start require the explicit UUID, except status which can list
runs for the current checkout. No implicit latest-run selection. The mode is frozen
at start; do not pass it at finish. Task definitions and details follow the reporting
guide. Use --status=failed or --status=cancelled when appropriate. Null usage is unknown,
not zero. A completed execution with missing criteria is still unverified.
Local-only runs stop at FINALIZED.

## States and recovery

STARTING -> RUNNING -> FINALIZED -> PREVIEWED -> EXPORTED -> VALIDATED.
STARTING/RUNNING can explicitly transition to ABANDONING -> ABANDONED, only if no
finished evidence exists. Failure of an operation preserves its last durable state;
failed/cancelled execution is a report outcome, not a lifecycle state.
State files live outside Git under lifecycle/runs/ in existing Local Storage.
The exact prepared final report and sanitized events are frozen under lifecycle/finish/
before archive writes, with a SHA-256 integrity check for recovery. These files are local only and can duplicate evidence.
Historical reports and usage are immutable/deduplicated by runId.

```sh
npx --no-install ai-context task status
npx --no-install ai-context task status --run-id=RUN_ID
npx --no-install ai-context task resume --run-id=RUN_ID
npx --no-install ai-context task abandon --run-id=RUN_ID --reason="Session unavailable"
```

Resume reconciles a start intent with its actual marker or completes a previously frozen
finish without rereading the provider trace. It returns the next explicit action, never
exports or validates automatically. If start failed before the marker, retry start
through resume before executing work; the actual telemetry boundary is the new marker,
not the earlier intent timestamp. If no frozen finish exists, finishing an interactive adapter run
requires its original session identity, not readable token records; a different session cannot be counted
as the original. Abandon by explicit owner decision leaves an audit reason but no report,
then start a separate run. Do not fabricate missing metrics or claim a task completed.
Manual runs never infer tokens.

Mutations are serialized by the existing filesystem storage lock (reporting.lock).
A process killed while holding it can leave a stale lock; verify that no process
is running before manually removing that exact lock. The package never auto-breaks
locks. Other storage locks, corrupt or missing evidence and incomplete traces require
operator inspection. Normal thrown errors release the lock. Separate tasks may run
concurrently between CLI invocations; duplicate active task IDs or observed sessions
are rejected. Worktree and branch identity, package version and Project Storage mode
are frozen; detached shared tasks are rejected. Do not switch branches or upgrade
mid-run. The lifecycle state is not transferred by Git to other machines.

## Export and validation

Preview writes only local state and returns the precise filtered artifacts and digest.
Export requires that digest and recomputes it against current report/feedback; changed
feedback requires a fresh preview. Repeated export is idempotent and uses write-once
Project Storage. No GitHub API or credentials. A repeated finish returns the existing
report status and does not change it. Validation requires a new report for this exact
run relative to the supplied base, and verifies all selected files, baseline history
and Project Storage policies. Revalidate before each PR update; VALIDATED is a local
checkpoint, not a lasting proof of CI or authorization. The project still owns its
required CI check, PR, secret scanning and build/deploy exclusions. A preview is an
explicit procedural confirmation, not a cryptographic human approval.

Low-level report commands remain compatible for ordinary unmanaged runs; managed
active markers cannot be finished through the low-level report CLI. Evaluation trials
continue through their original evaluation workflow. The package does not automatically
load historical context, start a learning cycle, apply proposals, or alter AGENTS.md
during tasks. Feedback/learning/review/evaluation/activation/monitoring retain their
existing commands and independent gates.

Since v0.4.1 task start defaults to auto (manual without a recognized supported trace session). Trace read errors no longer block quality reports: usage is null with a telemetry reason. Observed counts are best-effort, not complete cost. Disable capture with telemetry.enabled=false. Session identity checks still apply.

With v0.4.2, commit reviewed non-evidence changes before finish to capture codeEvidence. Optional shared feedback sync at task start and after PR checks: see [Feedback Lifecycle](../feedback/README.md).

Local Agent is selected by access to a trusted Git/Node.js checkout, not LLM vendor. An ordinary lifecycle does not require an adapter. [Details](../telemetry/README.md).
