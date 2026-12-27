import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { readProposal, readSnapshot, writeImmutable } from '../index.mjs';
import { readReview } from '../../review/index.mjs';
import { protectTarget } from '../../activation/protect.mjs';
import { readBaselineConfig } from '../../config.mjs';
import { readCommittedRecords } from '../../triggers/base.mjs';
import { sourcePolicy } from '../../monitoring/shared.mjs';
import { createRecord, checkAfterDays } from '../../storage/project-records.mjs';
import { projectDirectory } from '../../storage/project-config.mjs';

const day = 86400000;
const git = (root, args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });
const recordPath = (kind, id) => projectDirectory + (kind === 'adoption' ?
  '/learning/adoptions/adoption-' : '/learning/adoption-results/result-') + id + '.json';
const byTime = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.resultId.localeCompare(b.resultId);

function fields(input, allowed, name) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) { throw Error('Invalid ' + name + ' fields; use ' + allowed.join(', ')); }
}
function committed({ root, config }) {
  if (!config.storage.project?.enabled) { throw Error('Adoption records require Project Storage'); }
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  return { head, records: readCommittedRecords(root, config.projectId, head).records };
}
const ofKind = (records, kind) => [...records.values()].filter(entry => entry.kind === kind).map(entry => entry.record);
const resultsOf = (records, id) => ofKind(records, 'adoption-result').filter(item => item.adoptionId === id).sort(byTime);

function passedReview(store, proposalId, reviewId, root) {
  const names = store.exists('learning/reviews') ? store.list('learning/reviews') : [];
  for (const name of names) {
    const match = /^([a-f0-9]{64})-([a-f0-9]{40})\.json$/.exec(name);
    if (match?.[1] !== proposalId) { continue; }
    const review = readReview(store, proposalId, match[2]);
    if (review.reviewId !== reviewId) { continue; }
    if (review.verdict !== 'PASS_FOR_EVALUATION' || !review.independent) { break; }
    try { git(root, ['merge-base', '--is-ancestor', review.baselineCommit, 'HEAD']); }
    catch { throw Error('Review baseline is not in current history; review the proposal on the current baseline'); }
    return review;
  }
  throw Error('Adoption requires a local independent PASS_FOR_EVALUATION review of this proposal');
}

export function saveAdoption(project, proposalId, input, now = new Date().toISOString()) {
  fields(input, ['reviewId', 'path', 'metric', 'baseline', 'checkAfterTasks'], 'adoption');
  const { root, config, store } = project;
  const { records } = committed(project);
  const { proposal } = readProposal(store, proposalId);
  const review = passedReview(store, proposalId, input.reviewId, root);
  if (input.path === 'pull-request') { protectTarget(proposal.targetPath, readBaselineConfig(root, review.baselineCommit)); }
  if (ofKind(records, 'adoption').some(item => item.proposalId === proposalId)) { throw Error('Proposal is already adopted'); }
  const payload = { schemaVersion: 1, proposalId, reviewId: review.reviewId, path: input.path, createdAt: now,
    metric: input.metric, baseline: input.baseline ?? null, checkAfterTasks: input.checkAfterTasks, checkAfterDays };
  return save(project, 'adoption', 'learning/adoptions', 'adoptionId', payload);
}

export function saveAdoptionResult(project, adoptionId, input, now = new Date().toISOString()) {
  fields(input, ['snapshotId', 'observed', 'decision', 'checkAfterTasks', 'conclusion'], 'adoption result');
  const { records } = committed(project);
  const adoption = ofKind(records, 'adoption').find(item => item.adoptionId === adoptionId);
  if (!adoption) { throw Error('Adoption not found in committed Project Storage'); }
  if (resultsOf(records, adoptionId).some(item => item.decision !== 'EXTEND')) { throw Error('Adoption already has a final result'); }
  readSnapshot(project.store, input.snapshotId);
  const payload = { schemaVersion: 1, adoptionId, snapshotId: input.snapshotId, createdAt: now,
    observed: input.observed ?? null, decision: input.decision, checkAfterTasks: input.checkAfterTasks ?? null,
    conclusion: input.conclusion };
  return save(project, 'adoption-result', 'learning/adoption-results', 'resultId', payload);
}

function save({ config, store }, kind, dir, idKey, payload) {
  // Normalize first: the identity covers the canonical shared form.
  const record = createRecord(config.projectId, kind, payload).entry.record;
  const id = record[idKey];
  writeImmutable(store, dir, id + '.json', record);
  return { [idKey]: id, artifact: posix.join(dir, id + '.json') };
}

