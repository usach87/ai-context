import { execFileSync } from 'node:child_process';
import { ProjectStorage } from '../../storage/project-storage.mjs';
import { createRecord, json, parseRecord } from '../../storage/project-records.mjs';
import { fetchPr, githubEvents, resolveInterruptions } from '../github.mjs';
import { manualEvent } from '../index.mjs';
import { positive, shaPattern } from '../validation.mjs';
import { treeHash, blobSha, hashText } from '../code-evidence.mjs';
import { feedbackLinks, sharedFeedback, groupFeedback, reportBinding } from '../normalize/index.mjs';

const hex = /^[a-f0-9]{64}$/;
const reportPath = /^\.ai-context\/reports\/run-(?:[a-f0-9-]{36}|[a-f0-9]{64})\.json$/;
const batchDir = 'feedback/batches';
const eventsDir = 'feedback/project-events';
const idFor = record => {
  const { id, recordedAt, ...payload } = record;
  return hashText(JSON.stringify(payload));
};
const byId = (a,b) => a.entry.record.id.localeCompare(b.entry.record.id);
const binding = record => record?.data?.pr;
function projectStorage(project) {
  if (!project.config.storage.project?.enabled) { throw Error('Project Storage is required for shared feedback'); }
  return new ProjectStorage(project);
}
function repoFor(project) {
  const repo = project.config.github?.repository;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) { throw Error('Configure github.repository'); }
  return repo;
}
function gh(args, execute) {
  let output;
  try { output = execute('gh', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
    timeout: 30000, maxBuffer: 16 * 1024 * 1024 }); }
  catch { throw Error('GitHub read failed; check gh authentication and repository access'); }
  try { return JSON.parse(output); } catch { throw Error('Invalid GitHub response'); }
}
function api(repo, path, execute) {
  return gh(['api','--hostname','github.com','repos/' + repo + '/' + path], execute);
}
function prFiles(repo, pr, execute) {
  const result = [];
  for (let page = 1; page <= 3; page++) {
    const entries = api(repo, 'pulls/' + pr + '/files?per_page=100&page=' + page, execute);
    if (!Array.isArray(entries) || entries.length > 100) { throw Error('Incomplete PR file list'); }
    result.push(...entries);
    if (entries.length < 100) { return result; }
  }
  throw Error('PR file list exceeds 299 files; collect explicitly after narrowing PR scope');
}
function remoteTree(repo, head, execute) {
  const commit = api(repo, 'git/commits/' + head, execute);
  if (commit.sha !== head || !shaPattern.test(commit.tree?.sha ?? '')) { throw Error('PR commit mismatch'); }
  const tree = api(repo, 'git/trees/' + commit.tree.sha + '?recursive=1', execute);
  if (tree.sha !== commit.tree.sha || tree.truncated !== false || !Array.isArray(tree.tree)) {
    throw Error('Incomplete PR tree');
  }
  return tree.tree;
}
function snapshotEntries(project, records, payloads) {
  const known = new Map([...records.values()].filter(item => item.kind === 'feedback').map(item => [item.record.id, item.record]));
  const entries = [];
  const links = new Set(sharedFeedback(records).map(event => event.id));
  const store = project.store;
  store.mkdir(eventsDir);
  for (const payload of payloads) {
    // Normalize the exported shape before deriving the identity: no raw GitHub metadata.
    const initial = createRecord(project.config.projectId, 'feedback', {
      ...payload, id: '0'.repeat(64), recordedAt: new Date().toISOString(),
    }).entry.record;
    const id = idFor(initial);
    const recordLinks = feedbackLinks({ ...initial, id });
    if (initial.schemaVersion === 2 && recordLinks.every(link => links.has(link.id))) continue;
    const key = eventsDir + '/' + id + '.json';
    if (known.has(id)) {
      if (idFor(known.get(id)) !== id) { throw Error('Conflicting shared feedback identity'); }
      continue;
    }
    let record = { ...initial, id };
    if (store.exists(key)) {
      record = JSON.parse(store.read(key));
      if (record.id !== id || idFor(record) !== id) { throw Error('Local feedback integrity mismatch'); }
    } else { store.writeOnce(key, json(record)); }
    known.set(id, record);
    for (const link of recordLinks) links.add(link.id);
    entries.push(createRecord(project.config.projectId, 'feedback', record));
  }
  return entries.sort(byId);
}
function validateBinding(records, payload) {
  for (const link of feedbackLinks(payload)) validateLink(records, link);
}
function validateLink(records, payload) {
  const pr = binding(payload);
  if (!pr?.reportChecksum) { return; }
  const parent = records.get('reports/run-' + payload.runId + '.json');
  if (!parent || parent.record.issue !== payload.issue || parent.checksum !== pr.reportChecksum ||
      parent.record.codeEvidence?.treeHash !== pr.codeTreeHash) { throw Error('Feedback binding does not match report/code'); }
  for (const event of sharedFeedback(records)) {
    if (event.runId !== payload.runId) continue;
    const prior = binding(event);
    if (prior && (prior.number !== pr.number || (prior.repository && prior.repository !== pr.repository))) {
      throw Error('Run already bound to a different PR');
    }
  }
}
function saveBatch(project, payloads) {
  const storage = projectStorage(project);
  return project.store.withLock('project-feedback.lock', () => {
    const { records } = storage.read();
    for (const payload of payloads) { validateBinding(records, payload); }
    const entries = snapshotEntries(project, records, payloads);
    const batch = { schemaVersion: 1, projectId: project.config.projectId, records: entries.map(item => item.entry) };
    const batchId = hashText(JSON.stringify(batch));
    project.store.mkdir(batchDir);
    project.store.writeOnce(batchDir + '/' + batchId + '.json', json(batch));
    return { batchId, count: entries.length, artifacts: entries.map(({ key, entry }) => ({ path: '.ai-context/' + key, ...entry })) };
  });
}
function readBatch(project, batchId) {
  if (!hex.test(batchId ?? '')) { throw Error('Expected exact feedback batch ID'); }
  const batch = JSON.parse(project.store.read(batchDir + '/' + batchId + '.json'));
  if (batch.schemaVersion !== 1 || batch.projectId !== project.config.projectId ||
      hashText(JSON.stringify(batch)) !== batchId || !Array.isArray(batch.records)) { throw Error('Feedback batch integrity mismatch'); }
  return batch.records.map(entry => {
    if (entry.kind !== 'feedback' || idFor(entry.record) !== entry.record.id) { throw Error('Invalid feedback batch record'); }
    const normalized = createRecord(project.config.projectId, 'feedback', entry.record);
    parseRecord(project.config.projectId, normalized.key, json(entry));
    return normalized;
  });
}
export function previewBatch(project, batchId) {
  const entries = readBatch(project, batchId);
  return { batchId, count: entries.length, artifacts: entries.map(({ key, entry }) => ({ path: '.ai-context/' + key, ...entry })) };
}
export function exportBatch(project, batchId) {
  return project.store.withLock('project-feedback.lock', () => {
    const storage = projectStorage(project);
    const { records } = storage.read();
    const links = new Set(sharedFeedback(records).map(event => event.id));
    const entries = readBatch(project, batchId).filter(item => {
      validateBinding(records, item.entry.record);
      const prior = records.get(item.key);
      if (prior && idFor(prior.record) !== item.entry.record.id) { throw Error('Conflicting shared feedback identity'); }
      return !prior && !(item.entry.record.schemaVersion === 2 &&
        feedbackLinks(item.entry.record).every(link => links.has(link.id)));
    });
    return { batchId, written: storage.write(entries) };
  });
}
export function recordShared(project, issue, runId, input) {
  const entry = projectStorage(project).read().records.get('reports/run-' + runId + '.json');
  if (entry?.kind !== 'report' || entry.record.issue !== issue) { throw Error('No shared report for this run'); }
  return saveBatch(project, [manualEvent(issue, runId, input)]);
}
// Shared checks keep only names and results, so a real failure after a rerun would look identical to an
// earlier false one. Once a head has an interrupted observation, its failures carry their completion time.
function dateFailure(records, events) {
  const ci = events.find(event => event.type === 'ci');
  if (ci?.status !== 'failed') { return; }
  const { pr, checks } = ci.data;
  const interrupted = sharedFeedback(records).some(({ type, source, status, data }) => type === 'ci' && source === 'github' &&
    ['not_started','cancelled'].includes(status) && data.pr.repository === pr.repository &&
    data.pr.number === pr.number && data.pr.headSha === pr.headSha);
  if (!interrupted) { return; }
  ci.observedAt = checks.filter(check => check.result === 'failed')
    .map(check => check.completedAt ?? check.startedAt).filter(Boolean).sort().at(-1) ?? null;
  if (!ci.observedAt) { throw Error('Failed check has no completion time; no feedback recorded'); }
}
export function collectPr(project, pr, expectedHead, execute = execFileSync) {
  positive(pr, 'PR');
  const repo = repoFor(project);
  const first = fetchPr(pr, repo, execute);
  if (first.number !== pr || first.url !== 'https://github.com/' + repo + '/pull/' + pr ||
      first.baseRefName !== project.config.github.baseBranch) { throw Error('PR repository or base mismatch'); }
  const head = first.headRefOid;
  if (!shaPattern.test(head ?? '') || (expectedHead && expectedHead !== head)) { throw Error('PR head changed; no feedback recorded'); }
  const { records, contents } = projectStorage(project).read();
  const candidates = prFiles(repo, pr, execute).filter(file => file.status === 'added' && reportPath.test(file.filename));
  if (!candidates.length) { return { pr, head, matched: 0, skipped: [], count: 0, artifacts: [] }; }
  const tree = remoteTree(repo, head, execute);
  const digest = treeHash(tree);
  const paths = new Map(tree.map(entry => [entry.path, entry]));
  const reports = [], skipped = [];
  for (const file of candidates) {
    const key = file.filename.slice('.ai-context/'.length);
    const entry = records.get(key);
    const remote = paths.get(file.filename);
    const reason = !entry ? 'report-not-available-locally' :
      !entry.record.codeEvidence ? 'legacy-or-unbound-report' :
        entry.record.codeEvidence.treeHash !== digest ? 'code-tree-changed' :
          remote?.mode !== '100644' || remote?.type !== 'blob' ||
            remote.sha !== blobSha(contents.get(key)) ? 'report-blob-mismatch' : null;
    if (reason) { skipped.push({ path: file.filename, reason }); continue; }
    reports.push(reportBinding(entry));
  }
  // An unavailable or corrupt report may belong to this exact tree. Never publish
  // a partial group which would need a second immutable event later.
  const incomplete = skipped.some(item => item.reason === 'report-not-available-locally' ||
    item.reason === 'report-blob-mismatch');
  const matched = reports.length;
  const events = matched && !incomplete ?
    githubEvents(reports[0].issue, reports[0].runId, pr, head,
      resolveInterruptions(first, repo, execute), repo) : [];
  dateFailure(records, events);
  const review = events.find(event => event.type === 'review');
  if (review) {
    review.data.reviews = review.data.reviews.filter(item => item.commitSha === head);
    if (!review.data.reviews.some(item => item.state === 'APPROVED') && review.status === 'approved') { review.status = 'unknown'; }
    if (!review.data.reviews.some(item => item.state === 'CHANGES_REQUESTED') && review.status === 'changes_requested') { review.status = 'unknown'; }
  }
  const payloads = events.map(event => groupFeedback(event, reports));
  const last = fetchPr(pr, repo, execute);
  if (last.headRefOid !== head || last.number !== pr || last.url !== first.url || last.baseRefName !== first.baseRefName) { throw Error('PR head changed; no feedback recorded'); }
  return { pr, head, matched, skipped, ...(payloads.length ? saveBatch(project, payloads) : { count: 0, artifacts: [] }) };
}
export function pending(project, limit = 20) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) { throw Error('Feedback limit must be 1–100'); }
  const { records } = projectStorage(project).read();
  const events = new Map();
  for (const event of sharedFeedback(records)) {
    if (binding(event)) {
      const items = events.get(event.runId) ?? [];
      items.push(event); events.set(event.runId, items);
    }
  }
  const reports = [...records.values()].filter(entry => entry.kind === 'report').map(entry => {
    const { issue, runId, recordedAt, codeEvidence } = entry.record;
    const items = (events.get(runId) ?? []).filter(event => binding(event).reportChecksum === entry.checksum)
      .sort((a,b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
    const latest = items.at(-1);
    const head = binding(latest)?.headSha;
    const current = items.filter(event => binding(event).headSha === head);
    const pr = binding(latest)?.number ?? null;
    const state = current.filter(event => event.type === 'pr-state').at(-1)?.status ?? null;
    const ci = current.filter(event => event.type === 'ci').at(-1)?.status ?? null;
    const status = !codeEvidence ? 'UNBOUND_LEGACY' : !pr ? 'UNBOUND' :
      ['closed','merged'].includes(state) && ['passed','failed','not_started','cancelled'].includes(ci) ? 'OBSERVED_TERMINAL' : 'PENDING';
    return { issue, runId, recordedAt, pr, head: head ?? null, state, ci, status };
  }).sort((a,b) => b.recordedAt.localeCompare(a.recordedAt) || a.runId.localeCompare(b.runId));
  const unresolved = reports.filter(item => item.status !== 'OBSERVED_TERMINAL');
  return { total: reports.length, pending: unresolved.length, reports: unresolved.slice(0,limit) };
}
export function syncPending(project, limit = 5, execute = execFileSync) {
  if (project.config.feedback?.autoSync !== true) { return { status: 'DISABLED' }; }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) { throw Error('Sync limit must be 1–10'); }
  const repo = repoFor(project);
  const state = pending(project, 100);
  if (!state.reports.some(item => item.status !== 'UNBOUND_LEGACY')) { return { status: 'NO_PENDING', ...state }; }
  const recent = gh(['pr','list','--repo',repo,'--base',project.config.github.baseBranch,
    '--state','all','--limit',String(limit),'--json','number,headRefOid'], execute);
  if (!Array.isArray(recent) || recent.length > limit) { throw Error('Invalid recent PR list'); }
  // Reserve part of each bounded scan for recent PR discovery, even with a backlog.
  const known = state.reports.filter(item => item.status === 'PENDING').map(item => item.pr);
  const numbers = [...new Set([...known.slice(0, Math.floor(limit / 2)),
    ...recent.map(item => positive(item.number,'PR')), ...known])].slice(0,limit);
  const results = [];
  for (const pr of numbers) {
    try {
      const result = collectPr(project, pr, undefined, execute);
      const { artifacts, ...summary } = result;
      results.push(summary);
    } catch { results.push({ pr, status: 'UNAVAILABLE', reason: 'PR observation could not be verified; retry explicitly' }); }
  }
  return { status: 'CHECKED', scanned: numbers.length, limit, results };
}
