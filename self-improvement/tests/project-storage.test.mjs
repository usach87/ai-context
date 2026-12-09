import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalStorage } from '../storage/index.mjs';
import { ProjectStorage, prepareExport } from '../storage/project-storage.mjs';
import { createRecord, digest, json, parseRecord } from '../storage/project-records.mjs';
import { openProject, validateConfig } from '../config.mjs';
import { buildSnapshot } from '../learning/index.mjs';
import { version } from '../version.mjs';

const cli = fileURLToPath(new URL('../../bin/ai-context.mjs', import.meta.url));
const runId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const localKey = id => 'reports/issue-task-sample-run-' + id + '.json';
const configFor = path => ({ projectId: 'fixture', modules: { selfImprovement: true },
  storage: { local: { path }, project: { enabled: true, acknowledgeGitHistory: true } } });
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function exec(root, ...args) {
  return execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'ai-context-project-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  const config = configFor(join(temp, 'local'));
  writeFileSync(join(root, 'ai-context.config.json'), json(config));
  const project = openProject(root);
  const storage = new ProjectStorage(project);
  return { temp, root, config, project, storage };
}
function report(id = runId, overrides = {}) {
  return { schemaVersion: 2, issue: 'task-sample', runId: id,
    summary: 'Avoid duplicate requests by checking the request cache.',
    status: 'completed', recordedAt: '2026-01-02T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z', source: 'manual',
    task: { category: 'maintenance', complexity: 'small',
      acceptanceCriteria: [{ id: 'check', description: 'Request is not duplicated' }] },
    configuration: { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: version },
    usage: null, usageByRole: { root: null, subagents: null },
    outcome: { verificationStatus: 'passed', criteria: [{ id: 'check', status: 'passed', source: 'test',
      evidence: 'Regression test passed' }], criteriaMet: 1, criteriaTotal: 1, revisionCount: 1,
      humanInterventions: null, unresolvedFindings: 0 },
    delegations: [{ role: 'reviewer', scope: 'Cache logic', result: 'Reviewed' }],
    findings: [{ id: 'cache', role: 'reviewer', summary: 'The repeated call bypassed the cache.' }],
    checks: [{ name: 'unit tests', result: 'passed' }], decisions: [{ findingId: 'cache',
      status: 'accepted', reason: 'One request per cache key.' }],
    sessionId: 'RAW_SESSION_NOT_FOR_GIT', commands: [{ command: 'RAW_COMMAND', result: 'RAW_LOG' }],
    paths: ['RAW_PATH'], actions: [{ tool: 'RAW_TOOL' }], ...overrides };
}
function saveReport(project, id = runId, overrides) {
  project.store.mkdir('reports');
  project.store.writeOnce(localKey(id), json(report(id, overrides)));
}
function commit(root, message) { git(root, 'add', '.'); git(root, 'commit', '-qm', message); return git(root, 'rev-parse', 'HEAD'); }

test('explicit opt-in, no remote configuration, no writes by default', t => {
  const { config, root, storage } = fixture(t);
  assert.throws(() => validateConfig({ ...config, storage: { ...config.storage, project: { enabled: true } } }), /acknowledgeGitHistory/);
  assert.throws(() => validateConfig({ ...config, storage: { ...config.storage, remote: { enabled: true } } }), /Remote Storage/);
  assert.throws(() => new ProjectStorage({ root, config: { ...config, storage: { ...config.storage,
    project: { enabled: false } } } }), /disabled/);
  assert.equal(existsSync(join(root, '.ai-context')), false);
  storage.init();
  assert.equal(storage.validate().total, 0);
});

