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

Two interactive adapters are implemented: Codex and Claude Code. Codex optional configuration:
`telemetry.codex.sessionsPath` (defaults to `~/.codex/sessions`), CODEX_SESSION_ID or
CODEX_THREAD_ID (UUID). New default config is vendor-neutral: `"telemetry": {"enabled": true}`.
Existing configuration and explicit mode remain valid. Disable token capture with telemetry.enabled=false.

Claude Code: CLAUDE_CODE_SESSION_ID (UUID, set by Claude Code for its Bash tool) and optional
`telemetry.claude.projectsPath` (defaults to `~/.claude/projects`; set it when CLAUDE_CONFIG_DIR is
changed). The root trace is `<projectsPath>/<project>/<sessionId>.jsonl` and must be unique.
Each API message is counted once (Claude Code writes one record per content block with the same
message id); `<synthetic>` messages are ignored. Usage maps to the normalized fields as
input_tokens = input + cache_creation_input + cache_read_input, cached_input_tokens = cache_read_input,
reasoning_output_tokens = thinking tokens (subset of output), total = input + output.
Subagents are read from `<project>/<sessionId>/subagents/agent-<agentId>.jsonl` only for agents whose
launch result appears in the root trace after the start boundary; legacy in-file sidechain records after
the boundary are also counted. A subagent launched before start is not attributed to the task. Tool
actions keep only tool name and call id, never inputs or results. When both Codex and Claude Code
identities are present, auto mode is ambiguous and falls back to manual.
The supported session identity is still required for interactive mode; never reconstruct a failed
start boundary or substitute another session. Complete active runs before upgrading package versions.

Local task reporting and low-level report commands work without any adapter. If explicitly selecting
manual, pass the same mode to low-level report start and finish. The managed task command freezes
the mode in its run. Missing/invalid traces leave token usage unknown, not zero. Manual/remote reports
can contribute real quality evidence to learning and task-volume triggers. Controlled Evaluation and
interactive-session Monitoring cohorts require genuine matching model/session evidence; they do not
accept manual reports as a substitute.

## Streaming trace reading (v0.5.0)

Adapters stream traces line by line and parse only relevant lines (Codex: token_usage_record,
turn_context and tool calls; Claude Code: assistant records and subagent launches), so memory
depends on selected events, not on trace size. The former 32 MB root / 64 MB total limits are
replaced by guards: 64 MB per line, 2 GB read per task and 512 child traces; exceeding a guard
still yields `scan-limit` (unknown usage), never a crash or a guess.

The start boundary is the byte offset after the last complete line plus the SHA-256 of the bytes
before it (`traceBytes`, `tracePrefix` in the active marker). At finish the adapter re-hashes the
same bytes; a rewritten or truncated history is `trace-changed`. A trailing partial line is
outside the boundary. Codex child traces are selected by `session_meta.session_id` on line 1;
traces of other sessions are skipped without reading. Forked Codex subagents copy the parent
history without token records, so they are not double counted. Legacy child traces without
session_meta are still read with the root-turn rule. Reader contract for built-in adapters:
`readRoot(marker | null)`, `collect(marker, trace)`, `verified(marker, trace)`,
`actions(marker, trace)`, `model(marker, trace)`. Legacy array-based exports in `codex.mjs`
remain for API users. Finish active runs before upgrading.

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
loaders from the same source. Legacy .codex skill hashing/protected paths are retained for
compatibility. Additional tool-specific instruction files used in trials must be included in
the frozen evaluation context; the legacy instruction fingerprint is not an exhaustive
inventory of every tool's configuration.
