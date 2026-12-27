import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { readProposal, readSnapshot, writeImmutable } from '../index.mjs';
import { readReview } from '../../review/index.mjs';
import { protectTarget } from '../../activation/protect.mjs';
import { readBaselineConfig } from '../../config.mjs';
import { readCommittedRecords } from '../../triggers/base.mjs';
import { sourcePolicy } from '../../monitoring/shared.mjs';
import { createRecord, checkAfterDays, effectiveAdoptions } from '../../storage/project-records.mjs';
import { projectDirectory } from '../../storage/project-config.mjs';

const day = 86400000;
const git = (root, args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8',
  stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });
const recordPath = (kind, id) => projectDirectory + (kind === 'adoption' ?
  '/learning/adoptions/adoption-' : '/learning/adoption-results/result-') + id + '.json';
const objects = (root, names) => names.length ? git(root, ['cat-file', '--batch-check=%(objecttype) %(objectname)'],
  names.join('\n') + '\n').trimEnd().split('\n').map(line => /^blob ([a-f0-9]+)$/.exec(line)?.[1] ?? null) : [];

function fields(input, allowed, name) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.includes(key))) { throw Error('Invalid ' + name + ' fields; use ' + allowed.join(', ')); }
}
function baseCommit(root, config) {
  const { baseRef } = sourcePolicy(config);
  try { return { baseRef, base: git(root, ['show-ref', '--verify', '--hash', baseRef]).trim() }; }
  catch { throw Error('Configured base ref is unavailable locally; update it through normal project workflow'); }
}
// Current branch and the configured base: a stale branch must not miss what is already merged.
function state({ root, config }) {
  if (!config.storage.project?.enabled) { throw Error('Adoption records require Project Storage'); }
  const { baseRef, base } = baseCommit(root, config);
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const read = commit => readCommittedRecords(root, config.projectId, commit).records;
  const baseRecords = read(base);
  return { baseRef, base, head, baseRecords, records: new Map([...baseRecords, ...read(head)]) };
}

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
  fields(input.metric, ['description', 'eligible', 'direction'], 'adoption metric');
  if (input.baseline) { fields(input.baseline, ['matched', 'eligible', 'runRefs'], 'adoption baseline'); }
  const { root, store } = project;
  const { base, head, records } = state(project);
  const { proposal: { targetPath } } = readProposal(store, proposalId);
  const review = passedReview(store, proposalId, input.reviewId, root);
  if (input.path === 'pull-request') {
    // Protection may have been added after the review.
    for (const commit of new Set([review.baselineCommit, head, base])) { protectTarget(targetPath, readBaselineConfig(root, commit)); }
  }
  // Compare with the base, not HEAD: the adopting branch may already contain the change.
  const [reviewed, merged] = objects(root, [review.baselineCommit, base].map(commit => commit + ':' + targetPath));
  if (reviewed !== merged) { throw Error('Target changed since the review; review the proposal on the current baseline'); }
  if (effectiveAdoptions(records).some(item => item.adoption.proposalId === proposalId)) { throw Error('Proposal is already adopted'); }
  const baseline = input.baseline ? { ...input.baseline, runRefs: [...input.baseline.runRefs ?? []].sort() } : null;
  const payload = { schemaVersion: 1, proposalId, reviewId: review.reviewId, path: input.path, createdAt: now,
    metric: input.metric, baseline, checkAfterTasks: input.checkAfterTasks, checkAfterDays };
  return save(project, 'adoption', 'learning/adoptions', 'adoptionId', payload);
}