// Deterministic for one commit: time comes from the commit, not from the clock, so a trigger-backed
// snapshot can be reproduced later. A task counts only if its base commit already contained the record.
export function adoptionProgress(root, commit, records) {
  const adoptions = ofKind(records, 'adoption').sort((a, b) => a.adoptionId.localeCompare(b.adoptionId));
  if (!adoptions.length) { return []; }
  const asOf = Date.parse(git(root, ['show', '-s', '--format=%cI', commit]).trim());
  const reports = ofKind(records, 'report').filter(item => item.status === 'completed' && item.configuration.baseCommit);
  const commits = [...new Set(reports.map(item => item.configuration.baseCommit))];
  return adoptions.map(adoption => {
    const results = resultsOf(records, adoption.adoptionId);
    const final = results.find(item => item.decision !== 'EXTEND');
    const last = results.at(-1);
    const summary = { adoptionId: adoption.adoptionId, proposalId: adoption.proposalId, path: adoption.path };
    if (final) { return { ...summary, state: final.decision, due: null, runRefs: [] }; }
    const anchor = last ? recordPath('adoption-result', last.resultId) : recordPath('adoption', adoption.adoptionId);
    const present = new Set(commits.length ? git(root, ['cat-file', '--batch-check=%(objecttype)'],
      commits.map(item => item + ':' + anchor).join('\n') + '\n').trimEnd().split('\n')
      .map((line, index) => line === 'blob' ? commits[index] : null).filter(Boolean) : []);
    const exposed = reports.filter(item => present.has(item.configuration.baseCommit));
    const completedTasks = new Set(exposed.map(item => item.issue)).size;
    const { checkAfterTasks, createdAt } = last ?? adoption;
    const dueAt = new Date(Date.parse(createdAt) + adoption.checkAfterDays * day).toISOString();
    let due = null;
    if (completedTasks >= checkAfterTasks) { due = 'TASKS'; } else if (asOf >= Date.parse(dueAt)) { due = 'DAYS'; }
    return { ...summary, state: 'ACTIVE', due, completedTasks, checkAfterTasks, dueAt,
      runRefs: exposed.map(item => 'run:' + item.issue + ':' + item.runId).sort() };
  });
}

// An adoption takes effect only after its record reaches the configured base branch.
export function adoptionStatus({ root, config }, records, proposalId) {
  const adoption = ofKind(records, 'adoption').find(item => item.proposalId === proposalId);
  if (!adoption) { return null; }
  const { baseRef } = sourcePolicy(config);
  let state;
  try {
    git(root, ['rev-parse', '--verify', baseRef + '^{commit}']);
    const type = git(root, ['cat-file', '--batch-check=%(objecttype)'], baseRef + ':' + recordPath('adoption', adoption.adoptionId) + '\n').trim();
    state = type === 'blob' ? 'ACTIVE' : 'PENDING_MERGE';
  } catch { state = 'BASE_UNAVAILABLE'; }
  const results = resultsOf(records, adoption.adoptionId);
  const final = results.find(item => item.decision !== 'EXTEND');
  return { adoptionId: adoption.adoptionId, path: adoption.path, state: state === 'ACTIVE' && final ? final.decision : state,
    metric: adoption.metric, baseline: adoption.baseline,
    results: results.map(({ resultId, createdAt, observed, decision, checkAfterTasks }) =>
      ({ resultId, createdAt, observed, decision, checkAfterTasks })) };
}

export function listAdoptions(project) {
  const { root, config } = project;
  if (!config.storage.project?.enabled) { throw Error('Adoption records require Project Storage'); }
  const { baseRef } = sourcePolicy(config);
  let commit;
  try { commit = git(root, ['show-ref', '--verify', '--hash', baseRef]).trim(); }
  catch { throw Error('Configured base ref is unavailable locally; update it through normal project workflow'); }
  const { records } = readCommittedRecords(root, config.projectId, commit);
  const proposals = new Map(ofKind(records, 'proposal').map(item => [item.proposalId, item]));
  return { baseRef, baseCommit: commit, adoptions: adoptionProgress(root, commit, records).map(({ runRefs, ...item }) => ({
    ...item, title: proposals.get(item.proposalId).title, targetPath: proposals.get(item.proposalId).targetPath })) };
}
