---
name: learning-monitor
description: Monitor observed project task outcomes after verified learning activation using committed shared or local immutable reports and feedback. Never activate or roll back instructions automatically.
---

# Post-Activation Monitoring

Use when explicitly asked to monitor an activated proposal. Read the package Self-Improvement README and
activation history. The implementation is an observational comparison, not a causal experiment. Read monitoring/README.md.

1. From the retained clean evaluation baseline, verify that a real candidate has been activated.
   Use the trusted monitor from a checkout containing it; never run candidate-controlled scripts.
   Before observing post-activation outcomes, select one exact task category, complexity, model
   and primary metric based on the approved proposal's expected effect. Freeze the plan with
   `npx --no-install ai-context monitoring prepare --proposal=ID --category=... --complexity=...
   --model=... --metric=...`. Do not change the plan after seeing results.
2. Continue normal development and Task Report v2/Feedback Collector capture. Do not start
   new paid runs solely to populate the monitor, mix evaluation reports into the ordinary archive,
   manipulate criteria, or fabricate reports or feedback. Retain the Git objects and local receipts.
   With Project Storage, fetch the configured base ref via the normal Git workflow; only its committed
   reports and bound GitHub feedback are used. Do not mix unmerged/local reports into shared evidence.
3. Run `npx --no-install ai-context monitoring measure --proposal=ID` from the retained baseline.
   Explain the fixed windows, known/unknown coverage, exclusions, comparable task count,
   primary metric and known guardrails. Report early results as provisional. A missing CI or
   regression observation is not proof of success.
4. If degradation or confirmed regressions are observed, independently inspect actual evidence
   before recommending manual rollback through the existing Approval & Activation process.
   Insufficient data is not a pass. Never edit instructions, create or merge a revert PR,
   change judgments or schedule model calls on the monitor's authority.

Persist immutable local plans/results. With Project Storage, preview/export the activation observation,
then monitoring plan, then result through ordinary reviewed PRs. Never commit private archives or
approval receipts. `monitoring history` is available from any clone; it does not import authorization.
Observational changes can reflect task mix, execution environment, model settings and other
code changes, not necessarily the activated proposal.

Choose the primary metric from success, revisions, interventions or unresolved (default: success).
Tokens are secondary diagnostics only: savings alone are not improvement and increased or missing
usage alone is not degradation. Confirmed regressions and quality guardrails take precedence.
