import { createHash } from 'node:crypto';
import { taskKey } from '../identity.mjs';
import { feedbackId, feedbackLinks, observationKey } from '../feedback/normalize/index.mjs';
import { normalizeOutcome, normalizeTask } from '../reporting/report-v2/index.mjs';
import { instructionsHashVersions } from '../agents/index.mjs';
import { protectTarget } from '../activation/protect.mjs';
import { normalizeTracking, trackingFor, eventKey } from '../interventions/index.mjs';

export const maxArtifactBytes = 64 * 1024;
export const maxRecords = 10000;
export const maxStoreBytes = 64 * 1024 * 1024;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const json = value => JSON.stringify(value, null, 2) + '\n';
const object = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw Error('Invalid artifact object'); }
  return value;
};
const choice = (...values) => value => {
  if (!values.includes(value)) { throw Error('Invalid artifact enum'); }
  return value;
};
const nullable = fn => value => value == null ? null : fn(value);
const count = value => {
  if (!Number.isSafeInteger(value) || value < 0) { throw Error('Invalid artifact count'); }
  return value;
};
const number = value => {
  if (typeof value !== 'number' || !Number.isFinite(value)) { throw Error('Invalid artifact number'); }
  return value;
};
const bool = choice(true, false);
const pattern = regex => value => {
  if (typeof value !== 'string' || !regex.test(value)) { throw Error('Invalid artifact identifier'); }
  return value;
};
const sha = pattern(/^[a-f0-9]{40}$/);
const hex = pattern(/^[a-f0-9]{64}$/);
export const runId = pattern(/^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|[a-f0-9]{64})$/);
const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw Error('Invalid artifact timestamp');
  }
  return new Date(value).toISOString();
};

