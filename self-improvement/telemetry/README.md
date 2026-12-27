# Optional telemetry adapters

[Русский](README.ru.md)

The core reports task/outcome/checks and does not depend on an LLM vendor. Use the local CLI from
any agent with a trusted Git/Node.js checkout. GitHub-API-only agents may use the reviewed
[Remote Agent workflow](../remote/README.md). No external LLM calls.

| Mode | Selection | Evidence |
| --- | --- | --- |
| auto (default) | One recognized supported trace session; otherwise manual | Observed adapter evidence or unknown usage |
| manual | Explicit or automatic fallback | Real task outcomes; session/model/usage null |
| codex | Existing explicit adapter mode | Codex JSONL when available |
| claude | Explicit adapter mode or auto with CLAUDE_CODE_SESSION_ID | Claude Code session JSONL when available |

Default config is vendor-neutral: `"telemetry": {"enabled": true}`. Existing configuration and
explicit modes remain valid. Disable token capture with telemetry.enabled=false.
Tool actions keep only tool name and call id, never inputs or results. When identities of several
adapters are present, auto mode is ambiguous and falls back to manual.
The supported session identity is still required for interactive mode; never reconstruct a failed
start boundary or substitute another session. Complete active runs before upgrading package versions.

Local task reporting and low-level report commands work without any adapter. If explicitly selecting
manual, pass the same mode to low-level report start and finish. The managed task command freezes
the mode in its run. Missing/invalid traces leave token usage unknown, not zero. Manual/remote reports
can contribute real quality evidence to learning and task-volume triggers. Controlled Evaluation and
interactive-session Monitoring cohorts require genuine matching model/session evidence; they do not
accept manual reports as a substitute.

## Codex adapter

Identity: CODEX_SESSION_ID or CODEX_THREAD_ID (UUID). Optional `telemetry.codex.sessionsPath`
defaults to `~/.codex/sessions`. Relevant lines: token_usage_record, turn_context and tool calls.
Responses are linked by root turn and deduplicated by thread/response ID. Child traces are selected by
`session_meta.session_id` on line 1; traces of other sessions are skipped without reading. Forked
subagents copy the parent history without token records, so they are not double counted. Legacy child
traces without session_meta are still read with the root-turn rule. Legacy array-based exports in
`codex.mjs` remain for API users.

## Claude Code adapter

Identity: CLAUDE_CODE_SESSION_ID (UUID, set by Claude Code for its Bash tool). Optional
`telemetry.claude.projectsPath` defaults to `~/.claude/projects`; set it when CLAUDE_CONFIG_DIR is
changed. The root trace is `<projectsPath>/<project>/<sessionId>.jsonl` and must be unique.
Relevant lines: assistant records and subagent launches.
Each API message is counted once (one record is written per content block with the same
message id); `<synthetic>` messages are ignored. Usage maps to the normalized fields as
input_tokens = input + cache_creation_input + cache_read_input, cached_input_tokens = cache_read_input,
reasoning_output_tokens = thinking tokens (subset of output), total = input + output.
Subagents are read from `<project>/<sessionId>/subagents/agent-<agentId>.jsonl` only for agents whose
launch result appears in the root trace after the start boundary; legacy in-file sidechain records after
the boundary are also counted. A subagent launched before start is not attributed to the task.

## Streaming trace reading

Adapters stream traces line by line and parse only relevant lines, so memory
depends on selected events, not on trace size. Current guards: 64 MB per line, 2 GB read per task and 512 child traces; exceeding a guard
still yields `scan-limit` (unknown usage), never a crash or a guess.

The start boundary is the byte offset after the last complete line plus the SHA-256 of the bytes
before it (`traceBytes`, `tracePrefix` in the active marker). At finish the adapter re-hashes the
same bytes; a rewritten or truncated history is `trace-changed`. A trailing partial line is
outside the boundary. Reader contract for built-in adapters:
`readRoot(marker | null, { probe?: boolean })`, `collect(marker, trace)`, `verified(marker, trace)`,
`actions(marker, trace)`, `model(marker, trace)`. Finish active runs before upgrading.

## Telemetry health and evaluation preflight

```sh
npx --no-install ai-context telemetry health
npx --no-install ai-context telemetry health --mode=codex --model=MODEL --require-ready
```

This read-only diagnostic uses the same adapter selection and bounded streaming reader as reporting.
It does not start a task, write archives, fetch Git history or call a model. Output is a JSON summary
without session IDs, trace paths, raw trace content or tool arguments. The probe checks the current
root trace, existence of a usable complete-line boundary, a single observed historical model and
the availability of valid root token events. A fresh/idle trace may not yet contain a model;
wait for a real response to be recorded or use a different verified interactive session.
An explicit --model compares the observed identity with the planned model.

