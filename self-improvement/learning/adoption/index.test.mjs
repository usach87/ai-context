import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openProject } from '../../config.mjs';
import { ProjectStorage, prepareExport } from '../../storage/project-storage.mjs';
import { createRecord, json } from '../../storage/project-records.mjs';
import { normalizeOutcome } from '../../reporting/report-v2/index.mjs';
import { saveProposal } from '../index.mjs';
import { portableStatus, restoreProposal } from '../portable.mjs';
import { saveReview, checkIds } from '../../review/index.mjs';
import { check, prepareRetrospective, recordRetrospective } from '../../triggers/engine/index.mjs';
import { saveAdoption, saveAdoptionResult, listAdoptions } from './index.mjs';

const cli = fileURLToPath(new URL('../../../bin/ai-context.mjs', import.meta.url));
const day = 86400000;
const start = Date.parse('2026-01-10T00:00:00.000Z');
const at = days => new Date(start + days * day).toISOString();
const uuid = n => n.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111';
const task = { category: 'maintenance', complexity: 'small', acceptanceCriteria: [{ id: 'check', description: 'Passes' }] };
const metric = { description: 'Review found weak tests', eligible: 'Tasks that changed tests and had independent review', direction: 'decrease' };

function report(n, baseCommit, issue = 'task-' + n, status = 'completed') {
  return { schemaVersion: 2, issue, runId: uuid(n), summary: 'Fixture task', status, recordedAt: at(0), startedAt: at(0),
    source: 'manual', task, configuration: { baseCommit, instructionsHash: null, model: null, aiContextVersion: '0.8.0' },
    usage: null, usageByRole: { root: null, subagents: null },
    outcome: normalizeOutcome(task, { criteria: [{ id: 'check', status: 'passed', source: 'test', evidence: 'Observed' }] }),
    delegations: [], findings: [], checks: [], decisions: [] };
}

function fixture(t, { targetPath = 'docs/guide.md', status = 'pass', adoptions = { enabled: true } } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'adoption-fixture-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (days = 0) => {
    git('add', '.');
    execFileSync('git', ['commit', '-qm', 'State', '--allow-empty'], { cwd: root, env: { ...process.env, GIT_COMMITTER_DATE: at(days) } });
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(root, 'ai-context.config.json'), json({ projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: join(temp, 'state') }, project: { enabled: true, acknowledgeGitHistory: true } },
    selfImprovement: { triggers: { enabled: true, baseRef: 'refs/heads/main', ...(adoptions ? { adoptions } : {}) } } }));
  const project = openProject(root), storage = new ProjectStorage(project);
  storage.init();
  const put = (...items) => storage.write(items.map(item => createRecord('fixture', 'report', item)));
  const publish = artifact => storage.write(prepareExport(project, { artifact }));
  put(...[1, 2, 3, 4, 5].map(n => report(n, null)));
  commit();
  // A real retrospective closes the task volume signal and publishes the snapshot recipe.
  const retrospective = (proposal) => {
    const prep = prepareRetrospective(project, check(project).recommendationId);
    const saved = proposal && saveProposal(project.store, prep.snapshotId, proposal).artifact;
    const result = recordRetrospective(project, prep.preparationId, { outcome: saved ? 'PROPOSALS' : 'NO_PROPOSALS',
      summary: 'Reviewed evidence', proposalIds: saved ? [saved.proposalId] : [] });
    return { ...prep, saved, retrospective: result.artifact };
  };
  const refs = [1, 2].map(n => 'run:task-' + n + ':' + uuid(n));
  const first = retrospective({ kind: 'documentation', scope: 'recurring', evidenceRefs: refs, title: 'Name the break', targetPath,
    observation: 'Weak tests', hypothesis: 'A rule helps', uncertainty: 'Small sample', proposedChange: 'Add a rule',
    expectedEffect: 'Fewer findings', risks: 'Longer tasks', evaluations: [{ task: 'Write', criterion: 'Fails', regression: 'Passes' }] });
  const { proposalId } = first.saved;
  publish(first.artifact); publish('learning/proposals/' + proposalId + '.json'); publish(first.retrospective);
  const baseline = commit();
  const { artifact: review } = saveReview(project.store, proposalId, { proposalId, snapshotId: first.snapshotId, baselineCommit: baseline,
    reviewerRef: 'reviewer', independent: true, conclusion: 'Reviewed', checks: checkIds.map(id => ({ id, status, notes: 'Checked',
      evidenceRefs: ['evidence', 'generalization'].includes(id) ? refs : [] })) }, root);
  publish('learning/reviews/' + proposalId + '-' + baseline + '.json');
  commit();
  const input = { reviewId: review.reviewId, path: 'pull-request', metric, baseline: { matched: 1, eligible: 2, runRefs: refs }, checkAfterTasks: 2 };
  const adopt = () => { const saved = saveAdoption(project, proposalId, input, at(0)); publish(saved.artifact); return saved; };
  const conclude = (adoptionId, values, days) => {
    const prep = retrospective();
    const saved = saveAdoptionResult(project, adoptionId, { snapshotId: prep.snapshotId, conclusion: 'Observed', ...values }, at(days));
    publish(prep.artifact); publish(prep.retrospective); publish(saved.artifact);
    return saved;
  };
  return { temp, root, git, commit, project, storage, put, publish, proposalId, input, adopt, conclude, refs, snapshotId: first.snapshotId };
}
const signal = f => check(f.project).signals.find(item => item.type === 'ADOPTION_DUE');

