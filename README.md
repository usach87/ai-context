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
```

Then:

1. Replace `[placeholders]`.
2. Delete sections that do not apply.
3. Keep `AGENTS.md` short.
4. Fill `docs/project-map.md`.
5. Add 2–5 real golden examples.
6. Add local `AGENTS.md` files only where additional rules are useful.
7. Create skills only for recurring workflows.
8. Review the context hygiene checklist below.

## Suggested structure

```text
your-project/
├── AGENTS.md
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

The context templates work without npm. The optional Node.js 22+ toolkit captures Task Reports,
telemetry, feedback and task evidence. On explicit request, Learning Agent proposes improvements;
independent review, controlled evaluation and human approval precede activation. Better future
task outcomes are the objective; token savings are secondary.

```sh
# Example: pin a reviewed published tag or full commit SHA.
npm install -D github:usach87/ai-context#v0.7.0
npx --no-install ai-context init
```

Choose a version from [GitHub Releases](https://github.com/usach87/ai-context/releases).
The package is installed from Git, not the npm Registry. Init preserves existing instructions,
configuration and skills; Project Storage opt-in adds managed task reporting and a PR rule.
Local evidence stays outside the repository; sanitized shared records travel in ordinary PRs.
No storage network transport, extra LLM calls, postinstall, automatic learning, push, merge or rollback.

| Capability | Guide |
|---|---|
| Managed tasks and Task Reports | [Lifecycle](self-improvement/lifecycle/README.md) |
| Local and Git-native storage | [Project Storage](self-improvement/storage/README.md) |
| CI, PR-level feedback and deduplication | [Feedback](self-improvement/feedback/README.md) |
| Corrective user events | [Human Intervention Tracking](self-improvement/interventions/README.md) |
| Telemetry and health checks | [Telemetry](self-improvement/telemetry/README.md) |
| Remote reporting and CI reconciliation | [Remote Agent](self-improvement/remote/README.md) |
| Triggers and portable learning | [Trigger](self-improvement/triggers/README.md), [Learning](self-improvement/learning/README.md) |
| Evaluation, activation and monitoring | [Evaluation](self-improvement/evaluation/README.md), [Activation](self-improvement/activation/README.md), [Monitoring](self-improvement/monitoring/README.md) |

Select a route by capability: trusted Git/Node.js checkout uses the CLI; GitHub-API-only agents
can use the optional trusted Remote workflow. [Telemetry adapters](self-improvement/telemetry/README.md) are optional.
Manual reports retain quality evidence with unknown telemetry. Controlled evaluation still requires
genuine independent comparable sessions with observed model evidence.

[Technical guide](self-improvement/README.md) · [Русский](self-improvement/README.ru.md)

## Release history

[CHANGELOG](CHANGELOG.md) · [GitHub Releases](https://github.com/usach87/ai-context/releases).
Active documentation describes current behavior; use the README at a pinned tag for historical contracts.