Session readiness is READY only when the root can be read, a nonempty complete-line boundary is
available and a single valid model is observed (matching --model when supplied), without invalid
token records. NOT_READY identifies disabled/manual/missing/ambiguous sessions or a model mismatch;
INCONCLUSIVE indicates incomplete, mixed, unreadable or otherwise unverified trace evidence.
Missing token events alone are diagnostic, not a quality gate. Default health exits successfully
with the JSON even when not ready; --require-ready exits nonzero for other session statuses.
It never certifies a future task boundary, child attribution, independence, evaluation or activation.
Use it before evaluation preparation and in each real trial session; all existing trial checks remain.

Historical coverage is read separately from the configured committed trigger base (or an explicit
--base=FULL_COMMIT_SHA with shared storage enabled). If unavailable, it is reported as unavailable,
not zero. The summary counts report source, reasons, observed usage/model and potential same-version
model/category/complexity cohorts (distinct tasks). Historical shared reports are agent-reported;
they do not reliably encode adapter identity, so do not infer per-provider success rates from them.
Monitoring readiness is not established by counts: activation, exposure, timing, independent
receipts and all existing cohort/quality guards remain required. No historical sample is required
for the current-session preflight. Existing ordinary tasks can continue in manual mode.

## Adapter boundary

`provider/index.mjs` owns the built-in registry and selection. `codex.mjs` and `claude.mjs` own
vendor-specific session discovery, UUID validation, configuration and trace reading. Other agents may
require their own adapter for automatic telemetry; ordinary reporting needs none.

To add a built-in adapter, implement `sessionId(env)` (identity or null),
`validSessionId(id)` (boolean), and `open(root, config, sessionId)` (reader exposing
`readRoot`, `collect`, `verified`, `actions`, `model` with the existing normalized shapes).
Register it under a stable mode name in `provider/index.mjs`, include it in the package,
and test identity, missing traces, integrity and compatibility before enabling it.
The existing Codex adapter supplies bounded root/child collection, trace prefix integrity,
model extraction and tool action metadata. Normalized token event helpers and the legacy public
telemetry exports remain compatible. The core lifecycle uses the selected mode and session,
not vendor environment variables. There is no arbitrary external adapter loader, provider API
call, automatic installation or support for trace formats other than Codex and Claude Code yet. Adding another adapter
requires an independently tested mapping into the existing normalized event contract,
reliable session/model identity, start/end integrity, comparable evaluation and monitoring;
unknown data must remain unknown. Do not weaken evaluation or quality gates.

AGENTS.md and .agents/skills/ are the canonical portable entry points; adapt tool-specific
loaders from the same source.

### Agent files

`agents/index.mjs` is the only built-in registry of agent-specific repository paths, at every directory level:

| Agent | Instructions | Roles | Skills | Protected settings |
|---|---|---|---|---|
| Shared | AGENTS.md | — | .agents/skills/ | — |
| Codex | AGENTS.override.md | .codex/agents/ | .codex/skills/ | everything in .codex/ |
| Claude Code | CLAUDE.md, CLAUDE.local.md, .claude/rules/ | .claude/agents/ | .claude/skills/, .claude/commands/ | the rest of .claude/, .mcp.json |

- Instructions and ordinary skills may be proposal targets (kinds instruction and skill). Roles, settings,
  service skills of this package and everything in .codex/ require separate manual review.
- A trial cannot change any file listed here.
- configuration.instructionsHash covers instructions, roles and all skill files, not settings.
  instructionsHashVersion is 2; records without it use version 1 (AGENTS.md and SKILL.md in .agents
  and .codex). Different versions are never compared as the same instructions.
- Names are compared case-insensitively, so docs/agents.md also counts as an instruction file.
- A symbolic link is hashed by its target path and a submodule by its commit; content behind a link is covered
  only if it is an agent file itself.
- Ignored files, home-directory configuration and documents referenced by instructions are not covered;
  declare tracked ones with --context-files.

A project that uses another agent declares its files in ai-context.config.json. Trailing slashes are optional;
paths match at every directory level:

```json
{
  "agents": [
    { "name": "example", "instructions": ["EXAMPLE.md", ".example/rules/"], "settings": [".example/"] }
  ]
}
```

Lists: instructions, roles, skills, settings. The path with the most segments decides; for an equal number protection wins. Declared entries only add
protection and never relax the built-in table. Evaluation and Activation read the list from the baseline commit.
The list is part of the fingerprint, so changing it separates earlier and later reports.
