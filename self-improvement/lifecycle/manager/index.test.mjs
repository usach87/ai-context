import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LifecycleManager } from './index.mjs';
import { openProject } from '../../config.mjs';
import { ProjectStorage } from '../../storage/project-storage.mjs';
import { appendFeedback, manualEvent } from '../../feedback/index.mjs';
import { version } from '../../version.mjs';

const cli = fileURLToPath(new URL('../../../bin/ai-context.mjs', import.meta.url));
const json = value => JSON.stringify(value) + '\n';
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const cmd = (root, ...args) => execFileSync(process.execPath, [cli, ...args], { cwd: root,
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const startInput = { issue: 'task-example', mode: 'manual',
  task: { category: 'maintenance', complexity: 'small',
    acceptanceCriteria: [{ id: 'check', description: 'Regression test passes' }] } };
const finishInput = { summary: 'Fixed duplicate requests',
  details: { outcome: { criteria: [{ id: 'check', status: 'passed', source: 'test',
    evidence: 'Regression test passed' }], revisionCount: 1 } } };
function fixture(t, { shared = true } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'ai-context-lifecycle-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  const config = { projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: join(temp, 'state') },
      ...(shared ? { project: { enabled: true, acknowledgeGitHistory: true } } : {}) },
    telemetry: { codex: { sessionsPath: join(temp, 'sessions') } } };
  writeFileSync(join(root, 'ai-context.config.json'), json(config));
  cmd(root, 'init');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'Fixture baseline');
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-qb', 'task-branch');
  const project = openProject(root);
  const manager = new LifecycleManager(project);
  return { temp, root, config, project, manager, base };
}
const read = (project, key) => JSON.parse(project.store.read(key));
const archive = (issue, id) => 'reports/issue-' + issue + '-run-' + id + '.json';

test('managed task CLI runs the per-PR lifecycle with exact run/preview identity', t => {
  const { root, project, base } = fixture(t);
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /task-reporting/);
  assert.match(cmd(root, 'skill', 'task-reporting'), /task start/);
  const start = JSON.parse(cmd(root, 'task', 'start', '--task-id=example', '--mode=manual'));
  const id = '--run-id=' + start.runId;
  assert.equal(start.state, 'RUNNING');
  assert.equal(JSON.parse(cmd(root, 'task', 'status')).runs.length, 1);
  const context = JSON.parse(cmd(root, 'task', 'context', id));
  assert.equal(context.configuration.baseCommit, base);
  assert.equal(context.configuration.aiContextVersion, version);
  assert.deepEqual(context.task.acceptanceCriteria, []);
  assert.throws(() => cmd(root, 'task', 'finish', '--summary=Missing run'), /run-id/);
  assert.throws(() => cmd(root, 'task', 'export', id, '--preview=' + 'a'.repeat(64)), /preview/);
  assert.throws(() => cmd(root, 'report', 'finish', '--task-id=example', '--mode=manual', '--summary=Bypass'), /Lifecycle Manager/);
  const finish = JSON.parse(cmd(root, 'task', 'finish', id, '--summary=Fixed fixture request'));
  assert.equal(finish.state, 'FINALIZED');
  const report = read(project, archive('task-example', start.runId));
  assert.equal(report.usage, null);
  assert.equal(report.configuration.aiContextVersion, version);
  assert.equal(report.outcome.verificationStatus, 'unverified');
  const retry = JSON.parse(cmd(root, 'task', 'finish', id, '--summary=Do not overwrite'));
  assert.equal(retry.alreadyFinalized, true);
  assert.equal(read(project, archive('task-example', start.runId)).summary, 'Fixed fixture request');
  const preview = JSON.parse(cmd(root, 'task', 'preview', id));
  assert.equal(preview.state, 'PREVIEWED'); assert.equal(preview.artifacts.length, 1);
  assert.equal(existsSync(join(root, '.ai-context/reports')), false);
  assert.throws(() => cmd(root, 'task', 'export', id, '--preview=' + 'b'.repeat(64)), /preview/);
  const exported = JSON.parse(cmd(root, 'task', 'export', id, '--preview=' + preview.previewId));
  assert.equal(exported.state, 'EXPORTED');
  const again = JSON.parse(cmd(root, 'task', 'export', id, '--preview=' + preview.previewId));
  assert.deepEqual(again.paths, exported.paths);
  const validated = JSON.parse(cmd(root, 'task', 'validate', id, '--base=' + base));
  assert.equal(validated.state, 'VALIDATED'); assert.equal(validated.validation.newReports, 1);
  assert.equal(JSON.parse(cmd(root, 'task', 'resume', id)).next, 'done');
  assert.equal(project.store.read('usage.jsonl').trim().split('\n').length, 1);
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents);
  assert.equal(git(root, 'rev-parse', 'HEAD'), base, 'no commits created');
  assert.equal(git(root, 'diff', '--cached', '--name-only'), '', 'nothing staged');
  assert.match(git(root, 'status', '--porcelain', '--untracked-files=all'), /\.ai-context\/reports\/run-/);
});

