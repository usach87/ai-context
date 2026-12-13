# AI Context

[Читать на русском](README.ru.md)

A lightweight, tool-agnostic template for organizing codebases so AI coding agents can find the **minimum context required for a task**.

It is intentionally small and does not prescribe a language, framework, architecture, or AI vendor. Adapt it to frontend, backend, mobile, data, infrastructure, microservices, or monorepos.

## Five principles

1. **Minimize Permanent Context** — keep global instructions small.
2. **Progressive Context** — load project → domain/service → task → example → source.
3. **Reduce Exploration** — provide maps, entry points, and golden examples.
4. **Reuse Knowledge** — turn expensive discovery into reusable knowledge.
5. **Keep Context Clean** — remove obsolete, duplicated, and misleading context.

## Quick start

Copy into your repository:

```text
AGENTS.md
docs/
skills/                  # optional
AI_CONTEXT_CHECKLIST.md
```

Then:

1. Replace `[placeholders]`.
2. Delete sections that do not apply.
3. Keep `AGENTS.md` short.
4. Fill `docs/project-map.md`.
5. Add 2–5 real golden examples.
6. Add local `AGENTS.md` files only where additional rules are useful.
7. Create skills only for recurring workflows.
8. Review `AI_CONTEXT_CHECKLIST.md`.

## Suggested structure

```text
your-project/
├── AGENTS.md
├── AI_CONTEXT_CHECKLIST.md
├── docs/
│   ├── architecture.md
│   ├── project-map.md
│   └── workflows.md
├── skills/
│   ├── README.md
│   └── example-task/
│       └── SKILL.md
└── ...
```

## Context loading model

```text
Task
  ↓
Minimal global context
  ↓
Relevant domain / service context
  ↓
Task-specific instructions
  ↓
Golden example
  ↓
Targeted search
  ↓
Minimum relevant source
  ↓
Change + targeted validation
```

Do not automatically load every file in `docs/` or `skills/`. These files exist to make relevant context easier to find, not to create a larger permanent prompt.

## Golden examples

A golden example is an existing implementation that represents the preferred project pattern.

| Task | Possible reference |
|---|---|
| API operation | `services/users/handlers/create-user/` |
| Database migration | `database/migrations/...` |
| Background job | `workers/example-job/` |
| Message consumer | `services/orders/consumers/example/` |
| UI feature | `apps/web/features/example/` |
| Infrastructure module | `infrastructure/services/example/` |

Prefer a real, maintained implementation over a long prose description when it communicates the pattern better.

## Knowledge capture

If an agent has to inspect many files to discover a stable architectural fact, consider documenting the result.

Good candidates include cross-service flows, non-obvious boundaries, recurring workflows, important entry points, and project-specific constraints.

Do not capture temporary debugging findings, obvious implementation details, duplicated canonical information, or speculation.

## Context hygiene checklist

Periodically check:

- Is AGENTS.md still small?
- Are all documented paths valid?
- Are golden examples still canonical?
- Are there obsolete instructions?
- Are rules duplicated?
- Is service-specific knowledge leaking into global context?

## Tool compatibility

`AGENTS.md` is the canonical template file here. If a tool expects another filename or format, adapt or generate that tool-specific entry point from the same source instead of maintaining conflicting copies.

## License

MIT. See `LICENSE`.

## Optional Self-Improvement Layer

The original context templates remain usable without npm. The optional Node.js toolkit adds
local Task Report v2, telemetry, feedback, evidence-linked learning proposals, independent
review, paired evaluation, human approval, activation and monitoring.

```sh
# After the v0.4.9 tag has been created; otherwise pin a reviewed commit SHA.
npm install -D github:usach87/ai-context#v0.4.9
npx --no-install ai-context init
```

Requires Node.js 22+. No backend, registry publication or postinstall. Optional Git-native [Project Storage](self-improvement/storage/README.md) shares sanitized experience through ordinary project PRs. The storage layer has no network transport, remote writer or credential requirements.
Init preserves existing instructions and skills and installs lightweight, on-demand skill loaders
in `.agents/skills/`. Full local evidence stays outside source control. With explicit opt-in, init installs a task-reporting skill and appends a marked per-PR rule; selected sanitized records live in .ai-context/ and are committed by the project's normal PR process. Agents propose changes;
review, controlled experiments and explicit human approval are mandatory before activation.
Merge and rollback remain manual.