// Conservative tripwires, not a proof of confidentiality. Export only deliberately sanitized text.
const suspicious = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{15,}|github_pat_[A-Za-z0-9_]{15,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/i,
  /\b(?:bearer|basic)\s+[A-Za-z0-9+/_.=-]{12,}/i,
  /\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|authorization|private[_ -]?key)\b\s*["']?\s*[:=]\s*["']?\S+/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /(?:https?|postgres(?:ql)?|mysql|redis):\/\/[^/\s]+:[^/\s]+@/i,
  /https?:\/\/\S+[?&](?:token|key|secret|signature|sig|password)=/i,
  /(?:^|[\s"'(])(?:\/(?:Users|home|root|tmp|private|var|etc)\/|[A-Za-z]:[\\/]|~\/)/,
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/,
];
export function safeText(max = 1000) {
  return value => {
    if (typeof value !== 'string' || !value.trim() || value.length > max) { throw Error('Invalid or oversized artifact text'); }
    if (suspicious.some(regex => regex.test(value))) { throw Error('Potential secret, personal data or unsafe text; sanitize before export'); }
    return value;
  };
}
const text = safeText();
const short = safeText(200);
const issue = value => {
  taskKey(value);
  return typeof value === 'string' ? short(value) : value;
};
const list = (fn, max = 50) => value => {
  if (!Array.isArray(value) || value.length > max) { throw Error('Invalid or oversized artifact array'); }
  return value.map(fn);
};
const fields = schema => value => {
  object(value);
  return Object.fromEntries(Object.entries(schema).map(([key, fn]) => [key, fn(value[key])]));
};
const tokenUsage = nullable(fields(Object.fromEntries(
  ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']
    .map(key => [key, count]))));
const criterion = fields({ id: short, description: text });
const outcomeCriterion = fields({ id: short, status: choice('passed', 'failed', 'not-run', 'unknown'),
  source: nullable(choice('agent', 'test', 'ci', 'user')), evidence: nullable(text) });
const verification = choice('passed', 'failed', 'unverified');
const execution = choice('completed', 'failed', 'cancelled', 'unknown');
const packageVersion = nullable(pattern(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/));
const evidenceRef = value => {
  if (typeof value !== 'string' || !/^(?:run:(?:[1-9][0-9]*|task-[A-Za-z0-9][A-Za-z0-9_-]{0,79}):(?:[a-f0-9-]{36}|[a-f0-9]{64})|feedback:[a-f0-9]{64})$/.test(value)) {
    throw Error('Invalid learning evidence reference');
  }
  return short(value);
};
const hashVersion = choice(...instructionsHashVersions);
function report(value) {
  const clean = fields({
    schemaVersion: choice(2), issue, runId, summary: text, status: execution,
    recordedAt: timestamp, startedAt: timestamp, source: choice('interactive-session', 'manual'),
    task: fields({ category: nullable(short), complexity: nullable(short), acceptanceCriteria: list(criterion) }),
    configuration: fields({ baseCommit: nullable(sha), instructionsHash: nullable(hex),
      model: nullable(short), aiContextVersion: packageVersion }),
    usage: tokenUsage, usageByRole: fields({ root: tokenUsage, subagents: tokenUsage }),
    outcome: fields({ verificationStatus: verification, criteria: list(outcomeCriterion),
      criteriaMet: nullable(count), criteriaTotal: nullable(count), revisionCount: nullable(count),
      humanInterventions: nullable(count), unresolvedFindings: nullable(count) }),
    delegations: list(fields({ role: short, scope: text, result: text })),
    findings: list(fields({ id: short, role: short, summary: text })),
    checks: list(fields({ name: short, result: text })),
    decisions: list(fields({ findingId: short, status: choice('accepted', 'rejected', 'needs-investigation', 'escalated'), reason: text })),
  })({ ...value, usageByRole: value.usageByRole ?? { root: null, subagents: null } });
  if (value.outcome.interventionTracking !== undefined) {
    clean.outcome.interventionTracking = normalizeTracking(value.outcome.interventionTracking);
  }
  // Absent in records with fingerprint version 1; existing canonical records remain unchanged.
  if (value.configuration.instructionsHashVersion !== undefined) {
    if (!clean.configuration.instructionsHash) { throw Error('Instruction fingerprint version without fingerprint'); }
    clean.configuration.instructionsHashVersion = hashVersion(value.configuration.instructionsHashVersion);
  }
  if (value.codeEvidence !== undefined) { clean.codeEvidence = fields({ commit: sha, treeHash: hex })(value.codeEvidence); }
  if (value.telemetry !== undefined) {
    clean.telemetry = fields({ status: choice('observed', 'unavailable', 'disabled'),
      reason: nullable(choice('configured-off', 'manual-mode', 'trace-missing', 'trace-ambiguous', 'trace-unreadable', 'trace-changed', 'scan-limit', 'no-events')) })(value.telemetry);
    if ((clean.telemetry.status === 'observed') !== Boolean(clean.usage) ||
        (clean.telemetry.status === 'observed') !== (clean.telemetry.reason === null) ||
        (clean.telemetry.status === 'disabled') !== (clean.telemetry.reason === 'configured-off') ||
        (clean.telemetry.status !== 'observed' && (clean.usageByRole.root || clean.usageByRole.subagents))) {
      throw Error('Inconsistent diagnostic telemetry');
    }
  }
  if (value.remote !== undefined) {
    clean.remote = fields({ provider: choice('github-actions'), repository: pattern(/^[\w.-]+\/[\w.-]+$/),
      pr: count, commentId: count, requestHash: hex, timing: choice('agent-reported') })(value.remote);
    if (!clean.remote.pr || !clean.remote.commentId || clean.source !== 'manual' ||
        clean.configuration.model !== null || !clean.codeEvidence || clean.usage ||
        clean.telemetry?.status !== 'unavailable' || clean.telemetry.reason !== 'manual-mode' ||
        clean.outcome.criteria.some(item => item.source !== null && item.source !== 'agent') ||
        clean.runId !== digest(JSON.stringify([clean.remote.repository, clean.remote.pr,
          clean.remote.commentId, clean.codeEvidence.commit]))) {
      throw Error('Invalid remote report provenance');
    }
  }
  if (clean.task.category?.startsWith('evaluation:')) { throw Error('Evaluation trials cannot be exported as ordinary task reports'); }
  if (clean.source === 'manual' && (clean.usage || clean.usageByRole.root || clean.usageByRole.subagents)) {
    throw Error('Manual report cannot claim token usage');
  }
  if (Date.parse(clean.startedAt) > Date.parse(clean.recordedAt) ||
      JSON.stringify(normalizeTask(clean.task)) !== JSON.stringify(clean.task) ||
      JSON.stringify(normalizeOutcome(clean.task, clean.outcome)) !== JSON.stringify(clean.outcome)) {
    throw Error('Inconsistent report outcome or timestamps');
  }
  return clean;
}
const feedbackTypes = {
  'user-feedback': ['accepted', 'rejected', 'needs-changes'], 'review-finding': ['reported', 'resolved', 'rejected'],
  regression: ['reported', 'confirmed', 'resolved'], correction: ['required', 'completed'],
  intervention: ['complete', 'partial'],
  'pr-state': ['open', 'closed', 'merged'], ci: ['passed', 'failed', 'pending', 'unknown', 'not_started', 'cancelled'],
  review: ['approved', 'changes_requested', 'review_required', 'unknown'],
};
function feedbackV2(value) {
  const type = choice('ci', 'pr-state', 'review')(value.type);
  const scope = choice('pr')(value.scope), source = choice('github')(value.source);
  const status = choice(...feedbackTypes[type])(value.status);
  const pr = fields({ number: count, headSha: sha, repository: pattern(/^[\w.-]+\/[\w.-]+$/) })(value.data?.pr);
  if (!pr.number) throw Error('Invalid bound PR number');
  const reports = list(fields({ issue, runId, codeTreeHash: hex, reportChecksum: hex }), 200)(value.data.reports)
    .sort((a,b) => a.runId.localeCompare(b.runId));
  if (!reports.length || new Set(reports.map(item => item.runId)).size !== reports.length ||
      new Set(reports.map(item => item.codeTreeHash)).size !== 1) {
    throw Error('Invalid shared feedback report bindings');
  }
  // Reuse the exact v1 observation validator; keep its canonical field order.
  const first = reports[0];
  const observation = feedback({ ...value, schemaVersion: 1, issue: first.issue, runId: first.runId,
    data: { ...value.data, pr: { ...pr, codeTreeHash: first.codeTreeHash, reportChecksum: first.reportChecksum } } });
  const { pr: unused, ...rest } = observation.data;
  return { schemaVersion: 2, id: hex(value.id), scope, type, source, status,
    observedAt: observation.observedAt, recordedAt: observation.recordedAt,
    data: { pr, reports, ...rest } };
}
function feedback(value) {
  if (value.schemaVersion === 2) return feedbackV2(value);
  const type = choice(...Object.keys(feedbackTypes))(value.type);
  const github = ['pr-state', 'ci', 'review'].includes(type);
  const source = choice(...(github ? ['github'] : type === 'user-feedback' ? ['user'] :
    type === 'intervention' ? ['agent'] : ['user', 'agent']))(value.source);
  const data = github ? fields({
    pr: input => {
      const base = fields({ number: count, headSha: sha })(input);
      if (input.reportChecksum === undefined && input.codeTreeHash === undefined && input.repository === undefined) { return base; }
      if (!base.number) { throw Error('Invalid bound PR number'); }
      return { ...base, repository: pattern(/^[\w.-]+\/[\w.-]+$/)(input.repository),
        codeTreeHash: hex(input.codeTreeHash), reportChecksum: hex(input.reportChecksum) };
    },
    ...(type === 'ci' ? { checks: list(fields({ name: short,
      result: choice('passed', 'failed', 'pending', 'skipped', 'unknown', 'not_started', 'cancelled') })) } : {}),
    ...(type === 'review' ? { reviews: list(fields({ state: choice('APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'),
      commitSha: nullable(sha) })) } : {}),
  })(value.data) : type === 'intervention' ? normalizeTracking(value.data) :
    fields({ note: safeText(500), reference: safeText(500) })(value.data);
  if (type === 'intervention' && data.coverage !== value.status) { throw Error('Intervention coverage mismatch'); }
  // Optional exact GitHub Actions attempt provenance; existing canonical records remain unchanged.
  if (type === 'ci' && value.data.ciRun !== undefined) {
    data.ciRun = fields({ id: count, attempt: count, workflow: pattern(/^\.github\/workflows\/[A-Za-z0-9_.\/-]+\.ya?ml$/) })(value.data.ciRun);
    if (!data.ciRun.id || !data.ciRun.attempt || !data.pr.reportChecksum || !['passed','failed'].includes(value.status)) {
      throw Error('Invalid CI run attempt provenance');
    }
  }
  return { schemaVersion: choice(1)(value.schemaVersion), id: hex(value.id), issue: issue(value.issue),
    runId: runId(value.runId), type, source, status: choice(...feedbackTypes[type])(value.status),
    observedAt: nullable(timestamp)(value.observedAt), recordedAt: timestamp(value.recordedAt), data };
}
const proposal = fields({
  schemaVersion: choice(1), proposalId: hex, snapshotId: hex, status: choice('PROPOSED'),
  kind: choice('instruction', 'skill', 'test', 'documentation', 'tooling', 'workflow'),
  scope: choice('recurring', 'single-incident'), evidenceRefs: list(evidenceRef, 20), distinctIssues: count,
  title: short, observation: text, hypothesis: text, uncertainty: text,
  targetPath: value => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(value) ||
        value.split('/').some(part => !part || part === '.' || part === '..')) { throw Error('Unsafe proposal target'); }
    return safeText(250)(value);
  },
  proposedChange: text, expectedEffect: text, risks: text,
  evaluations: list(fields({ task: safeText(500), criterion: safeText(500), regression: safeText(500) }), 5),
});
const review = fields({
  schemaVersion: choice(1), reviewId: hex, proposalId: hex, snapshotId: hex, baselineCommit: sha, independent: bool,
  verdict: choice('PASS_FOR_EVALUATION', 'CHANGES_REQUIRED', 'REJECTED', 'INCONCLUSIVE'),
  checks: list(fields({ id: choice('evidence', 'generalization', 'instructions', 'scope', 'security', 'evaluation'),
    status: choice('pass', 'revise', 'fail', 'unknown'), evidenceRefs: list(evidenceRef), notes: text }), 6),
  conclusion: text,
});
const trial = value => ({ ...fields({ issue, runId, status: execution, totalTokens: nullable(count), criteria: list(outcomeCriterion) })(value),
  ...(value.quality ? { quality: fields({ revisionCount: nullable(count), humanInterventions: nullable(count), unresolvedFindings: nullable(count) })(value.quality),
    outputHash: hex(value.outputHash), changedFiles: count(value.changedFiles) } : {}) });