test('adoption takes effect after merge and counts only distinct completed tasks that worked with the record', t => {
  const f = fixture(t);
  const before = f.git('rev-parse', 'HEAD');
  assert.equal(portableStatus(f.project, f.proposalId).adoption, null);
  f.git('checkout', '-qb', 'change');
  const { adoptionId } = f.adopt();
  f.commit();
  assert.equal(portableStatus(f.project, f.proposalId).adoption.state, 'PENDING_MERGE');
  assert.deepEqual(listAdoptions(f.project).adoptions, []);
  f.git('checkout', '-q', 'main'); f.git('merge', '-q', '--ff-only', 'change');
  const status = portableStatus(f.project, f.proposalId);
  assert.equal(status.adoption.state, 'ACTIVE');
  assert.equal(status.next, 'TRACK_ADOPTION');
  assert.throws(() => saveAdoption(f.project, f.proposalId, f.input), /already adopted/);
  const adopted = f.git('rev-parse', 'HEAD');
  // Old base, unknown base, repeated run and cancelled task do not reach the limit of two.
  f.put(report(10, before), report(11, null), report(12, adopted), report(13, adopted, 'task-12'), report(14, adopted, 'task-14', 'cancelled'));
  f.commit(1);
  assert.equal(signal(f).triggered, false);
  assert.equal(listAdoptions(f.project).adoptions[0].completedTasks, 1);
  f.put(report(15, adopted)); f.commit(2);
  const due = signal(f);
  assert.equal(due.triggered, true);
  assert.deepEqual(due.adoptions.map(item => [item.adoptionId, item.due, item.completedTasks]), [[adoptionId, 'TASKS', 2]]);
  assert.equal(check(f.project).status, 'READY');
});

test('date fallback uses commit time; EXTEND restarts both limits and a final result closes the reminder', t => {
  const f = fixture(t);
  const { adoptionId } = f.adopt();
  const adopted = f.commit();
  f.put(report(10, adopted)); f.commit(29);
  assert.equal(signal(f).triggered, false);
  f.commit(30);
  assert.equal(signal(f).adoptions[0].due, 'DAYS');
  const invalid = values => () => saveAdoptionResult(f.project, adoptionId, { snapshotId: f.snapshotId, conclusion: 'Invalid', ...values }, at(30));
  assert.throws(invalid({ observed: null, decision: 'KEEP' }), /KEEP requires observed/);
  assert.throws(invalid({ observed: null, decision: 'EXTEND' }), /checkAfterTasks/);
  f.conclude(adoptionId, { observed: null, decision: 'EXTEND', checkAfterTasks: 1 }, 30);
  const extended = f.commit(31);
  assert.equal(signal(f).triggered, false, 'earlier tasks do not count after EXTEND');
  f.put(report(20, extended)); f.commit(32);
  assert.equal(signal(f).adoptions[0].due, 'TASKS');
  f.conclude(adoptionId, { observed: { matched: 0, eligible: 1 }, decision: 'KEEP' }, 33);
  f.commit(90);
  assert.equal(signal(f).triggered, false);
  assert.equal(portableStatus(f.project, f.proposalId).adoption.state, 'KEEP');
  assert.throws(() => saveAdoptionResult(f.project, adoptionId, { snapshotId: f.snapshotId, observed: null,
    decision: 'REMOVE', conclusion: 'Late' }), /final result/);
});

