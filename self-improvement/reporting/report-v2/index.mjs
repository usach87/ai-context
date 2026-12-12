import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asStorage } from '../../storage/index.mjs';
import { taskKey } from '../../identity.mjs';
import { version } from '../../version.mjs';
import { normalizeTracking } from '../../interventions/index.mjs';

const criterionStatuses = ['passed', 'failed', 'not-run', 'unknown'];
const evidenceSources = ['agent', 'test', 'ci', 'user'];
const nullableCount = (value, name) => {
  if (value === null || value === undefined) { return null; }
  if (!Number.isSafeInteger(value) || value < 0) { throw Error('Invalid ' + name); }
  return value;
};
const nullableString = (value, name) => {
  if (value === null || value === undefined) { return null; }
  if (typeof value !== 'string' || !value.trim()) { throw Error('Invalid ' + name); }
  return value;
};
const object = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw Error('Invalid ' + name); }
  return value;
};

export function normalizeTask(input = {}) {
  object(input, 'task');
  const criteria = input.acceptanceCriteria ?? [];
  if (!Array.isArray(criteria)) { throw Error('Invalid acceptanceCriteria'); }
  const ids = new Set();
  const acceptanceCriteria = criteria.map(item => {
    object(item, 'criterion');
    const id = nullableString(item.id, 'criterion id');
    const description = nullableString(item.description, 'criterion description');
    if (!id || !description || ids.has(id)) { throw Error('Missing or duplicate criterion id/description'); }
    ids.add(id);
    return { id, description };
  });
  return {
    category: nullableString(input.category, 'category'),
    complexity: nullableString(input.complexity, 'complexity'),
    acceptanceCriteria,
  };
}

export function normalizeOutcome(task, input = {}) {
  object(input, 'outcome');
  const supplied = input.criteria ?? [];
  if (!Array.isArray(supplied)) { throw Error('Invalid outcome criteria'); }
  const ids = new Set(task.acceptanceCriteria.map(item => item.id));
  const results = new Map();
  for (const result of supplied) {
    object(result, 'criterion result');
    if (!ids.has(result.id) || results.has(result.id) || !criterionStatuses.includes(result.status)) {
      throw Error('Unknown, duplicate or invalid criterion result');
    }
    const source = result.source ?? null;
    const evidence = nullableString(result.evidence, 'criterion evidence');
    if (source !== null && !evidenceSources.includes(source)) { throw Error('Invalid criterion source'); }
    if (['passed', 'failed'].includes(result.status) && (!source || !evidence)) {
      throw Error('Passed/failed criteria require evidence and source');
    }
    results.set(result.id, { id: result.id, status: result.status, source, evidence });
  }
  const criteria = task.acceptanceCriteria.map(({ id }) =>
    results.get(id) ?? { id, status: 'unknown', source: null, evidence: null });
  const allKnown = criteria.length > 0 && criteria.every(item => ['passed', 'failed'].includes(item.status));
  const verificationStatus = criteria.some(item => item.status === 'failed') ? 'failed' :
    allKnown && criteria.every(item => item.status === 'passed') ? 'passed' : 'unverified';
  const tracked = input.interventionTracking === undefined ? null : normalizeTracking(input.interventionTracking);
  const interventions = tracked ? (tracked.coverage === 'complete' ? tracked.events.length : null) :
    nullableCount(input.humanInterventions, 'humanInterventions');
  if (tracked && input.humanInterventions !== undefined && input.humanInterventions !== interventions) {
    throw Error('Intervention count must match declared coverage and events');
  }
  return {
    verificationStatus,
    criteria,
    criteriaMet: allKnown ? criteria.filter(item => item.status === 'passed').length : null,
    criteriaTotal: criteria.length || null,
    revisionCount: nullableCount(input.revisionCount, 'revisionCount'),
    humanInterventions: interventions,
    unresolvedFindings: nullableCount(input.unresolvedFindings, 'unresolvedFindings'),
    ...(tracked ? { interventionTracking: tracked } : {}),
  };
}

export function captureConfiguration(cwd = process.cwd()) {
  try {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const root = git('rev-parse', '--show-toplevel').trim();
    const baseCommit = git('rev-parse', 'HEAD').trim();
    const paths = [...new Set(git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
      .split('\0').filter(path => /(^|\/)AGENTS\.md$/.test(path) ||
        /(^|\/)(?:\.agents|\.codex)\/skills\/.*\/SKILL\.md$/.test(path)))].sort();
    const hash = createHash('sha256');
    for (const path of paths) {
      const full = join(root, path);
      hash.update(JSON.stringify([path, existsSync(full) ?
        createHash('sha256').update(readFileSync(full)).digest('hex') : null]));
    }
    return { baseCommit, instructionsHash: paths.length ? hash.digest('hex') : null, model: null, aiContextVersion: version };
  } catch {
    return { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: version };
  }
}

// Legacy API: model extraction belongs to the interactive trace adapter.
export { modelFromRecords } from '../../telemetry/codex.mjs';

export function runIdFor(marker) {
  // Legacy active markers have no UUID. A stable identity enables safe recovery.
  const runId = marker.runId ?? createHash('sha256')
    .update(JSON.stringify([marker.issue, marker.sessionId, marker.startedAt])).digest('hex');
  if (!/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/.test(runId)) { throw Error('Invalid run id'); }
  return runId;
}

export function newRunId() {
  return randomUUID();
}

export function archiveRun(state, issue, runId, reportText, eventsText) {
  taskKey(issue);
  if (!/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/.test(runId)) { throw Error('Invalid run id'); }
  const store = asStorage(state);
  store.mkdir('reports');
  store.mkdir('events');
  if (eventsText !== null) { store.writeOnce(`events/issue-${issue}-run-${runId}.jsonl`, eventsText); }
  store.writeOnce(`reports/issue-${issue}-run-${runId}.json`, reportText);
}

export function preserveLatest(state, issue) {
  taskKey(issue);
  const store = asStorage(state);
  const path = `issue-${issue}-report.json`;
  if (!store.exists(path)) { return; }
  const text = store.read(path);
  const report = JSON.parse(text);
  if (report.issue !== issue) { throw Error('Latest report issue mismatch'); }
  const runId = report.runId ?? createHash('sha256').update(text).digest('hex');
  if (report.runId && store.exists(`reports/issue-${issue}-run-${runId}.json`)) { return; }
  const eventsPath = `issue-${issue}-events.jsonl`;
  archiveRun(store, issue, runId, text, store.exists(eventsPath) ? store.read(eventsPath) : null);
}

export function readArchivedRun(state, issue, runId) {
  taskKey(issue);
  if (!/^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/.test(runId)) { throw Error('Invalid run id'); }
  const store = asStorage(state);
  const reportPath = `reports/issue-${issue}-run-${runId}.json`;
  const eventsPath = `events/issue-${issue}-run-${runId}.jsonl`;
  if (!store.exists(reportPath)) { return null; }
  return { report: JSON.parse(store.read(reportPath)), eventsText: store.read(eventsPath) };
}