const qualityPolicy = fields({ metric: choice('criteria','revisionCount','humanInterventions','unresolvedFindings'), minDelta: count });
const evaluationCore = fields({
  schemaVersion: choice(1), evaluationId: hex, planId: hex, proposalId: hex, reviewId: hex, snapshotId: hex,
  aiContextVersion: packageVersion, baselineCommit: sha, candidateCommit: sha, independent: bool,
  comparable: bool, candidateMatches: bool, improved: count, regression: bool, incomplete: bool,
  verdict: choice('FAILED', 'INCONCLUSIVE', 'PASS_FOR_APPROVAL'),
  rows: list(fields({ taskId: short, kind: choice('target', 'control'), baseline: trial, candidate: trial, notes: text }), 15),
  conclusion: text,
});
const evaluation = value => ({ ...evaluationCore(value), ...(value.qualityPolicy ? { qualityPolicy: qualityPolicy(value.qualityPolicy) } : {}) });
const evaluationPlanCore = fields({
  schemaVersion: choice(1), planId: hex, proposalId: hex, reviewId: hex, snapshotId: hex, aiContextVersion: packageVersion,
  baselineCommit: sha, candidateCommit: sha, targetPath: safeText(250), model: short, createdAt: timestamp,
  tasks: list(fields({ id: short, kind: choice('target', 'control'), criteria: list(criterion),
    issues: fields({ baseline: count, candidate: count }) }), 15),
});
const evaluationPlan = value => ({ ...evaluationPlanCore(value), ...(value.hardening ? { hardening: fields({
  metric: choice('criteria','revisionCount','humanInterventions','unresolvedFindings'), minDelta: count,
  runtimeHash: hex, treeHashes: fields({ baseline: hex, candidate: hex }), contextFiles: list(safeText(250),100),
})(value.hardening) } : {}) });
function activation(value) {
  const stage = pattern(/^(?:decision|cancelled|pr|ready-[0-9]+-[0-9]+|activated|rollback-plan-[a-f0-9]{40}|rollback-decision-[a-f0-9]{40}|rollback-ready-[a-f0-9]{40}-[0-9]+-[0-9]+|rolled-back)$/)(value.stage);
  // Only an audit observation, never an actual approval/activation receipt.
  return { schemaVersion: choice(1)(value.schemaVersion), eventId: hex(value.eventId),
    identity: fields({ proposalId: hex, baselineCommit: sha })(value.identity),
    stage, decision: stage === 'decision' ? choice('APPROVED', 'REJECTED')(value.data?.decision ?? value.decision) : null };
}
const monitorStatus = choice('DEGRADED', 'IMPROVED', 'STABLE', 'INSUFFICIENT_DATA');
const metrics = ['success', 'tokens', 'revisions', 'interventions', 'unresolved', 'ciFailure'];
const cohortSummary = fields({ issues: count, metrics: fields(Object.fromEntries(metrics.map(key =>
  [key, fields({ known: count, unknown: count, mean: nullable(number) })]))),
  confirmedRegressionIssues: count, regressionFeedbackIssues: count, observedAcceptanceIssues: count });