test('snapshot of a due adoption is reproduced after more time and commits', t => {
  const f = fixture(t);
  f.adopt(); const adopted = f.commit();
  f.put(report(10, adopted)); f.commit(31);
  const prep = prepareRetrospective(f.project, check(f.project).recommendationId);
  assert.deepEqual(prep.reasons, ['ADOPTION_DUE']);
  const saved = saveProposal(f.project.store, prep.snapshotId, { kind: 'documentation', scope: 'recurring', evidenceRefs: f.refs,
    title: 'Next', targetPath: 'docs/next.md', observation: 'O', hypothesis: 'H', uncertainty: 'U', proposedChange: 'P',
    expectedEffect: 'E', risks: 'R', evaluations: [{ task: 'T', criterion: 'C', regression: 'R' }] }).artifact;
  f.publish(prep.artifact); f.publish('learning/proposals/' + saved.proposalId + '.json');
  f.commit(200);
  assert.equal(restoreProposal(f.project, saved.proposalId).snapshotId, prep.snapshotId);
});

test('adoption requires a passed review, explicit limit, known evidence and an unprotected target', t => {
  const f = fixture(t);
  const save = change => saveAdoption(f.project, f.proposalId, { ...f.input, ...change });
  const { checkAfterTasks: ignored, ...withoutLimit } = f.input;
  assert.throws(() => saveAdoption(f.project, f.proposalId, withoutLimit), /checkAfterTasks/);
  assert.throws(() => save({ reviewId: 'a'.repeat(64) }), /PASS_FOR_EVALUATION/);
  assert.throws(() => save({ path: 'evaluation' }), /enum/);
  assert.throws(() => save({ checkAfterDays: 5 }), /fields/);
  assert.throws(() => save({ baseline: { matched: 3, eligible: 2, runRefs: [] } }), /matched/);
  const unknown = save({ baseline: { matched: 1, eligible: 2, runRefs: ['run:task-99:' + uuid(99)] } });
  assert.throws(() => f.publish(unknown.artifact), /missing report/);
  assert.doesNotThrow(() => save({ baseline: null }));
  const failed = fixture(t, { status: 'revise' });
  assert.throws(() => failed.adopt(), /PASS_FOR_EVALUATION/);
  const shielded = fixture(t, { targetPath: 'evaluation-controls/notes.md' });
  assert.throws(() => shielded.adopt(), /Protected/);
  // A forged ordinary path is refused by storage as well, manual review is allowed.
  const { artifact } = saveAdoption(shielded.project, shielded.proposalId, { ...shielded.input, path: 'manual-review' }, at(0));
  const { adoptionId, ...payload } = JSON.parse(shielded.project.store.read(artifact));
  assert.throws(() => shielded.storage.write([createRecord('fixture', 'adoption', { ...payload, path: 'pull-request' })]), /Protected/);
  assert.throws(() => createRecord('fixture', 'adoption', { ...payload, adoptionId, checkAfterTasks: 3 }), /identity/);
  shielded.publish(artifact);
});

test('rule is off unless configured; CLI creates and lists adoptions', t => {
  const f = fixture(t, { adoptions: null });
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, 'learning', ...args], { cwd: f.root, encoding: 'utf8' }));
  const file = join(f.temp, 'adoption.json');
  writeFileSync(file, JSON.stringify(f.input));
  const { artifact, adoptionId } = run('adopt', '--proposal=' + f.proposalId, '--adoption=' + file);
  f.publish(artifact); f.commit(60);
  assert.equal(signal(f), undefined);
  assert.equal(run('adoptions').adoptions[0].adoptionId, adoptionId);
  assert.equal(run('status', '--proposal=' + f.proposalId).adoption.state, 'ACTIVE');
});
