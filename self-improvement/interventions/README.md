# Human Intervention Tracking (v0.4.12)

Record corrective user interventions, not every user message. A user reporting an agent defect,
failed CI that the agent missed, violated requirements or incorrect output is an intervention.
Initial instructions, new scope, plan approval, merge, routine status questions and autonomous
agent fixes are not. Classification is agent-reported, not independently verified. Do not infer
interventions from CI failures, PR comments, review requests or revision count alone.

## Local and remote

During a managed task, save a sanitized JSON file outside Git with eventId (64 lowercase hex
characters, a stable opaque ID derived from an actual event reference) and category: defect,
ci-failure, requirement-violation, incorrect-result or other-correction. Then run:

```sh
npx --no-install ai-context task intervention --run-id=RUN_ID --event=/tmp/intervention.json
```

Retry with the same ID and category, including across revisions of the same task. Never hash
raw message contents, names or secrets; retain the event-to-ID mapping only in the agent context
or private local state. No transcript or identity is exported. Up to 50 distinct events per run.
At finish, explicitly supply outcome.interventionTracking: {"coverage":"complete","events":[]}
only when the entire run was observed. The journal is merged into this list. Omit the tracking
field if the journal is partial; recorded events remain partial. Use "partial" if coverage is
incomplete. Complete derives humanInterventions from distinct events (including zero); partial
keeps it null. If no structured observation exists, legacy scalar reporting remains compatible.

Since v0.5.1 `task finish` returns advisory `warnings` (never stored in the report and never blocking):
`intervention-tracking-missing` when neither the journal, outcome.interventionTracking nor the legacy
humanInterventions scalar is supplied, and `owner-finding-without-intervention` when a finding with
role owner or user has no event. Review them before preview; approvals, option choices, new scope and
a change of the owner's own earlier preference without an agent error remain non-interventions.

Remote agents keep the same event list in their task context and send interventionTracking in
details.outcome of the existing /ai-context report request. No new workflow or LLM call. This
requires the installed trusted default-branch version to support the field. The runner validates
structure, not whether an event actually occurred.

## Historical reconciliation

For an immutable report, use the existing feedback record-shared (or record for a local archive)
command with an event JSON:
```json
{"type":"intervention","source":"agent","status":"partial","data":{"coverage":"partial","events":[{"eventId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","category":"ci-failure"}]}}
```
The ID above is a fixture, not evidence. Use actual known events and their exact parent run.
Preview/export the batch in an ordinary PR. For complete coverage supply the full set and
status complete. Duplicate IDs in a run collapse; a conflicting category or incompatible complete
claim is rejected. A known legacy count cannot be contradicted or erased by partial historical observations. No report is overwritten; unknown
history remains unknown. Remote historical import uses this local CLI path, not a new remote
workflow. Only publish sanitized observations for which the agent has actual evidence.

## Consumers

HUMAN_INTERVENTIONS remains a distinct-task trigger. Partial positive observations count as
evidence; they do not prove a total. A previously reviewed structured event does not trigger again
when the same task is revised. UNKNOWN_INTERVENTIONS counts fresh runs lacking a complete known
count; knownInterventions, partialInterventionRuns and distinctUnreviewedInterventionEvents expose
coverage. Learning snapshots include categories, coverage and distinct observed event count only for included evidence. Late feedback omitted by the snapshot budget does not establish completeness. An event after a run ended belongs to the subsequent corrective run, not the earlier complete observation.
Legacy sums are per-run, not a count of unique human actions; do not combine them with event counts.
No telemetry adapter, automatic LLM calls, background service or change to approval/evaluation gates.
