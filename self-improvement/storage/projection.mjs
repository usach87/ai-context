import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { archivePattern, taskKey } from '../identity.mjs';

export const maxRecords = 10000;
export const maxArtifactBytes = 8192;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const json = value => JSON.stringify(value) + '\n';
const hex = /^[a-f0-9]{64}$/;
const run = /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/;
const enumValue = (value, allowed) => {
  if (!allowed.includes(value)) { throw Error('Invalid remote projection enum'); }
  return value;
};
const hashValue = value => {
  if (typeof value !== 'string' || !hex.test(value)) { throw Error('Invalid remote projection ID'); }
  return value;
};
const count = value => {
  if (value === null || value === undefined) { return null; }
  if (!Number.isSafeInteger(value) || value < 0) { throw Error('Invalid remote projection count'); }
  return value;
};
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
      !Number.isFinite(Date.parse(value))) { throw Error('Invalid remote projection date'); }
  return new Date(value).toISOString();
};
const bool = value => {
  if (typeof value !== 'boolean') { throw Error('Invalid remote projection boolean'); }
  return value;
};
const usage = value => {
  if (value == null) { return null; }
  if (typeof value !== 'object' || Array.isArray(value)) { throw Error('Invalid token usage'); }
  return Object.fromEntries(
    ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens']
      .map(key => {
        const number = count(value[key]);
        if (number === null) { throw Error('Incomplete token usage'); }
        return [key, number];
      }));
};
const version = value => {
  if (value == null) { return null; }
  if (typeof value !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value)) { throw Error('Invalid package version'); }
  return value;
};
const feedbackStatuses = {
  'user-feedback': ['accepted', 'rejected', 'needs-changes'],
  'review-finding': ['reported', 'resolved', 'rejected'],
  regression: ['reported', 'confirmed', 'resolved'],
  correction: ['required', 'completed'],
  'pr-state': ['open', 'closed', 'merged'],
  ci: ['passed', 'failed', 'pending', 'unknown'],
  review: ['approved', 'changes_requested', 'review_required', 'unknown'],
};
const kinds = ['report', 'feedback', 'proposal', 'review', 'evaluation', 'activation', 'monitoring'];
export const artifactPattern = /^(report|feedback|proposal|review|evaluation|activation|monitoring)-([a-f0-9]{64})\.json$/;

function payload(kind, data) {
  switch (kind) {
    case 'report': return {
      taskHash: hashValue(data.taskHash), runHash: hashValue(data.runHash),
      recordedAt: date(data.recordedAt),
      source: enumValue(data.source, ['interactive-session', 'manual']),
      status: enumValue(data.status, ['completed', 'failed', 'cancelled', 'unknown']),
      aiContextVersion: version(data.aiContextVersion),
      usage: usage(data.usage), rootUsage: usage(data.rootUsage), subagentUsage: usage(data.subagentUsage),
      verificationStatus: enumValue(data.verificationStatus, ['passed', 'failed', 'unverified']),
      criteriaMet: count(data.criteriaMet), criteriaTotal: count(data.criteriaTotal),
      revisionCount: count(data.revisionCount), humanInterventions: count(data.humanInterventions),
      unresolvedFindings: count(data.unresolvedFindings),
      findingCount: count(data.findingCount),
    };
    case 'feedback': {
      const type = enumValue(data.type, Object.keys(feedbackStatuses));
      return { runHash: hashValue(data.runHash), recordedAt: date(data.recordedAt), type,
        source: enumValue(data.source, ['agent', 'user', 'github']),
        status: enumValue(data.status, feedbackStatuses[type]) };
    }
    case 'proposal': return {
      kind: enumValue(data.kind, ['instruction', 'skill', 'test', 'documentation', 'tooling', 'workflow']),
      scope: enumValue(data.scope, ['recurring', 'single-incident']),
      distinctIssues: count(data.distinctIssues),
      status: enumValue(data.status, ['PROPOSED']),
    };
    case 'review': return { proposalId: hashValue(data.proposalId), independent: bool(data.independent),
      verdict: enumValue(data.verdict, ['PASS_FOR_EVALUATION', 'CHANGES_REQUIRED', 'REJECTED', 'INCONCLUSIVE']) };
    case 'evaluation': return { proposalId: hashValue(data.proposalId), independent: bool(data.independent),
      comparable: bool(data.comparable), verdict: enumValue(data.verdict, ['FAILED', 'INCONCLUSIVE', 'PASS_FOR_APPROVAL']) };
    case 'activation': return { proposalId: hashValue(data.proposalId),
      stage: enumValue(data.stage, ['decision', 'cancelled', 'pr', 'ready', 'activated', 'rollback-plan', 'rolled-back']),
      decision: enumValue(data.decision, data.stage === 'decision' ? ['APPROVED', 'REJECTED'] : [null]) };
    case 'monitoring': return { activationId: hashValue(data.activationId), asOf: date(data.asOf),
      windowComplete: bool(data.windowComplete),
      status: enumValue(data.status, ['DEGRADED', 'IMPROVED', 'STABLE', 'INSUFFICIENT_DATA']) };
    default: throw Error('Unsupported remote artifact kind');
  }
}

function envelope(kind, id, data) {
  return { schemaVersion: 1, kind: enumValue(kind, kinds), id: hashValue(id), data: payload(kind, data) };
}