test('local-only completion and cancelled/failed execution are not success claims', t => {
  const { manager, project, root } = fixture(t, { shared: false });
  const a = manager.start(startInput);
  const finished = manager.finish(a.runId, { ...finishInput, status: 'failed',
    details: { outcome: { criteria: [{ id: 'check', status: 'failed', source: 'test', evidence: 'Regression failed' }] } } });
  assert.equal(finished.state, 'FINALIZED'); assert.equal(finished.executionStatus, 'failed');
  assert.equal(finished.verificationStatus, 'failed');
  assert.equal(manager.resume(a.runId).next, 'done');
  assert.throws(() => manager.preview(a.runId), /disabled/);
  const b = manager.start(startInput);
  assert.notEqual(a.runId, b.runId);
  assert.equal(manager.finish(b.runId, { summary: 'Cancelled by owner', status: 'cancelled' }).executionStatus, 'cancelled');
  assert.equal(read(project, archive('task-example', b.runId)).usage, null);
  assert.equal(existsSync(join(root, '.ai-context')), false);
});

test('feedback changes after preview invalidate export and task validation', t => {
  const { manager, project, base } = fixture(t);
  const { runId } = manager.start(startInput);
  manager.finish(runId, finishInput);
  const first = manager.preview(runId);
  appendFeedback(project.store, 'task-example', runId, [manualEvent('task-example', runId, {
    type: 'user-feedback', source: 'user', status: 'accepted', note: 'Fixture acceptance', reference: 'review note',
  })]);
  assert.throws(() => manager.export(runId, first.previewId), /content changed/);
  const second = manager.preview(runId);
  assert.notEqual(second.previewId, first.previewId);
  assert.equal(second.artifacts.length, 2);
  manager.export(runId, second.previewId);
  manager.validate(runId, base);
  appendFeedback(project.store, 'task-example', runId, [manualEvent('task-example', runId, {
    type: 'review-finding', source: 'agent', status: 'reported', note: 'Additional observation', reference: 'review note',
  })]);
  assert.throws(() => manager.validate(runId, base), /content changed/);
  const third = manager.preview(runId);
  manager.export(runId, third.previewId);
  assert.equal(manager.validate(runId, base).validation.newReports, 1);
});

test('unsafe export, invalid criteria and unrelated PR reports fail closed', t => {
  const { manager, project, base, root } = fixture(t);
  const a = manager.start(startInput);
  assert.throws(() => manager.finish(a.runId, { ...finishInput, details: { outcome: {
    criteria: [{ id: 'not-a-criterion', status: 'passed', source: 'test', evidence: 'Claim' }],
  } } }), /Unknown/);
  assert.equal(manager.status(a.runId).state, 'RUNNING');
  manager.finish(a.runId, { summary: 'ghp_' + 'X'.repeat(30) });
  assert.throws(() => manager.preview(a.runId), /Potential secret/);
  assert.equal(manager.status(a.runId).state, 'FINALIZED');
  assert.equal(new ProjectStorage(project).validate().total, 0);
  const b = manager.start({ ...startInput, issue: 'task-safe' });
  manager.finish(b.runId, finishInput);
  manager.export(b.runId, manager.preview(b.runId).previewId);
  assert.equal(manager.validate(b.runId, base).state, 'VALIDATED');
  git(root, 'add', '.ai-context'); git(root, 'commit', '-qm', 'First exported run');
  const mergedBase = git(root, 'rev-parse', 'HEAD');
  const c = manager.start({ ...startInput, issue: 'task-another' });
  manager.finish(c.runId, finishInput);
  manager.export(c.runId, manager.preview(c.runId).previewId);
  assert.throws(() => manager.validate(b.runId, mergedBase), /This run has no new report/);
  assert.equal(manager.validate(c.runId, mergedBase).state, 'VALIDATED');
});

