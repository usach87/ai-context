# Monitoring Integration v0.4.6

Goal: observe whether an activated change improves future task quality. No automatic rollback, new
LLM calls, scheduled runs, external database or local-store sync. Observational comparison is not
proof of causality. Quality and rework take precedence over tokens.

## Prepare and measure

From the retained clean evaluation baseline, with the trusted local activation/CI/approval receipts:

```sh
npx --no-install ai-context monitoring prepare --proposal=ID --category=backend --complexity=medium --model=NAME --metric=success
npx --no-install ai-context monitoring measure --proposal=ID
```

Freeze the cohort and primary metric before observing post-activation results. Primary metric:
success (default), revisions, interventions or unresolved. The plan also freezes activation
merge, instruction fingerprints, package version, windows and thresholds.

With Project Storage enabled, read only committed records from the configured trigger baseRef;
if triggers are disabled, use refs/remotes/origin/<github.baseBranch>. The ref is local and must
be refreshed through the normal Git workflow; CLI does not fetch. It must contain the verified
activation, any locally verified rollback and the source commit pinned at preparation. Changed
project/GitHub policy or unavailable ref fails closed. Do not mix uncommitted/unmerged/local data.
Each report's base commit must belong to the selected Git history. Shared GitHub feedback requires
the existing exact report/code binding and repository identity; legacy unbound observations are
excluded. Manual/local-only projects retain the original local archive workflow.

The existing 30-day baseline and post windows, 7-day feedback horizon, first run per distinct task,
non-overlapping cohorts, exact model/category/complexity/package version and target/instruction
exposure checks remain. A later changed/restored target is not continuous post exposure.
Require at least five known comparable distinct tasks per arm and 80% metric coverage. Compare
rates by 10 percentage points, other metrics by 10% relative change (nonzero change from zero).
A different package version or missing model identity is not comparable; do not invent values
to make counts sufficient. The post window starts at plan creation; prepare promptly after merge.
If a rollback is verified, close the post window at rollback time.

Shared success: completed and all criteria passed with reported test/CI/user evidence; agent-only
claims are unknown. A failed objective criterion or explicit user rejection/needs-changes is a
negative quality observation. CI failure and review/user feedback remain observations, not proof
all required jobs passed. Any observed CI failure within the horizon is retained even if later
passed. Revisions/interventions/unresolved are report counters, not inferred from event counts.
A late-recorded observation with an actual observedAt inside the horizon and recordedAt <= asOf
is eligible. Without observedAt, use recordedAt; do not reconstruct missing past CI attempts.
Observed times must not be after collection. A confirmed regression prevents a positive verdict.
Known deterioration of success, CI failure, unresolved findings, revisions or interventions
guards the shared verdict. Missing secondary data is not evidence of absence of regression.

Tokens in shared mode use only explicit observed telemetry, marked project-reported; no raw
session archives are imported or claimed verified. Missing tokens do not block quality. Local
mode still verifies raw archived token evidence where available. A merge does not imply acceptance.

## Publish and learn from results

Review sanitized artifacts with storage preview, then storage export, using the exact local keys
in this order:
- learning/activation/PROPOSAL_ID-BASELINE_SHA-activated.json
- learning/monitoring/plans/ACTIVATION_ID.json
- learning/monitoring/results/RESULT_ID.json

Use ordinary reviewed PRs; genuine task reports are still required by project CI. Shared plan links
to the activation observation; shared result links to the plan. Result includes exact source commit,
digest of full selected local rows and at most 20 run refs per arm as an evidence sample; no raw
session paths, approval chain, or full copied report corpus. Local detailed result remains immutable.
The sample is not the full cohort. These records are audit observations, not trusted receipts.

```sh
npx --no-install ai-context monitoring history --limit=20
npx --no-install ai-context monitoring history --proposal=ID
```

History is read-only on committed base; no local store required. Any clone can inspect summaries.
Learning Agent may use them as context about past improvements and cite underlying report/feedback
refs present in its selected snapshot. No new snapshot format or automatic trigger. Recalculation
still requires original verified activation receipts and frozen local plan; shared summaries never
grant approval or permission to roll back. Legacy summaries remain readable.

## Interpretation

IMPROVED/STABLE/DEGRADED/INSUFFICIENT_DATA are provisional observational outcomes, not statistical
proof. Explain exclusions, sample sizes and unknowns. Guardrail deterioration recommends review
and possible manual rollback; confirmed regressions require inspection. Never auto-rollback.
Missing data or changed task mix/settings may prevent a useful conclusion. Installed dependency
versions, actual reasoning/tool permissions and external effects are not independently verified by
ordinary task reports. Use independent engineering review for any decision. Tests are synthetic
reports with real Git fixtures, not proof of actual benefit in a consumer project.