export function saveAdoptionResult(project, adoptionId, input, now = new Date().toISOString()) {
  fields(input, ['snapshotId', 'observed', 'decision', 'checkAfterTasks', 'conclusion'], 'adoption result');
  const { root, store } = project;
  const { baseRecords, records } = state(project);
  const find = source => effectiveAdoptions(source).find(item => item.adoption.adoptionId === adoptionId);
  const active = find(baseRecords);
  if (!active) { throw Error('Adoption is not effective on the configured base branch'); }
  if ([...records.values()].some(({ kind, record }) => kind === 'adoption-result' && record.adoptionId === adoptionId &&
      record.decision !== 'EXTEND')) { throw Error('Adoption already has a final result'); }
  readSnapshot(store, input.snapshotId);
  // Each result covers its own period: after EXTEND only tasks that started with it count.
  const anchor = anchorOf(active);
  const recipe = (store.exists('learning/snapshot-recipes') ? store.list('learning/snapshot-recipes') : [])
    .map(name => JSON.parse(store.read('learning/snapshot-recipes/' + name)))
    .find(item => item.snapshotId === input.snapshotId && objects(root, [item.sourceCommit + ':' + anchor])[0]);
  if (!recipe) { throw Error('Snapshot was prepared before the adoption or its last EXTEND was merged; prepare a new one'); }
  const selected = new Set(recipe.runRefs);
  const tasks = new Set(exposedReports(root, recipe.sourceCommit, records)(anchor)
    .filter(item => selected.has(reference(item))).map(item => item.issue)).size;
  if (input.observed?.eligible > tasks) {
    throw Error('Observed eligible tasks exceed ' + tasks + ' snapshot tasks that worked with the adoption');
  }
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

const anchorOf = ({ adoption, results }) => results.length ? recordPath('adoption-result', results.at(-1).resultId) :
  recordPath('adoption', adoption.adoptionId);
const reference = item => 'run:' + item.issue + ':' + item.runId;
// Completed runs whose base commit is in the history of `commit` and already contains the anchor record.
// Commits outside that history depend on the clone (squashed or deleted branches), so they never count.
function exposedReports(root, commit, records) {
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() !== 'false') {
    throw Error('Adoption progress requires full Git history; fetch it first (shallow clone)');
  }
  const history = new Set(git(root, ['rev-list', commit]).trimEnd().split('\n'));
  const reports = [...records.values()].filter(entry => entry.kind === 'report').map(entry => entry.record)
    .filter(item => item.status === 'completed' && history.has(item.configuration.baseCommit));
  const commits = [...new Set(reports.map(item => item.configuration.baseCommit))];
  return anchor => {
    const found = objects(root, commits.map(item => item + ':' + anchor));
    const present = new Set(commits.filter((item, index) => found[index]));
    return reports.filter(item => present.has(item.configuration.baseCommit));
  };
}

// Deterministic for one commit: time comes from the commit, not from the clock, so a trigger-backed
// snapshot can be reproduced later, including in another full clone.
export function adoptionProgress(root, commit, records) {
  const groups = effectiveAdoptions(records).sort((a, b) => a.adoption.adoptionId.localeCompare(b.adoption.adoptionId));
  if (!groups.length) { return []; }
  const asOf = Number(git(root, ['show', '-s', '--no-show-signature', '--format=%ct', commit]).trim()) * 1000;
  const exposed = groups.some(item => !item.final) && exposedReports(root, commit, records);
  return groups.map(group => {
    const { adoption, results, final, conflicts } = group;
    const summary = { adoptionId: adoption.adoptionId, proposalId: adoption.proposalId, path: adoption.path, conflicts };
    if (final) { return { ...summary, state: final.decision, due: null, runRefs: [] }; }
    const last = results.at(-1);
    const reports = exposed(anchorOf(group));
    const completedTasks = new Set(reports.map(item => item.issue)).size;
    const { checkAfterTasks, createdAt } = last ?? adoption;
    const dueAt = new Date(Date.parse(createdAt) + adoption.checkAfterDays * day).toISOString();
    let due = null;
    if (completedTasks >= checkAfterTasks) { due = 'TASKS'; } else if (asOf >= Date.parse(dueAt)) { due = 'DAYS'; }
    return { ...summary, state: 'ACTIVE', due, completedTasks, checkAfterTasks, dueAt, runRefs: reports.map(reference).sort() };
  });
}

// An adoption takes effect only after its record reaches the configured base branch.
export function adoptionStatus(project, headRecords, proposalId) {
  let available = true;
  try { baseCommit(project.root, project.config); } catch { available = false; }
  const { baseRecords } = available ? state(project) : { baseRecords: new Map() };
  const find = source => effectiveAdoptions(source).find(item => item.adoption.proposalId === proposalId);
  const merged = find(baseRecords);
  const group = merged ?? find(headRecords);
  if (!group) { return null; }
  const { adoption, results, final, conflicts } = group;
  let status = available ? 'PENDING_MERGE' : 'BASE_UNAVAILABLE';
  if (merged) { status = final?.decision ?? 'ACTIVE'; }
  // Results of the current branch take effect only after merge.
  const pendingResults = !merged ? [] : [...headRecords].filter(([key, { kind, record }]) => kind === 'adoption-result' &&
    record.adoptionId === adoption.adoptionId && !baseRecords.has(key)).map(([, { record }]) => record.resultId);
  return { adoptionId: adoption.adoptionId, path: adoption.path, state: status, pendingResults,
    metric: adoption.metric, baseline: adoption.baseline, conflicts,
    results: results.map(({ resultId, createdAt, observed, decision, checkAfterTasks }) =>
      ({ resultId, createdAt, observed, decision, checkAfterTasks })) };
}

export function listAdoptions(project) {
  const { baseRef, base, baseRecords } = state(project);
  const proposals = new Map([...baseRecords.values()].filter(entry => entry.kind === 'proposal')
    .map(({ record }) => [record.proposalId, record]));
  return { baseRef, baseCommit: base, adoptions: adoptionProgress(project.root, base, baseRecords).map(({ runRefs, ...item }) => ({
    ...item, title: proposals.get(item.proposalId).title, targetPath: proposals.get(item.proposalId).targetPath })) };
}
