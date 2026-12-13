import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProject, validateConfig } from '../../config.mjs';
import { ProjectStorage, prepareExport } from '../../storage/project-storage.mjs';
import { createRecord, json, digest } from '../../storage/project-records.mjs';
import { normalizeOutcome } from '../../reporting/report-v2/index.mjs';
import { saveProposal, readSnapshot } from '../../learning/index.mjs';
import { check, history, prepareRetrospective, recordRetrospective } from './index.mjs';
import { triggerPolicy } from '../policy.mjs';
import { LifecycleManager } from '../../lifecycle/manager/index.mjs';

const cli = fileURLToPath(new URL('../../../bin/ai-context.mjs', import.meta.url));
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const cmd = (root, ...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: root,
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
const id = n => n.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111';
const sha = n => n.toString(16).padStart(64, '0');
const commit = (root, message) => { git(root, 'add', '.'); git(root, 'commit', '-qm', message); };
const noProposals = { outcome: 'NO_PROPOSALS', summary: 'Reviewed selected evidence; no supported change.', proposalIds: [] };
const task = { category: 'maintenance', complexity: 'small',
  acceptanceCriteria: [{ id: 'check', description: 'Regression test passes' }] };
function report(n, { issue = 'task-' + n, status = 'completed', verification = 'passed',
  source = 'test', interventions = null, day = 1 } = {}) {
  const criteria = verification === 'unverified' ? [] : [{ id: 'check', status: verification, source,
    evidence: 'Observed fixture result' }];
  return { schemaVersion: 2, issue, runId: id(n), summary: 'Investigated fixture behavior',
    status, recordedAt: '2026-01-' + String(day).padStart(2, '0') + 'T01:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z', source: 'manual', task,
    configuration: { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: '0.4.0' },
    usage: null, usageByRole: { root: null, subagents: null },
    outcome: normalizeOutcome(task, { criteria, humanInterventions: interventions }),
    delegations: [], findings: [], checks: [], decisions: [] };
}
function feedback(n, target, type = 'ci', status = 'failed') {
  return { schemaVersion: 1, id: sha(n), issue: target.issue, runId: target.runId,
    type, status, source: type === 'ci' ? 'github' : 'agent',
    observedAt: null, recordedAt: '2026-01-02T00:00:00.000Z',
    data: type === 'ci' ? { pr: { number: 1, headSha: 'a'.repeat(40) }, checks: [{ name: 'tests', result: status }] } :
      { note: 'Observed fixture issue', reference: 'fixture' } };
}
function fixture(t, options = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'trigger-fixture-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  const config = { projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: join(temp, 'state') }, project: { enabled: true, acknowledgeGitHistory: true } },
    selfImprovement: { triggers: { enabled: true, baseRef: 'refs/heads/main', ...options } } };
  writeFileSync(join(root, 'ai-context.config.json'), json(config));
  const project = openProject(root);
  const storage = new ProjectStorage(project);
  storage.init(); commit(root, 'Enable policy');
  const put = (kind, records) => storage.write(records.map(record => createRecord('fixture', kind, record)));
  return { temp, root, config, project, storage, put };
}
const signal = (result, type) => result.signals.find(item => item.type === type);
function publish(f, result) {
  f.storage.write(prepareExport(f.project, { artifact: result.artifact }));
}
test('policy opt-in, valid thresholds and explicit local base; disabled check has no local side effects', t => {
  const f = fixture(t);
  const defaults = triggerPolicy(f.config);
  assert.equal(defaults.taskVolume.minNewTasks, 5);
  assert.equal(defaults.qaFailures.minTasks, 3);
  assert.equal(defaults.humanInterventions.minTasks, 3);
  for (const bad of [{ minNewTasks: 0 }, { minNewTasks: 51 }, { minNewTasks: 1.5 }, { enabled: 'yes' }]) {
    assert.throws(() => validateConfig({ ...f.config, selfImprovement: { triggers: {
      enabled: true, baseRef: 'refs/heads/main', taskVolume: bad } } }), /Invalid trigger/);
  }
  assert.throws(() => validateConfig({ ...f.config, selfImprovement: { triggers: {
    enabled: true, baseRef: 'HEAD' } } }), /baseRef/);
  assert.throws(() => validateConfig({ ...f.config, storage: { ...f.config.storage, project: { enabled: false } } }), /Project Storage/);
  const local = join(f.temp, 'unused-local');
  writeFileSync(join(f.root, 'ai-context.config.json'), json({ ...f.config,
    storage: { ...f.config.storage, local: { path: local } }, selfImprovement: { triggers: { enabled: false } } }));
  assert.deepEqual(cmd(f.root, 'trigger', 'check'), { status: 'DISABLED' });
  assert.equal(existsSync(local), false);
});
test('distinct task counts, QA sources, intervention coverage and combined recommendation', t => {
  const f = fixture(t);
  const reports = [report(1, { verification: 'failed', interventions: 1 }),
    report(2, { issue: 'task-1', verification: 'failed', interventions: 4 }),
    report(3, { verification: 'failed', interventions: 1 }),
    report(4, { verification: 'failed', source: 'agent', interventions: 1 }),
    report(5, { verification: 'unverified', interventions: 0 }),
    report(6), report(7, { status: 'cancelled', verification: 'failed' })];
  f.put('report', reports);
  assert.equal(check(f.project).status, 'NOT_READY', 'uncommitted reports ignored');
  commit(f.root, 'Reports');
  const first = check(f.project);
  assert.equal(first.status, 'READY');
  assert.equal(first.newTasks, 5);
  assert.equal(signal(first, 'QA_FAILURES').actual, 3);
  assert.equal(signal(first, 'HUMAN_INTERVENTIONS').actual, 3);
  assert.equal(first.reasons.length, 3);
  assert.equal(first.coverage.unknownInterventions, 2);
  assert.equal(first.recommendationId, check(f.project).recommendationId);
  writeFileSync(join(f.root, 'unrelated.txt'), 'fixture'); commit(f.root, 'Unrelated');
  assert.equal(check(f.project).recommendationId, first.recommendationId);
});
test('feature branch commits and working files do not affect base; mismatched policy and missing refs fail closed', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 } });
  git(f.root, 'checkout', '-qb', 'feature');
  f.put('report', [report(1)]); commit(f.root, 'Unmerged report');
  f.put('report', [report(2)]);
  assert.equal(check(f.project).status, 'NOT_READY');
  const cfg = { ...f.config, selfImprovement: { triggers: { enabled: true, baseRef: 'refs/heads/missing' } } };
  assert.throws(() => check({ ...f.project, config: cfg }), /unavailable locally/);
  assert.throws(() => check({ ...f.project, config: { ...f.config, selfImprovement: {
    triggers: { enabled: true, baseRef: 'refs/heads/main', taskVolume: { minNewTasks: 2 } } } } }), /committed base/);
});
test('explicit retrospective closes only included evidence after merge and survives fresh clone', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 2 }, qaFailures: { enabled: false }, humanInterventions: { enabled: false } });
  f.put('report', [report(1), report(2), report(3), report(4)]); commit(f.root, 'Four completed tasks');
  const first = check(f.project);
  assert.throws(() => prepareRetrospective(f.project, 'a'.repeat(64)), /stale/);
  git(f.root, 'checkout', '-qb', 'retrospective');
  const prep = prepareRetrospective(f.project, first.recommendationId, 2);
  assert.equal(prep.coverage.selectedRuns, 2);
  assert.throws(() => recordRetrospective(f.project, prep.preparationId, { ...noProposals, outcome: 'PROPOSALS' }), /inconsistent/);
  const result = recordRetrospective(f.project, prep.preparationId, noProposals);
  assert.equal(result.coveredRuns, 2);
  assert.equal(recordRetrospective(f.project, prep.preparationId, noProposals).retrospectiveId, result.retrospectiveId);
  assert.throws(() => recordRetrospective(f.project, prep.preparationId, { ...noProposals, summary: 'Different outcome' }), /Immutable/);
  publish(f, result);
  assert.equal(check(f.project).newTasks, 4);
  commit(f.root, 'Retrospective');
  assert.equal(check(f.project).newTasks, 4);
  git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--no-edit', 'retrospective');
  const next = check(f.project);
  assert.equal(next.newTasks, 2); assert.equal(next.status, 'READY');
  assert.notEqual(next.recommendationId, first.recommendationId);
  assert.equal(history(f.project).total, 1);
  const clone = join(f.temp, 'clone');
  git(f.temp, 'clone', '-q', '--no-hardlinks', f.root, clone);
  writeFileSync(join(clone, 'ai-context.config.json'), json({ ...f.config, storage: {
    ...f.config.storage, local: { path: join(f.temp, 'clone-local') } } }));
  assert.equal(cmd(clone, 'trigger', 'check').newTasks, 2);
  assert.equal(existsSync(join(f.temp, 'clone-local')), false);
  assert.equal(cmd(clone, 'trigger', 'history').total, 1);
  const p2 = prepareRetrospective(f.project, next.recommendationId);
  publish(f, recordRetrospective(f.project, p2.preparationId, noProposals));
  commit(f.root, 'Second retrospective');
  assert.equal(check(f.project).status, 'NOT_READY');
  f.put('report', [report(5, { issue: 'task-1' }), report(6)]);
  commit(f.root, 'Retry and new task');
  assert.equal(check(f.project).newTasks, 1);
});
test('late CI feedback to covered runs and truncated feedback remain eligible', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 }, qaFailures: { minTasks: 1 } });
  const a = report(1);
  f.put('report', [a]); commit(f.root, 'Task');
  const p = prepareRetrospective(f.project, check(f.project).recommendationId);
  publish(f, recordRetrospective(f.project, p.preparationId, noProposals)); commit(f.root, 'Covered');
  const events = Array.from({length: 15}, (_,i) => feedback(i+1, a));
  f.put('feedback', events); commit(f.root, 'Late feedback');
  const next = check(f.project);
  assert.equal(next.newTasks, 0);
  assert.equal(signal(next, 'QA_FAILURES').actual, 1);
  const prepared = prepareRetrospective(f.project, next.recommendationId);
  const snapshot = readSnapshot(f.project.store, prepared.snapshotId);
  assert.equal(snapshot.runs[0].feedback.items.length, 12);
  const result = recordRetrospective(f.project, prepared.preparationId, noProposals);
  assert.equal(result.coveredFeedback, 12);
  publish(f, result); commit(f.root, 'Partial coverage');
  assert.equal(signal(check(f.project), 'QA_FAILURES').evidenceCount, 3);
  assert.equal(check(f.project).status, 'READY');
  const last = prepareRetrospective(f.project, check(f.project).recommendationId);
  const lastResult = recordRetrospective(f.project, last.preparationId, noProposals);
  publish(f, lastResult); commit(f.root, 'Remaining feedback');
  assert.equal(check(f.project).status, 'NOT_READY');
});
test('proposal-linked retrospective validates local snapshot and requires exported proposal first', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 } });
  f.put('report', [report(1)]); commit(f.root, 'Task');
  const p = prepareRetrospective(f.project, check(f.project).recommendationId);
  const snapshot = readSnapshot(f.project.store, p.snapshotId);
  const { artifact } = saveProposal(f.project.store, p.snapshotId, { kind: 'test', scope: 'single-incident',
    evidenceRefs: [snapshot.runs[0].ref], title: 'Check fixture', observation: 'Observed fixture behavior',
    hypothesis: 'Regression test can help', uncertainty: 'One task', targetPath: 'tests/fixture.test.mjs',
    proposedChange: 'Add test', expectedEffect: 'Catch regression', risks: 'Fixture drift',
    evaluations: [{ task: 'Repeat fixture', criterion: 'Passes', regression: 'Existing test passes' }] });
  const result = recordRetrospective(f.project, p.preparationId, {
    outcome: 'PROPOSALS', summary: 'One scoped test proposal.', proposalIds: [artifact.proposalId],
  });
  assert.throws(() => publish(f, result), /missing report, feedback or proposal/);
  f.storage.write(prepareExport(f.project, { artifact: p.artifact }));
  f.storage.write(prepareExport(f.project, { artifact: 'learning/proposals/' + artifact.proposalId + '.json' }));
  publish(f, result); commit(f.root, 'Retrospective and proposal');
  assert.equal(check(f.project).status, 'NOT_READY');
  assert.equal(history(f.project).retrospectives[0].outcome, 'PROPOSALS');
  const clone = join(f.temp, 'portable-trigger-clone');
  git(f.temp, 'clone', '-q', '--no-hardlinks', f.root, clone);
  writeFileSync(join(clone, 'ai-context.config.json'), json({ ...f.config, storage: {
    ...f.config.storage, local: { path: join(f.temp, 'trigger-clone-local') } } }));
  const restored = cmd(clone, 'learning', 'restore', '--proposal=' + artifact.proposalId);
  const project = openProject(clone);
  assert.equal(restored.snapshotId, snapshot.snapshotId);
  assert.deepEqual(readSnapshot(project.store, snapshot.snapshotId), snapshot);
  assert.equal(project.store.exists('learning/trigger-preparations'), false);
  assert.equal(project.store.exists('learning/reviews'), false);
  assert.equal(cmd(clone, 'trigger', 'check').status, 'NOT_READY');
});
test('stale base, unsafe text, dangling or tampered retrospective cannot consume evidence', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 } });
  f.put('report', [report(1)]); commit(f.root, 'Task');
  const p = prepareRetrospective(f.project, check(f.project).recommendationId);
  assert.throws(() => recordRetrospective(f.project, p.preparationId, { ...noProposals, summary: 'Contact person@example.invalid' }), /Potential secret/);
  writeFileSync(join(f.root, 'other.txt'), 'change'); commit(f.root, 'Base advanced');
  assert.throws(() => recordRetrospective(f.project, p.preparationId, noProposals), /Base or recommendation changed/);
  const next = prepareRetrospective(f.project, check(f.project).recommendationId);
  const r = recordRetrospective(f.project, next.preparationId, noProposals);
  const original = JSON.parse(readFileSync(r.path, 'utf8'));
  const { retrospectiveId, ...payload } = original;
  const changed = { ...payload, runRefs: ['run:task-missing:' + id(100)] };
  assert.throws(() => f.put('retrospective', [{ ...changed, retrospectiveId: digest(JSON.stringify(changed)) }]), /missing report/);
  assert.throws(() => createRecord('fixture', 'retrospective', { ...original, summary: 'Tampered' }), /identity/);
  assert.equal(check(f.project).status, 'READY');
});
test('read-only CLI is bounded; preparation and record work through CLI', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 } });
  f.put('report', Array.from({length: 15}, (_,i) => report(i+1)));
  commit(f.root, 'Reports');
  const c = cmd(f.root, 'trigger', 'check');
  assert.equal(c.newTasks, 15);
  assert.equal(c.reasons[0].evidenceRefs.length, 10);
  assert.equal(c.reasons[0].omittedEvidence, 5);
  assert.deepEqual(cmd(f.root, 'trigger', 'status'), c);
  assert.deepEqual(cmd(f.root, 'trigger', 'explain'), c);
  const p = cmd(f.root, 'trigger', 'prepare', '--recommendation=' + c.recommendationId, '--limit=1');
  const path = join(f.temp, 'result.json'); writeFileSync(path, json(noProposals));
  const r = cmd(f.root, 'trigger', 'record', '--preparation=' + p.preparationId, '--result=' + path);
  assert.equal(r.coveredRuns, 1);
  assert.equal(cmd(f.root, 'storage', 'preview', '--artifact=' + r.artifact).artifacts[0].kind, 'retrospective');
  cmd(f.root, 'storage', 'export', '--artifact=' + r.artifact);
  commit(f.root, 'Retrospective');
  assert.equal(cmd(f.root, 'trigger', 'history', '--limit=1').total, 1);
  assert.equal(cmd(f.root, 'trigger', 'check').newTasks, 14);
});