export function parseArtifact(name, text) {
  const match = artifactPattern.exec(name);
  if (!match || typeof text !== 'string' || Buffer.byteLength(text) > maxArtifactBytes) {
    throw Error('Invalid remote artifact name or size');
  }
  let value;
  try {
    value = JSON.parse(text);
    if (value.schemaVersion !== 1 || value.kind !== match[1] || value.id !== match[2] ||
        json(envelope(value.kind, value.id, value.data)) !== text) {
      throw Error('Non-canonical artifact');
    }
    if (value.kind === 'report' && value.id !== value.data.runHash) { throw Error('Run identity mismatch'); }
  } catch { throw Error('Invalid or non-canonical remote artifact'); }
  return value;
}

function identity(projectId, issue, runId) {
  taskKey(issue);
  if (typeof runId !== 'string' || !run.test(runId)) { throw Error('Invalid local run ID'); }
  return { taskHash: digest(json([projectId, issue])), runHash: digest(json([projectId, issue, runId])) };
}
function projectReport(projectId, report, match) {
  if (report.schemaVersion !== 2) { return null; }
  if (String(report.issue) !== match[1] || report.runId !== match[2]) { throw Error('Report archive identity mismatch'); }
  const ids = identity(projectId, report.issue, report.runId);
  const outcome = report.outcome;
  return envelope('report', ids.runHash, {
    ...ids, recordedAt: report.recordedAt, source: report.source,
    status: ['completed', 'failed', 'cancelled'].includes(report.status) ? report.status : 'unknown',
    aiContextVersion: report.configuration?.aiContextVersion,
    usage: report.usage, rootUsage: report.usageByRole?.root, subagentUsage: report.usageByRole?.subagents,
    verificationStatus: outcome.verificationStatus, criteriaMet: outcome.criteriaMet, criteriaTotal: outcome.criteriaTotal,
    revisionCount: outcome.revisionCount, humanInterventions: outcome.humanInterventions,
    unresolvedFindings: outcome.unresolvedFindings, findingCount: Array.isArray(report.findings) ? report.findings.length : null,
  });
}
function readBounded(store, key, max) {
  const stat = lstatSync(store.path(key));
  if (!stat.isFile() || stat.size > max) { throw Error('Unsupported local artifact file or size'); }
  const text = store.read(key);
  if (Buffer.byteLength(text) > max) { throw Error('Local artifact size limit exceeded'); }
  return text;
}

// Only explicit fields from known immutable archives leave this process. No free-text redaction guesses.
export function collectArtifacts(store, projectId) {
  const output = new Map();
  function add(record) {
    if (!record) { return; }
    const name = record.kind + '-' + record.id + '.json';
    const text = json(record);
    parseArtifact(name, text);
    if (output.has(name) && output.get(name) !== text) { throw Error('Conflicting local artifact identity'); }
    output.set(name, text);
    if (output.size > maxRecords) { throw Error('Remote record limit exceeded'); }
  }
  function files(dir, match, transform) {
    if (!store.exists(dir)) { return; }
    for (const name of store.list(dir).sort()) {
      const parsed = match.exec(name);
      if (parsed) { add(transform(JSON.parse(readBounded(store, dir + '/' + name, 2 * 1024 * 1024)), parsed)); }
    }
  }
  files('reports', archivePattern, (report, match) => projectReport(projectId, report, match));
  if (store.exists('feedback.jsonl')) {
    for (const line of readBounded(store, 'feedback.jsonl', 16 * 1024 * 1024).split('\n').filter(Boolean)) {
      const event = JSON.parse(line);
      if (event.schemaVersion !== 1) { throw Error('Unsupported feedback version'); }
      const { runHash } = identity(projectId, event.issue, event.runId);
      add(envelope('feedback', hashValue(event.id), { ...event, runHash }));
    }
  }
  const records = [
    ['learning/proposals', /^([a-f0-9]{64})\.json$/, 'proposal', 'proposalId'],
    ['learning/reviews', /^([a-f0-9]{64})-[a-f0-9]{40}\.json$/, 'review', 'reviewId'],
    ['learning/evaluations/results', /^([a-f0-9]{64})-[a-f0-9]{40}\.json$/, 'evaluation', 'evaluationId'],
    ['learning/monitoring/results', /^([a-f0-9]{64})\.json$/, 'monitoring', 'resultId'],
  ];
  for (const [dir, pattern, kind, idKey] of records) {
    files(dir, pattern, (record, match) => {
      if (record.schemaVersion !== 1 ||
          (['proposal', 'monitoring'].includes(kind) ? record[idKey] : record.proposalId) !== match[1]) {
        throw Error('Local learning artifact identity/version mismatch');
      }
      return envelope(kind, hashValue(record[idKey]), record);
    });
  }
  files('learning/activation', /^([a-f0-9]{64})-([a-f0-9]{40})-(decision|cancelled|pr|ready-[0-9]+-[0-9]+|activated|rollback-plan-[a-f0-9]{40}|rolled-back)\.json$/, (event, match) => {
    if (event.schemaVersion !== 1 || event.identity?.proposalId !== match[1] ||
        event.identity?.baselineCommit !== match[2] || event.stage !== match[3]) {
      throw Error('Local activation metadata identity/version mismatch');
    }
    const stage = event.stage.startsWith('ready-') ? 'ready' :
      event.stage.startsWith('rollback-plan-') ? 'rollback-plan' : event.stage;
    return envelope('activation', hashValue(event.eventId), { proposalId: event.identity.proposalId,
      stage, decision: stage === 'decision' ? event.data?.decision : null });
  });
  return output;
}