test('export report and feedback preserves semantic evidence but excludes raw fields', t => {
  const { project, storage } = fixture(t);
  storage.init(); saveReport(project);
  const payload = { schemaVersion: 1, issue: 'task-sample', runId, type: 'user-feedback',
    source: 'user', status: 'accepted', observedAt: null, data: { note: 'This fixes the duplication.', reference: 'review note' } };
  project.store.writeOnce('feedback.jsonl', JSON.stringify({ ...payload,
    id: digest(JSON.stringify(payload)), recordedAt: '2026-01-03T00:00:00.000Z' }) + '\n');
  const entries = prepareExport(project, { taskId: 'sample', runId });
  assert.equal(entries.length, 2);
  assert.match(entries[0].content, /request cache/);
  assert.doesNotMatch(entries[0].content, /RAW_|sessionId|commands|actions|paths/);
  assert.equal(storage.validate().total, 0, 'preview does not write');
  storage.write(entries); storage.write(entries);
  assert.equal(storage.validate().total, 2);
  assert.throws(() => storage.evidence(), /commit|Commit/);
  commit(project.root, 'Record report');
  const snapshot = buildSnapshot(project.store, 20, storage.evidence());
  assert.equal(snapshot.runs[0].provenance, 'project-reported');
  assert.equal(snapshot.runs[0].feedback.items[0].note, 'This fixes the duplication.');
  assert.equal(snapshot.coverage.source, 'project-git-reported');
  assert.equal(snapshot.metrics.tokens.unknown, 1);
});

test('tripwires, canonical checksum and source outcome validation fail closed', t => {
  const { project, storage } = fixture(t); storage.init();
  const fakeToken = 'ghp_' + 'X'.repeat(30);
  saveReport(project, runId, { summary: fakeToken });
  assert.throws(() => prepareExport(project, { taskId: 'sample', runId }), /Potential secret/);
  assert.equal(storage.validate().total, 0);
  assert.throws(() => createRecord('fixture', 'report', report(runId, { summary: 'Contact person@example.invalid' })), /Potential secret/);
  assert.throws(() => createRecord('fixture', 'report', report(runId, { outcome: {
    ...report().outcome, criteriaMet: 0 } })), /Inconsistent/);
  const entry = createRecord('fixture', 'report', report());
  const tampered = JSON.parse(entry.content); tampered.record.sessionId = 'hidden';
  assert.throws(() => parseRecord('fixture', entry.key, json(tampered)), /Invalid project artifact/);
  assert.throws(() => parseRecord('other-project', entry.key, entry.content), /Invalid project artifact/);
  assert.throws(() => parseRecord('fixture', 'reports/run-' + secondId + '.json', entry.content), /Invalid project artifact/);
});

test('PR validation enforces append-only history and a new report', t => {
  const { root, project, storage } = fixture(t);
  storage.init(); saveReport(project);
  storage.write(prepareExport(project, { taskId: 'sample', runId }));
  const base = commit(root, 'Initial task');
  assert.throws(() => storage.validate({ base, requireReport: true }), /new task report/);
  const next = createRecord('fixture', 'report', report(secondId));
  storage.write([next]);
  assert.equal(storage.validate({ base, requireReport: true }).newReports, 1);
  assert.throws(() => storage.validate({ base, requireReport: true, committed: true }), /Commit/);
  commit(root, 'Another task');
  assert.equal(storage.validate({ base, requireReport: true, committed: true }).newReports, 1);
  const first = createRecord('fixture', 'report', report());
  assert.throws(() => storage.write([createRecord('fixture', 'report', report(runId, { summary: 'Changed' }))]), /Immutable/);
  const file = join(root, '.ai-context', first.key);
  writeFileSync(file, createRecord('fixture', 'report', report(runId, { summary: 'Changed' })).content);
  assert.throws(() => storage.validate({ base }), /changed or deleted/);
  writeFileSync(file, first.content);
  rmSync(file);
  assert.throws(() => storage.validate({ base }), /changed or deleted/);
});

test('ignores, symlinks, arbitrary files and executable artifacts are rejected', t => {
  const { root, storage, temp } = fixture(t);
  writeFileSync(join(root, '.gitignore'), '.ai-context/\n');
  assert.throws(() => storage.init(), /ignored/);
  rmSync(join(root, '.gitignore')); storage.init();
  const file = join(root, '.ai-context', 'manifest.json');
  chmodSync(file, 0o700);
  assert.throws(() => storage.validate(), /file or size/);
  chmodSync(file, 0o600);
  writeFileSync(join(root, '.ai-context', 'raw.jsonl'), 'do not share');
  assert.throws(() => storage.validate(), /Unexpected/);
  rmSync(join(root, '.ai-context', 'raw.jsonl'));
  mkdirSync(join(temp, 'outside'));
  symlinkSync(join(temp, 'outside'), join(root, '.ai-context', 'reports'), 'dir');
  assert.throws(() => storage.validate(), /Symlink/);
});