test('retrospective-only PR uses a real bound local report without changing the code tree or gate', t => {
  const f = fixture(t, { taskVolume: { minNewTasks: 1 } });
  f.put('report', [report(1)]); commit(f.root, 'Task');
  const base = git(f.root, 'rev-parse', 'HEAD');
  git(f.root, 'checkout', '-qb', 'retrospective');
  const manager = new LifecycleManager(f.project);
  const { runId } = manager.start({ issue: 'task-learning-publication', mode: 'manual',
    task: { category: 'learning-retrospective', complexity: 'small',
      acceptanceCriteria: [{ id: 'snapshot', description: 'Selected evidence is reviewed and exported' }] } });
  const prep = prepareRetrospective(f.project, check(f.project).recommendationId);
  const snapshot = readSnapshot(f.project.store, prep.snapshotId);
  assert.equal(snapshot.runs.length, 1);
  const retrospective = recordRetrospective(f.project, prep.preparationId, noProposals);
  publish(f, prep);
  publish(f, retrospective);
  commit(f.root, 'Retrospective evidence');
  const evidenceHead = git(f.root, 'rev-parse', 'HEAD');
  const validate = head => f.storage.validate({ base, committed: true, head,
    requireReport: true, requireBoundReport: true });
  assert.throws(() => validate(evidenceHead), /new task report/);

  manager.finish(runId, { summary: 'Reviewed fixture evidence and exported the retrospective',
    details: { outcome: { criteria: [{ id: 'snapshot', status: 'passed', source: 'test',
      evidence: 'Selected snapshot and exported retrospective verified in fixture' }] } } });
  manager.export(runId, manager.preview(runId).previewId);
  assert.equal(manager.validate(runId, base).state, 'VALIDATED');
  commit(f.root, 'Report actual retrospective work');
  const head = git(f.root, 'rev-parse', 'HEAD');
  const verified = validate(head);
  assert.equal(verified.newReports, 1);
  assert.equal(verified.added.length, 3);
  assert.equal(git(f.root, 'diff', '--name-only', base, head, '--', '.', ':(exclude).ai-context'), '');
  assert.equal(check(f.project).newTasks, 1, 'coverage is unchanged before merge');

  writeFileSync(join(f.root, 'unrelated.txt'), 'unreported code change');
  commit(f.root, 'Unreported change');
  assert.throws(() => validate(git(f.root, 'rev-parse', 'HEAD')), /No new report matches exact PR head code tree/);
});