const monitoringCore = fields({
  schemaVersion: choice(1), resultId: hex, planId: hex, activationId: hex, asOf: timestamp,
  rolledBack: bool, windowComplete: bool, status: monitorStatus,
  recommendation: choice('ACTIVATION_ALREADY_ROLLED_BACK', 'REVIEW_AND_CONSIDER_MANUAL_ROLLBACK',
    'COLLECT_MORE_COMPARABLE_REPORTS', 'CONTINUE_MONITORING', 'REVIEW_CONFIRMED_REGRESSIONS'),
  baseline: cohortSummary, post: cohortSummary,
  comparisons: fields(Object.fromEntries(metrics.map(key => [key, fields({ status: monitorStatus, delta: nullable(number) })]))),
});
const monitoringPlanCore = fields({
  schemaVersion: choice(1), planId: hex, activationId: hex, proposalId: hex, aiContextVersion: packageVersion,
  primaryMetric: choice(...metrics), mergeCommit: sha, preparedAt: timestamp, followupDays: count, minIssues: count,
  windows: fields({ baseline: list(timestamp, 2), post: list(timestamp, 2) }),
});
const monitorSource = fields({ mode: choice('project-git-reported'),
  baseRef: pattern(/^refs\/(?:heads|remotes)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/) });
const monitorRunRef = pattern(/^run:(?:[1-9][0-9]*|task-[A-Za-z0-9][A-Za-z0-9_-]{0,79}):(?:[a-f0-9-]{36}|[a-f0-9]{64})$/);
const monitoring = value => ({ ...monitoringCore(value),
  ...(value.evidence ? { evidence: fields({ mode: choice('project-git-reported'), baseRef: safeText(250),
    commit: sha, tokenProvenance: choice('project-reported'), selectionHash: hex,
    sample: fields({ baseline: list(monitorRunRef,20), post: list(monitorRunRef,20) }),
  })(value.evidence) } : {}) });
const monitoringPlan = value => ({ ...monitoringPlanCore(value),
  ...(value.source ? { source: monitorSource(value.source), sourceAtPrepare: sha(value.sourceAtPrepare), baselineCommit: sha(value.baselineCommit ?? value.identity?.baselineCommit),
    cohort: fields({ category: short, complexity: short, model: short })(value.cohort),
    instructionHashes: fields({ baseline: hex, post: hex })(value.instructionHashes),
    ...(value.instructionsHashVersion !== undefined ? { instructionsHashVersion: hashVersion(value.instructionsHashVersion) } : {}),
    minCoverage: number(value.minCoverage), rateThreshold: number(value.rateThreshold),
    relativeThreshold: number(value.relativeThreshold) } : {}) });