test('parallel runs are explicit; same task/session, branch and worktree conflicts are rejected', t => {
  const { manager, project, root, temp } = fixture(t);
  const a = manager.start(startInput);
  const b = manager.start({ ...startInput, issue: 'task-other' });
  assert.notEqual(a.runId, b.runId);
  assert.throws(() => manager.start(startInput), /already active/);
  assert.equal(manager.status().runs.length, 2);
  const other = join(temp, 'worktree');
  git(root, 'worktree', 'add', '-qb', 'another-branch', other, 'HEAD');
  const otherManager = new LifecycleManager(openProject(other));
  assert.throws(() => otherManager.finish(a.runId, finishInput), /another worktree or branch/);
  assert.equal(otherManager.status().runs.length, 0);
  const c = otherManager.start({ ...startInput, issue: 'task-third' });
  assert.equal(otherManager.finish(c.runId, finishInput).state, 'FINALIZED');
  git(root, 'checkout', '-qb', 'switched');
  assert.throws(() => manager.finish(a.runId, finishInput), /another worktree or branch/);
  assert.throws(() => new LifecycleManager(openProject(root)).finish(a.runId, finishInput), /another worktree or branch/);
  git(root, 'checkout', 'task-branch');
  const back = new LifecycleManager(openProject(root));
  assert.equal(back.finish(a.runId, finishInput).state, 'FINALIZED');
  assert.equal(back.finish(b.runId, finishInput).state, 'FINALIZED');
  assert.equal(project.store.list('reports').length, 3);
});

test('start intent recovers after marker creation interrupted the state write', t => {
  const { manager, project } = fixture(t);
  const original = project.store.write.bind(project.store);
  project.store.write = (key, content) => {
    if (key.startsWith('lifecycle/runs/') && JSON.parse(content).state === 'RUNNING') { throw Error('simulated interruption'); }
    original(key, content);
  };
  assert.throws(() => manager.start(startInput), /simulated interruption/);
  const [run] = manager.status().runs;
  assert.equal(run.state, 'STARTING');
  assert.throws(() => manager.start(startInput), /already active/);
  project.store.write = original;
  const marker = read(project, 'issue-task-example-active.json');
  const resumed = manager.resume(run.runId);
  assert.equal(resumed.state, 'RUNNING'); assert.equal(resumed.startedAt, marker.startedAt);
  assert.equal(manager.finish(run.runId, finishInput).state, 'FINALIZED');
});

test('finish intent survives partial archive writes, usage and lifecycle state failures', t => {
  const { manager, project } = fixture(t);
  const { runId } = manager.start(startInput);
  const original = project.store.writeOnce.bind(project.store);
  project.store.writeOnce = (key, content) => {
    if (key.startsWith('reports/')) { throw Error('simulated archive interruption'); }
    original(key, content);
  };
  assert.throws(() => manager.finish(runId, finishInput), /simulated archive interruption/);
  const pendingKey = 'lifecycle/finish/' + runId + '.json';
  const pending = read(project, pendingKey);
  assert.equal(pending.report.summary, finishInput.summary);
  project.store.write(pendingKey, json({ ...pending, report: { ...pending.report, summary: 'Modified intent' } }));
  assert.throws(() => manager.resume(runId), /integrity mismatch/);
  project.store.write(pendingKey, json(pending));
  assert.equal(manager.status(runId).state, 'RUNNING');
  assert.throws(() => manager.abandon(runId, 'Do not discard'), /finished evidence/);
  project.store.writeOnce = original;
  const origWrite = project.store.write.bind(project.store);
  project.store.write = (key, content) => {
    if (key.startsWith('lifecycle/runs/') && JSON.parse(content).state === 'FINALIZED') { throw Error('simulated state interruption'); }
    origWrite(key, content);
  };
  assert.throws(() => manager.resume(runId), /simulated state interruption/);
  assert.equal(project.store.exists('issue-task-example-active.json'), false);
  project.store.write = origWrite;
  assert.equal(manager.resume(runId).state, 'FINALIZED');
  assert.deepEqual(read(project, archive('task-example', runId)), pending.report);
  assert.equal(project.store.read('usage.jsonl').trim().split('\n').length, 1);
});