test('CLI task workflow and a fresh clone can learn without the original local archive', t => {
  const { root, temp, config } = fixture(t);
  writeFileSync(join(root, 'AGENTS.md'), 'Existing rules\n');
  exec(root, 'init');
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /Existing rules/); assert.match(agents, /task-reporting/);
  exec(root, 'init'); assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents);
  assert.match(exec(root, 'skill', 'task-reporting'), /storage export/);
  const base = commit(root, 'Enable shared storage');
  git(root, 'checkout', '-qb', 'task-branch');
  exec(root, 'report', 'start', '--mode=manual', '--task-id=sample');
  const finish = exec(root, 'report', 'finish', '--mode=manual', '--task-id=sample', '--summary=Fixed fixture request');
  const id = /runId: ([a-f0-9-]{36})/.exec(finish)[1];
  const preview = JSON.parse(exec(root, 'storage', 'preview', '--task-id=sample', '--run-id=' + id));
  assert.equal(preview.artifacts.length, 1);
  exec(root, 'storage', 'export', '--task-id=sample', '--run-id=' + id);
  assert.equal(JSON.parse(exec(root, 'storage', 'validate', '--base=' + base, '--require-report')).newReports, 1);
  commit(root, 'Implement and report task');
  git(root, 'checkout', 'main'); git(root, 'merge', '--no-edit', 'task-branch');
  const clone = join(temp, 'clone');
  git(temp, 'clone', '-q', '--no-hardlinks', root, clone);
  writeFileSync(join(clone, 'ai-context.config.json'), json(configFor(join(temp, 'clone-local'))));
  assert.equal(existsSync(join(temp, 'clone-local')), false);
  const result = JSON.parse(exec(clone, 'learning', 'prepare'));
  assert.equal(result.coverage.selectedRuns, 1);
  const snapshot = JSON.parse(readFileSync(result.path, 'utf8'));
  assert.equal(snapshot.runs[0].summary, 'Fixed fixture request');
  assert.equal(snapshot.runs[0].provenance, 'project-reported');
  assert.equal(existsSync(join(temp, 'clone-local', 'reports')), false);
  assert.equal(existsSync(join(temp, 'clone-local', 'learning', 'activation')), false);
  assert.equal(JSON.parse(exec(clone, 'storage', 'status')).total, 1);
});

test('learning artifact export is explicit and verifies original hash; approval is only audit metadata', t => {
  const { project, storage } = fixture(t); storage.init();
  const pid = 'a'.repeat(64), baseline = 'b'.repeat(40);
  const payload = { schemaVersion: 1, stage: 'decision', identity: { proposalId: pid, baselineCommit: baseline },
    data: { decision: 'APPROVED', recordedAt: '2026-01-01T00:00:00Z' } };
  const path = 'learning/activation/' + pid + '-' + baseline + '-decision.json';
  project.store.mkdir('learning/activation');
  project.store.writeOnce(path, json({ ...payload, eventId: digest(JSON.stringify(payload)) }));
  const entries = prepareExport(project, { artifact: path });
  assert.equal(entries[0].entry.kind, 'activation');
  assert.equal(entries[0].entry.record.decision, 'APPROVED');
  assert.equal(Object.hasOwn(entries[0].entry.record, 'data'), false);
  storage.write(entries);
  assert.equal(storage.validate().counts.activation, 1);
  assert.throws(() => prepareExport(project, { artifact: '../../.env' }), /Unsupported/);
  project.store.write(path, json({ ...payload, eventId: 'c'.repeat(64) }));
  assert.throws(() => prepareExport(project, { artifact: path }), /integrity/);
});
