# Architecture

> Read only when the task requires cross-module, cross-service, data-flow, or system-level understanding.

Keep this focused on stable architecture, boundaries, and non-obvious flows.

## System Overview

[Brief description.]

## Main Components

| Component | Responsibility | Path |
|---|---|---|
| [component] | [responsibility] | `[path]` |
| [component] | [responsibility] | `[path]` |

## Important Flows

### [Flow name]

```text
[entry point]
    ↓
[component/service]
    ↓
[queue/storage/external API]
    ↓
[result/consumer]
```

**Relevant code**
- `[path]`
- `[path]`

**Important constraints**
- [constraint]

## Boundaries

- [Which component owns what?]
- [What must not be coupled directly?]
- [Where are contracts defined?]

## External Systems

| System | Purpose | Integration location |
|---|---|---|
| [system] | [purpose] | `[path]` |

## Architecture Decisions That Affect Current Work

Include only decisions that still constrain implementation today.

- [decision] — [current consequence]

Historical decisions belong in separate historical/ADR documentation, not active agent context.

## Self-Improvement objective

Optimize future task quality and engineering workflow through evidence, controlled evaluation and human approval. Token use is secondary diagnostic information, not a prerequisite for learning or activation.

## Agent independence

Choose Local Agent or Remote Agent by actual capabilities. Use the canonical AGENTS.md and portable skill loaders. Telemetry is optional; the core must not read vendor session environment variables directly. See [optional adapters](../self-improvement/telemetry/README.md). Do not require a specific LLM for an ordinary task or claim support for an unimplemented trace format.