test('explicit abandon only removes its own unfinished marker and never creates fake evidence', t => {
  const { manager, project } = fixture(t);
  const a = manager.start(startInput);
  assert.throws(() => manager.abandon(a.runId, ''), /explicit reason/);
  const b = manager.abandon(a.runId, 'Session unavailable');
  assert.equal(b.state, 'ABANDONED');
  assert.equal(project.store.exists('issue-task-example-active.json'), false);
  assert.equal(project.store.exists(archive('task-example', a.runId)), false);
  const c = manager.start(startInput);
  assert.notEqual(c.runId, a.runId);
  assert.equal(manager.abandon(a.runId, 'Retry').state, 'ABANDONED');
  assert.equal(read(project, 'issue-task-example-active.json').runId, c.runId);
});

test('synthetic Codex telemetry is frozen before recovery and never attributed to a different session', t => {
  const { manager, project, config } = fixture(t);
  const sessions = config.telemetry.codex.sessionsPath;
  mkdirSync(sessions);
  const sid = '11111111-1111-4111-8111-111111111111';
  const child = '22222222-2222-4222-8222-222222222222';
  const other = '33333333-3333-4333-8333-333333333333';
  const originalEnv = process.env.CODEX_SESSION_ID;
  t.after(() => { if (originalEnv === undefined) delete process.env.CODEX_SESSION_ID; else process.env.CODEX_SESSION_ID = originalEnv; });
  process.env.CODEX_SESSION_ID = sid;
  const event = (thread, turn, response, tokens) => ({ type: 'token_usage_record', payload: {
    session_id: sid, thread_id: thread, root_turn_id: turn, response_id: response,
    usage: { input_tokens: tokens - 2, cached_input_tokens: 1, output_tokens: 2, reasoning_output_tokens: 1, total_tokens: tokens },
  } });
  const trace = join(sessions, 'rollout-' + sid + '.jsonl');
  writeFileSync(trace, json(event(sid, 'old', 'a', 10)));
  const { runId } = manager.start({ ...startInput, mode: 'codex' });
  assert.throws(() => manager.start({ ...startInput, mode: 'codex', issue: 'task-other' }), /session/);
  appendFileSync(trace, json(event(sid, 'new', 'b', 20)));
  writeFileSync(join(sessions, 'rollout-' + child + '.jsonl'), json(event(child, 'new', 'c', 30)) + json(event(child, 'new', 'c', 30)));
  process.env.CODEX_SESSION_ID = other;
  assert.throws(() => manager.finish(runId, finishInput), /another telemetry session/);
  process.env.CODEX_SESSION_ID = sid;
  const original = project.store.writeOnce.bind(project.store);
  project.store.writeOnce = (key, content) => {
    if (key.startsWith('events/')) { throw Error('simulated interruption'); }
    original(key, content);
  };
  assert.throws(() => manager.finish(runId, finishInput), /simulated interruption/);
  appendFileSync(trace, json(event(sid, 'later', 'd', 100)));
  project.store.writeOnce = original;
  process.env.CODEX_SESSION_ID = other;
  assert.equal(manager.resume(runId).state, 'FINALIZED');
  const report = read(project, archive('task-example', runId));
  assert.equal(report.usage.total_tokens, 50);
  assert.equal(report.usageByRole.root.total_tokens, 20);
  assert.equal(report.usageByRole.subagents.total_tokens, 30);
});

test('version/config mismatch and stale lock do not mutate a run', t => {
  const { manager, project } = fixture(t);
  const { runId } = manager.start(startInput);
  const key = 'lifecycle/runs/' + runId + '.json';
  const original = read(project, key);
  project.store.write(key, json({ ...original, aiContextVersion: '0.0.0' }));
  assert.throws(() => manager.finish(runId, finishInput), /package version/);
  project.store.write(key, json(original));
  project.store.create('reporting.lock', '');
  assert.throws(() => manager.finish(runId, finishInput), /Storage locked/);
  assert.equal(manager.status(runId).state, 'RUNNING');
  project.store.remove('reporting.lock');
  assert.equal(manager.finish(runId, finishInput).state, 'FINALIZED');
});

