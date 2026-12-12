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

The only implemented interactive adapter is Codex. Its optional configuration:
`telemetry.codex.sessionsPath` (defaults to `~/.codex/sessions`), CODEX_SESSION_ID or
CODEX_THREAD_ID (UUID). New default config is vendor-neutral: `"telemetry": {"enabled": true}`.
Existing configuration and explicit mode remain valid. Disable token capture with telemetry.enabled=false.
The supported session identity is still required for interactive mode; never reconstruct a failed
start boundary or substitute another session. Complete active runs before upgrading package versions.

Local task reporting and low-level report commands work without any adapter. If explicitly selecting
manual, pass the same mode to low-level report start and finish. The managed task command freezes
the mode in its run. Missing/invalid traces leave token usage unknown, not zero. Manual/remote reports
can contribute real quality evidence to learning and task-volume triggers. Controlled Evaluation and
interactive-session Monitoring cohorts require genuine matching model/session evidence; they do not
accept manual reports as a substitute.

## Adapter boundary

`provider/index.mjs` owns the built-in registry and selection. `codex.mjs` owns Codex-specific
session discovery, UUID validation, configuration and trace reading. Other agents may
require their own adapter for automatic telemetry; ordinary reporting needs none.

To add a built-in adapter, implement `sessionId(env)` (identity or null),
`validSessionId(id)` (boolean), and `open(root, config, sessionId)` (reader exposing
`readRoot`, `collect`, `prefix`, `actions`, `model` with the existing normalized shapes).
Register it under a stable mode name in `provider/index.mjs`, include it in the package,
and test identity, missing traces, integrity and compatibility before enabling it.
The existing Codex adapter supplies bounded root/child collection, trace prefix integrity,
model extraction and tool action metadata. Normalized token event helpers and the legacy public
telemetry exports remain compatible. The core lifecycle uses the selected mode and session,
not vendor environment variables. There is no arbitrary external adapter loader, provider API
call, automatic installation or support for other trace formats yet. Adding another adapter
requires an independently tested mapping into the existing normalized event contract,
reliable session/model identity, start/end integrity, comparable evaluation and monitoring;
unknown data must remain unknown. Do not weaken evaluation or quality gates.

AGENTS.md and .agents/skills/ are the canonical portable entry points; adapt tool-specific
loaders from the same source. Legacy .codex skill hashing/protected paths are retained for
compatibility. Additional tool-specific instruction files used in trials must be included in
the frozen evaluation context; the legacy instruction fingerprint is not an exhaustive
inventory of every tool's configuration.