const sortedUnique = (fn, max) => value => {
  const items = list(fn, max)(value);
  if (new Set(items).size !== items.length || JSON.stringify(items) !== JSON.stringify(items.slice().sort())) {
    throw Error('Artifact references must be sorted and unique');
  }
  return items;
};
const runReference = pattern(/^run:(?:[1-9][0-9]*|task-[A-Za-z0-9][A-Za-z0-9_-]{0,79}):(?:[a-f0-9-]{36}|[a-f0-9]{64})$/);
const feedbackReference = pattern(/^feedback:[a-f0-9]{64}$/);
function retrospective(value) {
  const payload = fields({
    schemaVersion: choice(1), preparationId: hex, snapshotId: hex,
    baseCommit: pattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), policyHash: hex, recommendationId: hex,
    reasons: sortedUnique(choice('TASK_VOLUME', 'QA_FAILURES', 'HUMAN_INTERVENTIONS', 'ADOPTION_DUE'), 4),
    runRefs: sortedUnique(runReference, 50), feedbackRefs: sortedUnique(feedbackReference, 600),
    outcome: choice('NO_PROPOSALS', 'PROPOSALS'), summary: safeText(1000), proposalIds: sortedUnique(hex, 20),
  })(value);
  if (!payload.reasons.length || !payload.runRefs.length ||
      (payload.outcome === 'PROPOSALS') !== Boolean(payload.proposalIds.length) ||
      digest(JSON.stringify(payload)) !== value.retrospectiveId) { throw Error('Invalid retrospective identity or outcome'); }
  return { ...payload, retrospectiveId: hex(value.retrospectiveId) };
}
export const checkAfterDays = 30;
const taskCount = value => {
  if (!Number.isSafeInteger(value) || value < 1 || value > 50) { throw Error('checkAfterTasks must be explicit, 1–50'); }
  return value;
};
const observed = value => {
  const result = fields({ matched: count, eligible: count })(value);
  if (!result.eligible || result.matched > result.eligible) { throw Error('Invalid matched/eligible counts; use null for unknown'); }
  return result;
};
function identified(payload, key, supplied) {
  const id = digest(JSON.stringify(payload));
  if (supplied !== undefined && supplied !== id) { throw Error('Invalid adoption record identity'); }
  return { ...payload, [key]: id };
}
function adoption(value) {
  return identified(fields({ schemaVersion: choice(1), proposalId: hex, reviewId: hex,
    path: choice('pull-request', 'manual-review'), createdAt: timestamp,
    metric: fields({ description: text, eligible: text, direction: choice('decrease', 'increase') }),
    baseline: nullable(item => ({ ...observed(item), runRefs: sortedUnique(runReference, 50)(item.runRefs) })),
    checkAfterTasks: taskCount, checkAfterDays: choice(checkAfterDays) })(value), 'adoptionId', value.adoptionId);
}
function adoptionResult(value) {
  const payload = fields({ schemaVersion: choice(1), adoptionId: hex, snapshotId: hex, createdAt: timestamp,
    observed: nullable(observed), decision: choice('KEEP', 'REVISE', 'REMOVE', 'EXTEND'),
    checkAfterTasks: nullable(taskCount), conclusion: text })(value);
  if ((payload.decision === 'EXTEND') !== (payload.checkAfterTasks !== null)) {
    throw Error('Only EXTEND requires a new checkAfterTasks');
  }
  if (payload.decision === 'KEEP' && !payload.observed) { throw Error('KEEP requires observed tasks; otherwise use EXTEND'); }
  return identified(payload, 'resultId', value.resultId);
}
const recordsOf = (records, kind) => [...records.values()].filter(entry => entry.kind === kind).map(entry => entry.record);
const byTime = key => (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a[key].localeCompare(b[key]);
// Parallel PRs can merge several records for one proposal or adoption. History must stay readable, so one
// adoption is effective: with a final result, else with any result, else the earliest. Its earliest final
// result closes it. Everything else is reported as conflicts.
export function effectiveAdoptions(records) {
  const results = new Map(), groups = new Map();
  for (const result of recordsOf(records, 'adoption-result').sort(byTime('resultId'))) {
    results.set(result.adoptionId, [...results.get(result.adoptionId) ?? [], result]);
  }
  for (const adoption of recordsOf(records, 'adoption').sort(byTime('adoptionId'))) {
    const all = results.get(adoption.adoptionId) ?? [];
    const end = all.findIndex(item => item.decision !== 'EXTEND');
    const item = { adoption, all, results: end < 0 ? all : all.slice(0, end + 1), final: all[end] ?? null };
    groups.set(adoption.proposalId, [...groups.get(adoption.proposalId) ?? [], item]);
  }
  return [...groups.values()].map(items => {
    const { all, ...chosen } = items.find(item => item.final) ?? items.find(item => item.all.length) ?? items[0];
    const others = items.filter(item => item.adoption !== chosen.adoption);
    return { ...chosen, conflicts: [...all.slice(chosen.results.length).map(item => item.resultId),
      ...others.flatMap(item => [item.adoption.adoptionId, ...item.all.map(result => result.resultId)])] };
  });
}
function validateAdoptionLinks(records, runs, recipes) {
  const proposals = new Map(recordsOf(records, 'proposal').map(item => [item.proposalId, item]));
  const reviews = new Map(recordsOf(records, 'review').map(item => [item.reviewId, item]));
  const adoptions = new Map();
  for (const record of recordsOf(records, 'adoption')) {
    const proposal = proposals.get(record.proposalId), review = reviews.get(record.reviewId);
    if (!proposal || !review || review.proposalId !== record.proposalId || review.snapshotId !== proposal.snapshotId ||
        !review.independent || review.verdict !== 'PASS_FOR_EVALUATION') {
      throw Error('Adoption requires its proposal and independent PASS_FOR_EVALUATION review');
    }
    if (record.baseline?.runRefs.some(ref => !runs.has(ref))) { throw Error('Adoption baseline references missing report'); }
    adoptions.set(record.adoptionId, record);
  }
  for (const record of recordsOf(records, 'adoption-result')) {
    const parent = adoptions.get(record.adoptionId);
    if (!parent || !recipes.has(record.snapshotId) || Date.parse(record.createdAt) < Date.parse(parent.createdAt)) {
      throw Error('Adoption result requires an earlier adoption and a published snapshot recipe');
    }
  }
}
// Stricter rules for records being added. Never apply them to history: a later package may protect more paths.
export function validateNewAdoptions(records, added) {
  const entries = [...added].map(key => records.get(key)).filter(Boolean);
  const effective = effectiveAdoptions(records);
  for (const { kind, record } of entries) {
    if (kind === 'adoption') {
      const { targetPath } = recordsOf(records, 'proposal').find(item => item.proposalId === record.proposalId);
      const { checks } = recordsOf(records, 'review').find(item => item.reviewId === record.reviewId);
      if (new Set(checks.map(item => item.id)).size !== 6 || checks.some(item => item.status !== 'pass')) {
        throw Error('Adoption requires a review with all six checks passed');
      }
      // Built-in protection only; project configuration is checked when the record is created.
      if (record.path === 'pull-request') { protectTarget(targetPath, {}); }
      if (recordsOf(records, 'adoption').filter(item => item.proposalId === record.proposalId).length > 1) {
        throw Error('Proposal has more than one adoption');
      }
    } else if (kind === 'adoption-result') {
      const group = effective.find(item => item.adoption.adoptionId === record.adoptionId);
      const all = recordsOf(records, 'adoption-result').filter(item => item.adoptionId === record.adoptionId);
      if (!group || group.results.length !== all.length) { throw Error('Adoption has conflicting or later results after the final one'); }
      const recipe = recordsOf(records, 'snapshot').find(item => item.snapshotId === record.snapshotId);
      if (record.observed?.eligible > new Set(recipe.runRefs.map(ref => ref.split(':')[1])).size) {
        throw Error('Observed eligible tasks exceed the snapshot');
      }
    }
  }
}
function snapshotRecipe(value) {
  const payload = fields({ schemaVersion: choice(1), aiContextVersion: pattern(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/), snapshotId: hex, sourceCommit: sha,
    mode: choice('head','trigger'), limit: count, runRefs: list(runReference,50),
    feedbackRefs: list(feedbackReference,600) })(value);
  if (payload.limit < 1 || payload.limit > 50 || payload.runRefs.length > payload.limit ||
      new Set(payload.runRefs).size !== payload.runRefs.length ||
      new Set(payload.feedbackRefs).size !== payload.feedbackRefs.length ||
      digest(JSON.stringify(payload)) !== value.recipeId) { throw Error('Invalid portable snapshot recipe'); }
  return { ...payload, recipeId: hex(value.recipeId) };
}
export function validateRetrospectiveLinks(records) {
  const runs = new Set(), feedback = new Map(), proposals = new Map(), retrospectives = [];
  const reportEntries = new Map(), boundPrs = new Map(), boundFeedback = [];
  const ref = record => 'run:' + record.issue + ':' + record.runId;
  for (const { kind, record } of records.values()) {
    if (kind === 'report') { runs.add(ref(record)); }
    else if (kind === 'feedback' && record.schemaVersion === 2 && feedbackId(record) !== record.id) {
      throw Error('Invalid PR-level feedback identity');
    }
    else if (kind === 'proposal') { proposals.set(record.proposalId, record.snapshotId); }
    else if (kind === 'retrospective') { retrospectives.push(record); }
  }
  for (const entry of records.values()) {
    if (entry.kind === 'report') { reportEntries.set(ref(entry.record), entry); }
  }
  const exactAttempts = new Map(), groupedObservations = new Map();
  for (const {kind, record} of records.values()) {
    if (kind !== 'feedback') continue;
    if (record.schemaVersion === 2) {
      const identity = observationKey(record);
      const prior = groupedObservations.get(identity);
      if (prior && prior !== record.id) throw Error('Conflicting PR-level observation bindings');
      groupedObservations.set(identity, record.id);
    }
    for (const link of feedbackLinks(record)) {
      const key = 'feedback:' + link.id;
      if (feedback.has(key) && feedback.get(key) !== ref(link)) throw Error('Conflicting feedback identity');
      feedback.set(key, ref(link));
      if (link.data?.pr?.reportChecksum) boundFeedback.push(link);
      if (link.data?.ciRun) {
        const {pr, ciRun, checks} = link.data;
        const identity = JSON.stringify([pr.repository, ciRun.workflow, ciRun.id, ciRun.attempt]);
        const value = JSON.stringify([pr.number, pr.headSha, link.status, link.observedAt, checks]);
        if (exactAttempts.has(identity) && exactAttempts.get(identity) !== value) {
          throw Error('Conflicting exact CI attempt observation');
        }
        exactAttempts.set(identity, value);
      }
    }
  }
  for (const record of boundFeedback) {
    const pr = record.data.pr;
    const parent = reportEntries.get(ref(record));
    const { id, recordedAt, ...payload } = record;
    if (parent?.checksum !== pr.reportChecksum || parent.record.codeEvidence?.treeHash !== pr.codeTreeHash ||
        digest(JSON.stringify(payload)) !== id) { throw Error('Invalid shared feedback binding'); }
    if (parent.record.remote && (parent.record.remote.repository !== pr.repository || parent.record.remote.pr !== pr.number)) {
      throw Error('Remote report PR mismatch');
    }
    const target = pr.repository + '#' + pr.number;
    if (boundPrs.has(record.runId) && boundPrs.get(record.runId) !== target) { throw Error('Conflicting shared PR binding'); }
    boundPrs.set(record.runId, target);
  }
  for (const parent of feedback.values()) {
    if (!runs.has(parent)) { throw Error('Project feedback has no matching report'); }
  }
  // Validate append-only observations against their exact run and reject conflicting identities.
  const interventionFeedback = new Map(), categories = new Map();
  for (const { kind, record } of records.values()) {
    if (kind !== 'feedback' || record.type !== 'intervention') continue;
    const { id, recordedAt, ...payload } = record;
    if (digest(JSON.stringify(payload)) !== id) { throw Error('Invalid intervention feedback identity'); }
    const items = interventionFeedback.get(ref(record)) ?? [];
    items.push(record); interventionFeedback.set(ref(record), items);
  }
  for (const [run, entry] of reportEntries) {
    const tracking = trackingFor(entry.record, interventionFeedback.get(run) ?? []);
    for (const event of tracking?.events ?? []) {
      const key = eventKey(entry.record.issue, event.eventId);
      if (categories.has(key) && categories.get(key) !== event.category) { throw Error('Conflicting intervention category'); }
      categories.set(key, event.category);
    }
  }
  const recipes = new Map();
  for (const { kind, record } of records.values()) {
    if (kind !== 'snapshot') continue;
    const selected = new Set(record.runRefs);
    if (record.runRefs.some(ref => !runs.has(ref)) || record.feedbackRefs.some(ref => !selected.has(feedback.get(ref)))) {
      throw Error('Portable snapshot references missing report or feedback');
    }
    const group = recipes.get(record.snapshotId) ?? [];
    group.push(new Set([...record.runRefs,...record.feedbackRefs])); recipes.set(record.snapshotId,group);
  }
  validateAdoptionLinks(records, runs, recipes);
  const portable = new Map();
  for (const { kind, record } of records.values()) {
    if (kind !== 'proposal' || !recipes.has(record.snapshotId)) continue;
    const groups = recipes.get(record.snapshotId);
    if (!groups.some(refs => record.evidenceRefs.every(ref => refs.has(ref)))) {
      throw Error('Portable proposal evidence does not match snapshot');
    }
    portable.set(record.proposalId,record);
  }
  // Legacy observations without recipes remain readable. Portable observations must link to their actual parents.
  const reviews = new Map(), plans = new Map();
  for (const { kind, record } of records.values()) {
    if (kind === 'review') reviews.set(record.reviewId,record);
    if (kind === 'evaluation-plan') plans.set(record.planId,record);
  }
  for (const { kind, record } of records.values()) {
    const proposal = portable.get(record.proposalId);
    if (!proposal || !['review','evaluation-plan','evaluation'].includes(kind)) continue;
    if (record.snapshotId !== proposal.snapshotId) throw Error('Portable learning snapshot link mismatch');
    if (kind === 'review' && !recipes.get(proposal.snapshotId).some(refs =>
        record.checks.every(check => check.evidenceRefs.every(ref => refs.has(ref))))) {
      throw Error('Portable review evidence does not match snapshot');
    }
    if (kind !== 'review') {
      const review = reviews.get(record.reviewId);
      if (!review || review.proposalId !== record.proposalId || review.snapshotId !== record.snapshotId ||
          review.baselineCommit !== record.baselineCommit || review.verdict !== 'PASS_FOR_EVALUATION') {
        throw Error('Portable evaluation has no matching review');
      }
    }
    if (kind === 'evaluation') {
      const plan = plans.get(record.planId);
      if (!plan || ['proposalId','snapshotId','reviewId','baselineCommit','candidateCommit','aiContextVersion'].some(key => plan[key] !== record[key])) {
        throw Error('Portable evaluation has no matching plan');
      }
    }
  }
  const activations = new Map(), monitorPlans = new Map();
  for (const { kind,record } of records.values()) {
    if (kind === 'activation') activations.set(record.eventId,record);
    if (kind === 'monitoring-plan') monitorPlans.set(record.planId,record);
  }
  for (const { kind,record } of records.values()) {
    if (kind === 'monitoring-plan' && record.source) {
      const activation = activations.get(record.activationId);
      if (activation?.stage !== 'activated' || activation.identity.proposalId !== record.proposalId ||
          activation.identity.baselineCommit !== record.baselineCommit) {
        throw Error('Shared monitoring plan requires matching activation observation');
      }
    }
    if (kind === 'monitoring' && record.evidence) {
      const plan = monitorPlans.get(record.planId);
      const { sample,mode,baseRef } = record.evidence;
      const refs = [...sample.baseline,...sample.post];
      if (!plan?.source || plan.activationId !== record.activationId ||
          plan.source.mode !== mode || plan.source.baseRef !== baseRef ||
          new Set(refs).size !== refs.length || refs.some(ref => !runs.has(ref)) ||
          sample.baseline.length !== Math.min(20,record.baseline.issues) ||
          sample.post.length !== Math.min(20,record.post.issues)) {
        throw Error('Shared monitoring result requires matching plan and evidence references');
      }
    }
  }
  for (const record of retrospectives) {
    const covered = new Set(record.runRefs);
    if (recipes.has(record.snapshotId) && !recipes.get(record.snapshotId).some(refs =>
        refs.size === record.runRefs.length + record.feedbackRefs.length &&
        [...record.runRefs,...record.feedbackRefs].every(ref => refs.has(ref)))) {
      throw Error('Portable retrospective coverage does not match snapshot');
    }
    if (record.runRefs.some(ref => !runs.has(ref)) ||
        record.feedbackRefs.some(ref => !covered.has(feedback.get(ref))) ||
        record.proposalIds.some(id => proposals.get(id) !== record.snapshotId)) {
      throw Error('Retrospective references missing report, feedback or proposal from its snapshot');
    }
  }
}
export const kinds = {
  snapshot: { dir: 'learning/snapshots', prefix: 'snapshot', key: 'recipeId', normalize: snapshotRecipe },
  retrospective: { dir: 'learning/retrospectives', prefix: 'retrospective', key: 'retrospectiveId', normalize: retrospective },
  report: { dir: 'reports', prefix: 'run', key: 'runId', normalize: report },
  feedback: { dir: 'feedback', prefix: 'event', key: 'id', normalize: feedback },
  proposal: { dir: 'learning/proposals', prefix: 'proposal', key: 'proposalId', normalize: proposal },
  review: { dir: 'learning/reviews', prefix: 'review', key: 'reviewId', normalize: review },
  adoption: { dir: 'learning/adoptions', prefix: 'adoption', key: 'adoptionId', normalize: adoption },
  'adoption-result': { dir: 'learning/adoption-results', prefix: 'result', key: 'resultId', normalize: adoptionResult },
  'evaluation-plan': { dir: 'learning/evaluations/plans', prefix: 'plan', key: 'planId', normalize: evaluationPlan },
  evaluation: { dir: 'learning/evaluations/results', prefix: 'evaluation', key: 'evaluationId', normalize: evaluation },
  activation: { dir: 'activation', prefix: 'event', key: 'eventId', normalize: activation },
  'monitoring-plan': { dir: 'monitoring/plans', prefix: 'plan', key: 'planId', normalize: monitoringPlan },
  monitoring: { dir: 'monitoring/results', prefix: 'result', key: 'resultId', normalize: monitoring },
};
export const projectId = value => safeText(80)(pattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/)(value));
export function createRecord(id, kind, value) {
  if (!Object.hasOwn(kinds, kind)) { throw Error('Unknown project artifact kind'); }
  const spec = kinds[kind];
  const record = spec.normalize(object(value));
  const body = { schemaVersion: 1, projectId: projectId(id), kind, record };
  const entry = { ...body, checksum: digest(JSON.stringify(body)) };
  const key = spec.dir + '/' + spec.prefix + '-' + record[spec.key] + '.json';
  const content = json(entry);
  if (Buffer.byteLength(content) > maxArtifactBytes) { throw Error('Project artifact exceeds size limit'); }
  return { key, content, entry };
}
export function parseRecord(id, key, content) {
  if (typeof content !== 'string' || Buffer.byteLength(content) > maxArtifactBytes) { throw Error('Invalid project artifact size'); }
  let candidate;
  try {
    const value = JSON.parse(content);
    if (value.projectId !== id) { throw Error('Project ID mismatch'); }
    candidate = createRecord(id, value.kind, value.record);
    if (candidate.key !== key || candidate.content !== content) { throw Error('Artifact path, schema or checksum mismatch'); }
  } catch { throw Error('Invalid project artifact: ' + key); }
  return candidate.entry;
}
