import { execFileSync } from 'node:child_process';
import { readCommittedRecords } from '../triggers/base.mjs';
import { assess, selectedEvidence } from '../triggers/engine/index.mjs';
import { triggerPolicy } from '../triggers/policy.mjs';
import { readBaselineConfig } from '../config.mjs';
import { hash, buildSnapshot, readSnapshot, normalizeProposal, writeImmutable } from './index.mjs';
import { sharedFeedback } from '../feedback/normalize/index.mjs';
import { adoptionStatus } from './adoption/index.mjs';
import { version } from '../version.mjs';
import { createRecord, json } from '../storage/project-records.mjs';

const hex = /^[a-f0-9]{64}$/;
const sha = /^[a-f0-9]{40}$/;
const git = (root, ...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
}).trim();
function ancestor(root, source, head) {
  if (!sha.test(source ?? '') || !sha.test(head ?? '')) { throw Error('Expected SHA-1 source and current commit'); }
  try { git(root, 'merge-base', '--is-ancestor', source, head); }
  catch { throw Error('Snapshot source is not available in current Git ancestry; fetch history or use a new snapshot'); }
}
export function committedEvidence(records) {
  const reports = [], feedback = sharedFeedback(records);
  for (const entry of records.values()) {
    if (entry.kind === 'report') { reports.push({ report: entry.record, digest: hash(json(entry)), provenance: 'project-reported' }); }
  }
  feedback.sort((a,b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.id.localeCompare(b.id));
  return { reports, feedback, legacy: 0 };
}
function reproduce(project, recipe, head) {
  ancestor(project.root, recipe.sourceCommit, head);
  const { records } = readCommittedRecords(project.root, project.config.projectId, recipe.sourceCommit);
  let evidence = committedEvidence(records);
  if (recipe.mode === 'trigger') {
    const config = readBaselineConfig(project.root, recipe.sourceCommit);
    const policy = triggerPolicy(config);
    if (!policy.enabled || config.projectId !== project.config.projectId) { throw Error('Snapshot trigger policy mismatch'); }
    const result = assess(records, policy, { root: project.root, commit: recipe.sourceCommit });
    if (result.status !== 'READY') { throw Error('Snapshot source trigger was not READY'); }
    evidence = selectedEvidence(result);
  }
  const snapshot = buildSnapshot(project.store, recipe.limit, evidence);
  const refs = snapshot.runs.map(run => run.ref);
  const feedback = snapshot.runs.flatMap(run => run.feedback.items.map(event => event.ref));
  if (snapshot.snapshotId !== recipe.snapshotId ||
      JSON.stringify(refs) !== JSON.stringify(recipe.runRefs) ||
      JSON.stringify(feedback) !== JSON.stringify(recipe.feedbackRefs)) {
    throw Error('Portable snapshot reconstruction mismatch; use compatible package ' + recipe.aiContextVersion + ' or create a new snapshot');
  }
  return snapshot;
}
export function saveRecipe(project, snapshot, sourceCommit, mode, limit) {
  const payload = { schemaVersion: 1, aiContextVersion: version, snapshotId: snapshot.snapshotId, sourceCommit, mode, limit,
    runRefs: snapshot.runs.map(run => run.ref),
    feedbackRefs: snapshot.runs.flatMap(run => run.feedback.items.map(event => event.ref)) };
  const recipe = { ...payload, recipeId: hash(payload) };
  const entry = createRecord(project.config.projectId, 'snapshot', recipe);
  // For a trigger the configured local base may be ahead of the current checkout.
  // Reproduction here checks the source itself; restore requires ancestry of the checked-out HEAD.
  reproduce(project, recipe, sourceCommit);
  const artifact = 'learning/snapshot-recipes/' + recipe.recipeId + '.json';
  writeImmutable(project.store, 'learning/snapshot-recipes', recipe.recipeId + '.json', entry.entry.record);
  return { recipeId: recipe.recipeId, artifact };
}
function current(project) {
  if (!project.config.storage.project?.enabled) { throw Error('Portable learning requires Project Storage'); }
  const head = git(project.root, 'rev-parse', 'HEAD');
  return readCommittedRecords(project.root, project.config.projectId, head);
}
function select(records, id) {
  if (!hex.test(id ?? '')) { throw Error('Expected proposal ID'); }
  const proposal = records.get('learning/proposals/proposal-' + id + '.json')?.record;
  if (!proposal) { throw Error('Proposal not found in committed Project Storage'); }
  const recipes = [...records.values()].filter(entry => entry.kind === 'snapshot' && entry.record.snapshotId === proposal.snapshotId)
    .map(entry => entry.record).sort((a,b) => a.recipeId.localeCompare(b.recipeId));
  return { proposal, recipes };
}
export function portableStatus(project, id) {
  const { commit, records } = current(project);
  const { proposal, recipes } = select(records,id);
  const localProposal = project.store.exists('learning/proposals/' + id + '.json');
  const localSnapshot = project.store.exists('learning/snapshots/' + proposal.snapshotId + '.json');
  const observations = [...records.values()].filter(entry => entry.record.proposalId === id ||
      entry.record.identity?.proposalId === id).filter(entry => ['review','evaluation-plan','evaluation','activation'].includes(entry.kind))
    .map(({ kind, record }) => ({ kind, id: record.reviewId ?? record.evaluationId ?? record.planId ?? record.eventId,
      baselineCommit: record.baselineCommit ?? record.identity?.baselineCommit, verdict: record.verdict ?? null,
      ...(record.stage ? { stage: record.stage } : {}) }));
  const adoption = adoptionStatus(project, records, id);
  return { proposalId: id, snapshotId: proposal.snapshotId, head: commit,
    recipeIds: recipes.map(item => item.recipeId),
    recipes: recipes.map(({recipeId,aiContextVersion,sourceCommit,mode,limit}) => ({recipeId,aiContextVersion,sourceCommit,mode,limit})),
    localProposal, localSnapshot, observations, adoption,
    next: adoption ? 'TRACK_ADOPTION' : !recipes.length ? 'LEGACY_NO_RECIPE' : 'RESTORE_AND_REVIEW_CURRENT_BASELINE',
    authorizationImported: false };
}
export function restoreProposal(project, id, recipeId) {
  const { commit, records } = current(project);
  const { proposal, recipes } = select(records,id);
  const recipe = recipeId === undefined ? recipes[0] : recipes.find(item => item.recipeId === recipeId);
  if (!recipe) { throw Error('No matching portable snapshot recipe; legacy proposals need original local evidence or a new proposal'); }
  const snapshot = reproduce(project, recipe, commit);
  const normalized = normalizeProposal(snapshot, proposal, { stored: true });
  if (hash(normalized) !== id || JSON.stringify(createRecord(project.config.projectId,'proposal',{...normalized,proposalId:id}).entry.record) !== JSON.stringify(proposal)) {
    throw Error('Shared proposal integrity mismatch');
  }
  const store = project.store;
  const entries = [
    ['learning/snapshots', snapshot.snapshotId + '.json', snapshot],
    ['learning/proposals', id + '.json', { ...normalized, proposalId: id }],
    ['learning/snapshot-recipes', recipe.recipeId + '.json', recipe],
  ];
  // Preflight all conflicts before any write. No import of reports, reviews, evaluation or approval state.
  for (const [dir,name,value] of entries) {
    const key = dir + '/' + name;
    if (store.exists(key) && store.read(key) !== json(value)) { throw Error('Immutable local learning conflict: ' + key); }
  }
  const paths = store.withLock('portable-learning.lock', () =>
    entries.map(([dir,name,value]) => writeImmutable(store, dir,name,value)));
  readSnapshot(store,snapshot.snapshotId);
  return { proposalId: id, snapshotId: snapshot.snapshotId, recipeId: recipe.recipeId,
    paths, next: 'REVIEW_CURRENT_BASELINE', authorizationImported: false };
}
