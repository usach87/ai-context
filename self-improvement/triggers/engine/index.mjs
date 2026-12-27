import { triggerPolicy, rules } from '../policy.mjs';
import { readBase } from '../base.mjs';
import { hash, prepare, buildSnapshot, readSnapshot, readProposal, writeImmutable } from '../../learning/index.mjs';
import { saveRecipe } from '../../learning/portable.mjs';
import { adoptionProgress } from '../../learning/adoption/index.mjs';
import { createRecord, json } from '../../storage/project-records.mjs';
import { sharedFeedback, supersededFailures } from '../../feedback/normalize/index.mjs';
import { trackingFor, interventionCount, eventKey } from '../../interventions/index.mjs';

const hex = /^[a-f0-9]{64}$/;
export const runRef = report => 'run:' + report.issue + ':' + report.runId;
const byRef = (a, b) => a.localeCompare(b);
const sorted = set => [...set].sort();
const completed = report => report.status === 'completed';
const failure = report => report.outcome.criteria.some(item =>
  item.status === 'failed' && ['test', 'ci'].includes(item.source));
const intervened = report => Number.isSafeInteger(report.outcome.humanInterventions) &&
  report.outcome.humanInterventions > 0;

// source ({ root, commit }) is needed only by the adoptions rule.
export function assess(records, policy, source) {
  const reports = new Map(), feedback = sharedFeedback(records), history = [];
  for (const entry of records.values()) {
    if (entry.kind === 'report') { reports.set(runRef(entry.record), entry); }
    else if (entry.kind === 'retrospective') { history.push(entry.record); }
  }
  const coveredRuns = new Set(history.flatMap(item => item.runRefs));
  const coveredFeedback = new Set(history.flatMap(item => item.feedbackRefs));
  const completedTasks = new Set([...coveredRuns].map(ref => reports.get(ref)?.record)
    .filter(report => report && completed(report)).map(report => report.issue));
  const freshRuns = new Set([...reports.keys()].filter(ref => !coveredRuns.has(ref)));
  const freshFeedback = feedback.filter(event => !coveredFeedback.has('feedback:' + event.id));
  const observations = new Map();
  const reviewedEvents = new Set();
  for (const event of feedback) {
    if (event.type !== 'intervention') continue;
    const items = observations.get(runRef(event)) ?? [];
    items.push(event); observations.set(runRef(event), items);
    if (coveredFeedback.has('feedback:' + event.id)) {
      for (const item of event.data.events) reviewedEvents.add(eventKey(event.issue, item.eventId));
    }
  }
  for (const ref of coveredRuns) {
    const report = reports.get(ref)?.record;
    for (const item of report?.outcome.interventionTracking?.events ?? []) {
      reviewedEvents.add(eventKey(report.issue, item.eventId));
    }
  }
  const freshInterventionEvents = new Set();
  const addTracked = (issue, events, ref) => {
    for (const item of events) {
      const key = eventKey(issue, item.eventId);
      if (!reviewedEvents.has(key)) {
        freshInterventionEvents.add(key);
        add('HUMAN_INTERVENTIONS', issue, ref);
      }
    }
  };
  const evidence = Object.fromEntries(rules.map(([type]) => [type, new Map()]));
  const add = (type, issue, ref) => {
    const refs = evidence[type].get(issue) ?? new Set();
    refs.add(ref); evidence[type].set(issue, refs);
  };
  for (const ref of freshRuns) {
    const report = reports.get(ref).record;
    if (completed(report) && !completedTasks.has(report.issue)) { add('TASK_VOLUME', report.issue, ref); }
    if (failure(report)) { add('QA_FAILURES', report.issue, ref); }
    if (report.outcome.interventionTracking) { addTracked(report.issue, report.outcome.interventionTracking.events, ref); }
    else if (intervened(report)) { add('HUMAN_INTERVENTIONS', report.issue, ref); }
  }
  const superseded = supersededFailures(feedback);
  for (const event of freshFeedback) {
    if (event.type === 'intervention') { addTracked(event.issue, event.data.events, 'feedback:' + event.id); }
    if (event.type === 'ci' && event.source === 'github' && event.status === 'failed' &&
        !superseded.has(event.id)) {
      add('QA_FAILURES', event.issue, 'feedback:' + event.id);
    }
  }
  const signals = rules.map(([type, name, field]) => {
    const rule = policy[name];
    const refs = new Set([...evidence[type].values()].flatMap(set => [...set]));
    return { type, enabled: rule.enabled, threshold: rule[field], actual: evidence[type].size,
      triggered: rule.enabled && evidence[type].size >= rule[field], evidenceRefs: sorted(refs) };
  });
  if (policy.adoptions) {
    const due = policy.adoptions.enabled ? adoptionProgress(source.root, source.commit, records).filter(item => item.due) : [];
    signals.push({ type: 'ADOPTION_DUE', enabled: policy.adoptions.enabled, threshold: 1, actual: due.length,
      triggered: due.length > 0, evidenceRefs: sorted(new Set(due.flatMap(item => item.runRefs))),
      adoptions: due.map(({ adoptionId, proposalId, due: reason, completedTasks, checkAfterTasks, dueAt }) =>
        ({ adoptionId, proposalId, due: reason, completedTasks, checkAfterTasks, dueAt })) });
  }
  const reasons = signals.filter(signal => signal.triggered);
  // One stable recommendation for all triggered reasons; unrelated commits do not change its ID.
  const policyHash = hash(policy);
  const recommendationId = reasons.length ? hash({ policyHash, reasons }) : null;
  return { status: reasons.length ? 'READY' : 'NOT_READY', policyHash, recommendationId,
    newTasks: evidence.TASK_VOLUME.size, reasons, signals,
    coverage: { reports: reports.size, feedback: feedback.length, retrospectives: history.length,
      unreviewedRuns: freshRuns.size, unreviewedFeedback: freshFeedback.length,
      physicalFeedbackRecords: [...records.values()].filter(entry => entry.kind === 'feedback').length,
      unknownInterventions: [...freshRuns].filter(ref =>
        interventionCount(reports.get(ref).record, observations.get(ref)) == null).length,
      knownInterventions: [...freshRuns].filter(ref =>
        interventionCount(reports.get(ref).record, observations.get(ref)) != null).length,
      partialInterventionRuns: [...freshRuns].filter(ref =>
        trackingFor(reports.get(ref).record, observations.get(ref))?.coverage === 'partial').length,
      distinctUnreviewedInterventionEvents: freshInterventionEvents.size },
    recommendedAction: reasons.length ? 'learning-agent (explicit user request only)' : null,
    internal: { reports, feedback, history, freshRuns, freshFeedback, coveredFeedback } };
}
function inspect(project) {
  const policy = triggerPolicy(project.config);
  if (!policy.enabled || !project.config.modules.selfImprovement) { return { status: 'DISABLED' }; }
  const { commit, records } = readBase(project, policy);
  return { baseRef: policy.baseRef, baseCommit: commit, ...assess(records, policy, { root: project.root, commit }), records };
}
function publicResult(result) {
  const { internal, records, ...value } = result;
  if (value.status === 'DISABLED') { return value; }
  const compact = ({ evidenceRefs, ...signal }) => ({ ...signal, evidenceCount: evidenceRefs.length,
    evidenceRefs: evidenceRefs.slice(0, 10), omittedEvidence: Math.max(0, evidenceRefs.length - 10) });
  return { ...value, reasons: value.reasons.map(compact), signals: value.signals.map(compact) };
}
export function check(project) { return publicResult(inspect(project)); }
export function history(project, limit = 20) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) { throw Error('History limit must be 1–100'); }
  const result = inspect(project);
  if (result.status === 'DISABLED') { return { status: 'DISABLED', retrospectives: [] }; }
  return { baseRef: result.baseRef, baseCommit: result.baseCommit,
    total: result.internal.history.length,
    retrospectives: result.internal.history.sort((a,b) => a.retrospectiveId.localeCompare(b.retrospectiveId))
      .slice(0, limit).map(item => ({ retrospectiveId: item.retrospectiveId, baseCommit: item.baseCommit,
        snapshotId: item.snapshotId, reasons: item.reasons, outcome: item.outcome,
        coveredRuns: item.runRefs.length, coveredFeedback: item.feedbackRefs.length, proposalIds: item.proposalIds })) };
}
export function selectedEvidence(result) {
  const { reports, feedback, freshRuns, freshFeedback, coveredFeedback } = result.internal;
  const eventByRef = new Map(feedback.map(event => ['feedback:' + event.id, event]));
  const priority = new Set();
  // Round-robin across triggered reasons to include a diverse set of signals before old context.
  const queues = result.reasons.map(reason => reason.evidenceRefs.slice());
  while (queues.some(queue => queue.length)) {
    for (const queue of queues) {
      const ref = queue.shift();
      if (ref) { priority.add(eventByRef.has(ref) ? runRef(eventByRef.get(ref)) : ref); }
    }
  }
  for (const event of freshFeedback) { priority.add(runRef(event)); }
  for (const ref of freshRuns) { priority.add(ref); }
  const newest = [...reports.keys()].sort((a,b) =>
    Date.parse(reports.get(b).record.recordedAt) - Date.parse(reports.get(a).record.recordedAt) || byRef(a,b));
  for (const ref of newest) { priority.add(ref); }
  const ordered = [...priority].map(ref => {
    const entry = reports.get(ref);
    if (!entry) { throw Error('Trigger evidence has no parent run'); }
    return { report: entry.record, digest: hash(json(entry)), provenance: 'project-reported' };
  });
  // buildSnapshot reverses feedback per run. Prioritize unreviewed feedback, oldest first,
  // so its per-run bound cannot permanently hide older unreviewed events.
  const events = feedback.slice().sort((a,b) => {
    const aOld = coveredFeedback.has('feedback:' + a.id), bOld = coveredFeedback.has('feedback:' + b.id);
    return Number(bOld) - Number(aOld) || Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || byRef(b.id,a.id);
  });
  return { reports: ordered, feedback: events, legacy: 0, preserveOrder: true };
}
export function prepareRetrospective(project, recommendationId, limit = 50) {
  if (!hex.test(recommendationId ?? '')) { throw Error('Explicit recommendation ID required'); }
  const result = inspect(project);
  if (result.status !== 'READY' || result.recommendationId !== recommendationId) {
    throw Error('Recommendation is stale or no longer READY; run trigger check');
  }
  const { snapshot, path } = prepare(project.store, limit, selectedEvidence(result));
  if (!snapshot.runs.length) { throw Error('No evidence fits the bounded learning snapshot'); }
  const recipe = saveRecipe(project, snapshot, result.baseCommit, 'trigger', limit);
  const payload = { schemaVersion: 1, projectId: project.config.projectId,
    baseCommit: result.baseCommit, policyHash: result.policyHash, recommendationId,
    reasons: result.reasons.map(item => item.type), snapshotId: snapshot.snapshotId, limit };
  const preparationId = hash(payload);
  const pending = 'learning/trigger-results/' + preparationId + '.json';
  if (project.store.exists(pending)) { throw Error('This preparation already has a local retrospective result; export it and merge before repeating analysis'); }
  writeImmutable(project.store, 'learning/trigger-preparations', preparationId + '.json', { ...payload, preparationId });
  return { preparationId, snapshotId: snapshot.snapshotId, path, coverage: snapshot.coverage,
    baseCommit: result.baseCommit, reasons: payload.reasons, ...recipe };
}
export function recordRetrospective(project, preparationId, input) {
  if (!hex.test(preparationId ?? '')) { throw Error('Explicit preparation ID required'); }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['outcome', 'summary', 'proposalIds'].includes(key))) {
    throw Error('Invalid retrospective result');
  }
  const { preparationId: stored, ...prep } = JSON.parse(project.store.read('learning/trigger-preparations/' + preparationId + '.json'));
  if (stored !== preparationId || hash(prep) !== preparationId || prep.schemaVersion !== 1 ||
      prep.projectId !== project.config.projectId) { throw Error('Preparation integrity mismatch'); }
  const result = inspect(project);
  if (result.status !== 'READY' || result.baseCommit !== prep.baseCommit || result.policyHash !== prep.policyHash ||
      result.recommendationId !== prep.recommendationId ||
      JSON.stringify(result.reasons.map(item => item.type)) !== JSON.stringify(prep.reasons)) {
    throw Error('Base or recommendation changed; prepare a new retrospective');
  }
  const snapshot = readSnapshot(project.store, prep.snapshotId);
  // Verify frozen snapshot is still derived from precisely the selected base data.
  const expected = buildSnapshot(project.store, prep.limit, selectedEvidence(result));
  if (expected.snapshotId !== snapshot.snapshotId) { throw Error('Snapshot no longer matches frozen base evidence'); }
  if (!Array.isArray(input.proposalIds) || input.proposalIds.length > 20 ||
      new Set(input.proposalIds).size !== input.proposalIds.length ||
      !['NO_PROPOSALS', 'PROPOSALS'].includes(input.outcome) ||
      (input.outcome === 'PROPOSALS') !== Boolean(input.proposalIds.length)) {
    throw Error('Outcome and proposal IDs are inconsistent');
  }
  for (const id of input.proposalIds) {
    const { proposal } = readProposal(project.store, id);
    if (proposal.snapshotId !== prep.snapshotId) { throw Error('Proposal belongs to another snapshot'); }
    createRecord(project.config.projectId, 'proposal', proposal);
  }
  const runRefs = sorted(new Set(snapshot.runs.map(run => run.ref)));
  const feedbackRefs = sorted(new Set(snapshot.runs.flatMap(run => run.feedback.items.map(event => event.ref))));
  const payload = { schemaVersion: 1, preparationId, snapshotId: prep.snapshotId, baseCommit: prep.baseCommit,
    policyHash: prep.policyHash, recommendationId: prep.recommendationId, reasons: prep.reasons.slice().sort(),
    runRefs, feedbackRefs, outcome: input.outcome, summary: input.summary, proposalIds: input.proposalIds.slice().sort() };
  const retrospectiveId = hash(payload);
  const record = { ...payload, retrospectiveId };
  const entry = createRecord(project.config.projectId, 'retrospective', record);
  // A preparation can be recorded only once locally. Same result can be retried safely.
  return project.store.withLock('retrospective.lock', () => {
    const index = 'learning/trigger-results';
    project.store.mkdir(index);
    project.store.writeOnce(index + '/' + preparationId + '.json', JSON.stringify({ retrospectiveId }) + '\n');
    const path = writeImmutable(project.store, 'learning/retrospectives', retrospectiveId + '.json', entry.entry.record);
    return { retrospectiveId, path, artifact: 'learning/retrospectives/' + retrospectiveId + '.json',
      proposalIds: payload.proposalIds, coveredRuns: runRefs.length, coveredFeedback: feedbackRefs.length };
  });
}