See [Self-Improvement guide](self-improvement/README.md) ([RU](self-improvement/README.ru.md)) for configuration, commands,
architecture, storage, safety gates, upgrade and limits.

## Task Lifecycle Manager

Version 0.3.0 adds a deterministic local task orchestrator. The existing per-PR `task-reporting` skill invokes it through AGENTS.md: `task start`, `task context`, `task finish`, `task preview`, `task export`, `task validate`, `task status`, `task resume`, `task abandon`. No additional model calls, daemon, hooks, remote storage writes, automatic instruction changes or merges. See [Lifecycle Manager](self-improvement/lifecycle/README.md).

## Trigger Engine (v0.4.0)

Optional deterministic recommendations based on committed Project Storage: new distinct tasks, failed test/CI criteria and human interventions. The task-reporting skill checks once at task start; no automatic learning or network. A completed, explicitly recorded retrospective consumes only its selected evidence after merge. [Guide](self-improvement/triggers/README.md).

## Quality-first Self-Improvement (v0.4.1)

The primary objective is discovering and validating improvements for future tasks: correctness,
reliability, better verification, less rework and fewer unnecessary interventions. Token accounting
is optional best-effort diagnostics, not a prerequisite or success target. Increased or unavailable
usage alone does not invalidate a verified improvement. See [the Self-Improvement guide](self-improvement/README.md) ([RU](self-improvement/README.ru.md)).

## Feedback Lifecycle (v0.4.2)

Bind reports to committed code trees, collect exact-head PR/CI/review observations with read-only gh, and explicitly export sanitized batches without the original local archive. Optional task-start sync. [Guide](self-improvement/feedback/README.md).

## Activation / Rollback compatibility (v0.4.3)

Shared learning candidates use exactly two linear commits: one reviewed target change, one bound task report with optional prior-task feedback. Evaluate and approve the exact final SHA. Rollback requires separate human approval and successful pre-merge CI verification. [Guide](self-improvement/activation/README.md).

## Evaluation Hardening (v0.4.4)

Frozen content trees and runtime fingerprint, explicit trial context, start/end integrity, output hashes, independent QA binding and preselected quality/process metrics. No token savings requirement. [Guide](self-improvement/evaluation/README.md).

## Portable Learning State (v0.4.5)

Publish a small snapshot recipe plus a proposal in Project Storage. Restore the exact bounded snapshot and proposal in another clone using committed Git history, then independently review the current baseline. No synchronization of local stores or approval receipts. [Guide](self-improvement/learning/README.md).

## Monitoring Integration (v0.4.6)

Measure comparable quality outcomes and feedback from the committed project base after locally verified activation. Publish sanitized summaries; read history from any clone without importing approval gates. [Guide](self-improvement/monitoring/README.md).

## Full E2E (v0.4.7)

Run `npm run test:e2e` in the source repository. The disposable Git scenario lowers the test trigger to two managed tasks, retains five synthetic monitoring observations per cohort, restores learning in a new clone and exercises review, reporting trials, approval, mocked GitHub CI, activation, monitoring and rollback. No live model calls. Included in `npm test`.

## Remote Agent reporting (v0.4.8)

Optional read-only Draft PR comment workflow creates a canonical manual report bound to exact code without executing PR code, calling LLMs or pushing. [Guide](self-improvement/remote/README.md) · [RU](self-improvement/remote/README.ru.md).

## Agent-independent operation

Choose the reporting route by capabilities, never the agent's brand. A trusted Git/Node.js
checkout uses the local CLI; a GitHub-API-only agent can use the optional Remote Agent
workflow after it has been installed on the consumer's default branch. The ordinary task
lifecycle, reports, storage, feedback and learning do not require a particular LLM vendor.
Both `task start` and low-level `report start/finish` default to auto: use a recognized
supported trace adapter, otherwise manual. Manual means unknown session/model/token usage,
not a human-only task. Use explicit `--mode=manual` at both low-level boundaries if needed.
Codex and Claude Code are the current optional interactive trace adapters, not runtime dependencies.
Controlled evaluation still requires genuine independent comparable interactive trials and
observed model evidence; agents without a compatible adapter cannot execute these trials.
See [Telemetry adapters](self-improvement/telemetry/README.md) for the current boundary and limitations.