test('missing trace at start does not block quality reporting or count later tokens without a boundary', t => {
  const { manager, project, config, base } = fixture(t);
  const old = process.env.CODEX_SESSION_ID;
  t.after(() => { if (old === undefined) delete process.env.CODEX_SESSION_ID; else process.env.CODEX_SESSION_ID = old; });
  const sessionId = '44444444-4444-4444-8444-444444444444';
  process.env.CODEX_SESSION_ID = sessionId;
  const run = manager.start({ ...startInput, mode: 'codex' });
  assert.equal(run.state, 'RUNNING');
  assert.deepEqual(run.telemetry, { status: 'unavailable', reason: 'trace-missing' });
  mkdirSync(config.telemetry.codex.sessionsPath);
  const trace = join(config.telemetry.codex.sessionsPath, 'rollout-' + sessionId + '.jsonl');
  writeFileSync(trace, json({ type: 'token_usage_record', payload: {
    session_id: sessionId, thread_id: sessionId, root_turn_id: 'later', response_id: 'later',
    usage: { input_tokens: 18, cached_input_tokens: 0, output_tokens: 2, reasoning_output_tokens: 0, total_tokens: 20 },
  } }));
  const finish = manager.finish(run.runId, finishInput);
  assert.equal(finish.state, 'FINALIZED');
  const report = read(project, archive('task-example', run.runId));
  assert.equal(report.usage, null);
  assert.equal(report.outcome.verificationStatus, 'passed');
  assert.deepEqual(report.telemetry, { status: 'unavailable', reason: 'trace-missing' });
  const preview = manager.preview(run.runId);
  assert.deepEqual(preview.artifacts[0].record.telemetry, report.telemetry);
  manager.export(run.runId, preview.previewId);
  assert.equal(manager.validate(run.runId, base).state, 'VALIDATED');
});

test('malformed or rewritten trace does not discard engineering evidence', t => {
  const { manager, project, config } = fixture(t);
  const old = process.env.CODEX_SESSION_ID;
  t.after(() => { if (old === undefined) delete process.env.CODEX_SESSION_ID; else process.env.CODEX_SESSION_ID = old; });
  const sessionId = '55555555-5555-4555-8555-555555555555';
  process.env.CODEX_SESSION_ID = sessionId;
  mkdirSync(config.telemetry.codex.sessionsPath);
  const trace = join(config.telemetry.codex.sessionsPath, 'rollout-' + sessionId + '.jsonl');
  writeFileSync(trace, json({ type: 'session_meta', payload: { id: sessionId } }));
  const first = manager.start({ ...startInput, mode: 'codex' });
  // A complete but malformed token line is unreadable; a partial trailing line is still being
  // written and stays outside the streamed trace (covered in telemetry/stream.test.mjs).
  appendFileSync(trace, '{"type":"token_usage_record",broken\n');
  assert.equal(manager.finish(first.runId, finishInput).telemetry.reason, 'trace-unreadable');
  assert.equal(read(project, archive('task-example', first.runId)).usage, null);
  writeFileSync(trace, json({ type: 'session_meta', payload: { id: sessionId } }));
  const second = manager.start({ ...startInput, mode: 'codex' });
  writeFileSync(trace, json({ type: 'session_meta', payload: { id: 'rewritten' } }));
  assert.equal(manager.finish(second.runId, finishInput).telemetry.reason, 'trace-changed');
  assert.equal(read(project, archive('task-example', second.runId)).outcome.verificationStatus, 'passed');
});

test('auto mode without a session and explicitly disabled telemetry retain reports', t => {
  const { manager, project } = fixture(t);
  const old = { CODEX_SESSION_ID: process.env.CODEX_SESSION_ID, CODEX_THREAD_ID: process.env.CODEX_THREAD_ID };
  t.after(() => { for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  delete process.env.CODEX_SESSION_ID; delete process.env.CODEX_THREAD_ID;
  const first = manager.start({ issue: 'task-auto', task: startInput.task });
  assert.equal(first.mode, 'manual');
  assert.equal(manager.finish(first.runId, finishInput).telemetry.reason, 'manual-mode');
  project.config.telemetry.enabled = false;
  process.env.CODEX_SESSION_ID = '66666666-6666-4666-8666-666666666666';
  const second = manager.start({ issue: 'task-disabled', task: startInput.task });
  assert.equal(manager.finish(second.runId, finishInput).telemetry.status, 'disabled');
  const report = read(project, archive('task-disabled', second.runId));
  assert.equal(report.usage, null);
  assert.equal(report.outcome.verificationStatus, 'passed');
});

test('retry export accepts identical partially written artifacts without duplicating them', t => {
  const { manager, project, base } = fixture(t);
  const { runId } = manager.start(startInput);
  manager.finish(runId, finishInput);
  appendFeedback(project.store, 'task-example', runId, [manualEvent('task-example', runId, {
    type: 'review-finding', source: 'agent', status: 'reported', note: 'Check the duplicate call', reference: 'review',
  })]);
  const preview = manager.preview(runId);
  const storage = new ProjectStorage(project);
  const report = preview.artifacts.find(item => item.kind === 'report');
  const { path, ...entry } = report;
  const key = path.slice('.ai-context/'.length);
  storage.write([{ key, content: JSON.stringify(entry, null, 2) + '\n' }]);
  assert.equal(storage.validate().total, 1);
  assert.equal(manager.export(runId, preview.previewId).state, 'EXPORTED');
  assert.equal(storage.validate().total, 2);
  assert.equal(manager.validate(runId, base).state, 'VALIDATED');
});

test('managed intervention journal is idempotent and complete finish exports canonical events', t => {
  const { manager, project, base } = fixture(t);
  const { runId } = manager.start(startInput);
  const event = { eventId: 'a'.repeat(64), category: 'ci-failure' };
  const first = manager.intervention(runId, event);
  assert.deepEqual(manager.intervention(runId, event), first);
  assert.throws(() => manager.intervention(runId, { ...event, category: 'defect' }), /Conflicting/);
  const resumed = new LifecycleManager(project);
  resumed.finish(runId, { ...finishInput, details: { outcome: {
    ...finishInput.details.outcome, interventionTracking: { coverage: 'complete', events: [] },
  } } });
  const result = read(project, archive('task-example', runId));
  assert.equal(result.outcome.humanInterventions, 1);
  assert.deepEqual(result.outcome.interventionTracking, { coverage: 'complete', events: [event] });
  assert.throws(() => resumed.intervention(runId, event), /active task/);
  const preview = resumed.preview(runId);
  resumed.export(runId, preview.previewId);
  assert.equal(resumed.validate(runId, base).validation.newReports, 1);
});
test('local journal without explicit complete coverage preserves null', t => {
  const { manager, project, root, temp } = fixture(t, { shared: false });
  const { runId } = manager.start(startInput);
  const event = { eventId: 'b'.repeat(64), category: 'defect' };
  const path = join(temp, 'event.json');
  writeFileSync(path, json(event));
  const result = JSON.parse(cmd(root, 'task', 'intervention', '--run-id=' + runId, '--event=' + path));
  assert.deepEqual(result.events, [event]);
  manager.finish(runId, finishInput);
  const report = read(project, archive('task-example', runId));
  assert.equal(report.outcome.humanInterventions, null);
  assert.equal(report.outcome.interventionTracking.coverage, 'partial');
});

test('finish warns without failing when intervention tracking is missing or owner findings lack events', t => {
  const { manager, project } = fixture(t);
  const { runId } = manager.start(startInput);
  const result = manager.finish(runId, { ...finishInput, details: { ...finishInput.details,
    findings: [{ id: 'owner-redo', role: 'Owner', summary: 'Implemented approach replaced' },
      { id: 'agent-note', role: 'root', summary: 'Agent observation' }] } });
  assert.equal(result.state, 'FINALIZED');
  assert.deepEqual(result.warnings.map(item => item.code),
    ['intervention-tracking-missing', 'owner-finding-without-intervention']);
  assert.deepEqual(result.warnings[1].findingIds, ['owner-redo']);
  const report = read(project, archive('task-example', runId));
  assert.equal(report.warnings, undefined);
  assert.equal(report.outcome.humanInterventions, null);
});
test('finish has no intervention warnings when tracking is supplied or journaled', t => {
  const { manager } = fixture(t);
  const first = manager.start(startInput);
  const declared = manager.finish(first.runId, { ...finishInput, details: { outcome: {
    ...finishInput.details.outcome, interventionTracking: { coverage: 'partial', events: [] } } } });
  assert.equal(declared.warnings, undefined);
  const second = manager.start({ ...startInput, issue: 'task-other' });
  manager.intervention(second.runId, { eventId: 'c'.repeat(64), category: 'other-correction' });
  const journaled = manager.finish(second.runId, { ...finishInput, details: { ...finishInput.details,
    findings: [{ id: 'owner-redo', role: 'owner', summary: 'Implemented approach replaced' }] } });
  assert.equal(journaled.warnings, undefined);
});
