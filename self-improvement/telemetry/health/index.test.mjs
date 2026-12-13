import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeSession, telemetryHealth, summarizeReports } from './index.mjs';
import { version } from '../../version.mjs';
import { ProjectStorage } from '../../storage/project-storage.mjs';
import { createRecord } from '../../storage/project-records.mjs';

const sid = '11111111-1111-4111-8111-111111111111';
const cli = fileURLToPath(new URL('../../../bin/ai-context.mjs', import.meta.url));
const line = value => JSON.stringify(value) + '\n';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ai-context-health-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessions = join(root, 'codex');
  const projects = join(root, 'claude');
  mkdirSync(sessions);
  mkdirSync(join(projects, 'fixture'), { recursive: true });
  const config = { projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: join(root, 'uncreated-state') } },
    telemetry: { codex: { sessionsPath: sessions }, claude: { projectsPath: projects } } };
  return { root, config, sessions, projects };
}
const codexEnv = { CODEX_SESSION_ID: sid };
const claudeEnv = { CLAUDE_CODE_SESSION_ID: sid };
const model = value => line({ type: 'turn_context', payload: { model: value } });
const token = line({ type: 'token_usage_record', payload: {
  session_id: sid, thread_id: sid, root_turn_id: 'turn', response_id: 'response',
  usage: { input_tokens: 10, cached_input_tokens: 1, output_tokens: 2, reasoning_output_tokens: 0, total_tokens: 12 },
} });
const codexFile = f => join(f.sessions, 'rollout-' + sid + '.jsonl');
const claudeFile = f => join(f.projects, 'fixture', sid + '.jsonl');

test('manual, missing, ambiguous and disabled modes are not ready without reading traces', t => {
  const f = fixture(t);
  assert.equal(probeSession(f, { env: {} }).reason, 'session-not-detected');
  assert.equal(probeSession(f, { mode: 'codex', env: {} }).reason, 'session-not-detected');
  assert.equal(probeSession(f, { mode: 'manual', env: codexEnv }).reason, 'manual-mode');
  assert.equal(probeSession(f, { env: { ...codexEnv, ...claudeEnv } }).reason, 'ambiguous-session');
  assert.equal(probeSession({ ...f, config: { ...f.config, telemetry: { enabled: false } } },
    { env: codexEnv }).reason, 'configured-off');
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'trace-missing');
  assert.equal(existsSync(f.config.storage.local.path), false);
});

test('Codex probe observes model and deduplicated root events without leaking trace data or claiming trial integrity', t => {
  const f = fixture(t);
  writeFileSync(codexFile(f), model('model-x') + token + token +
    line({ type: 'response_item', payload: { type: 'function_call', arguments: 'do-not-print-this' } }));
  const result = telemetryHealth(f, { env: codexEnv, model: 'model-x' });
  assert.equal(result.session.status, 'READY');
  assert.deepEqual(result.session.model, { status: 'observed', value: 'model-x', matchesExpected: true });
  assert.deepEqual(result.session.rootTokenEvents, { status: 'observed', count: 1 });
  assert.equal(result.session.boundary, 'available');
  assert.equal(result.session.taskIntegrity, 'not-verified');
  assert.equal(result.session.subagentAttribution, 'not-verified');
  assert.equal(result.history.status, 'UNAVAILABLE');
  assert.equal(result.monitoring.status, 'NOT_ASSESSED');
  const serialized = JSON.stringify(result);
  for (const secret of [sid, f.root, 'do-not-print-this', 'response']) { assert.ok(!serialized.includes(secret)); }
  assert.equal(probeSession(f, { env: codexEnv, model: 'other-model' }).reason, 'model-mismatch');
  assert.equal(existsSync(f.config.storage.local.path), false);
});

test('missing tokens alone are diagnostic, mixed and invalid models or corrupt tokens fail closed', t => {
  const f = fixture(t);
  const path = codexFile(f);
  writeFileSync(path, '');
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'empty-trace');
  writeFileSync(path, token);
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'model-missing');
  writeFileSync(path, model('model-x'));
  const ready = probeSession(f, { env: codexEnv });
  assert.equal(ready.status, 'READY');
  assert.equal(ready.rootTokenEvents.status, 'not-observed');
  writeFileSync(path, model('model-x') + model('model-y'));
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'model-mixed');
  writeFileSync(path, model('invalid model secret'));
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'model-invalid');
  writeFileSync(path, model('model-x') + line({ type: 'token_usage_record', payload: {
    session_id: sid, thread_id: sid, root_turn_id: 'turn', response_id: 'bad', usage: {},
  } }));
  assert.equal(probeSession(f, { env: codexEnv }).reason, 'invalid-token-events');
});

test('Claude probe uses real root model records, excluding synthetic, unrelated and sidechain data', t => {
  const f = fixture(t);
  const msg = (id, model, sessionId = sid, isSidechain = false) => line({
    type: 'assistant', sessionId, isSidechain, message: { id, model, usage: { input_tokens: 2, output_tokens: 3 } },
  });
  writeFileSync(claudeFile(f), msg('one', 'model-y') + msg('one', 'model-y') +
    msg('two', 'child-model', sid, true) + msg('three', 'other-model', 'other') + msg('four', '<synthetic>'));
  const result = probeSession(f, { env: claudeEnv, model: 'model-y' });
  assert.equal(result.mode, 'claude');
  assert.equal(result.status, 'READY');
  assert.equal(result.model.value, 'model-y');
  assert.equal(result.rootTokenEvents.count, 1);
});

test('history coverage distinguishes unknown values and deduplicates potential same-version cohorts', () => {
  const report = (issue, overrides = {}) => ({ kind: 'report', record: {
    issue, source: 'interactive-session', telemetry: { status: 'observed', reason: null },
    usage: { total_tokens: 12 }, configuration: { model: 'model-x', aiContextVersion: version },
    task: { category: 'feature', complexity: 'small' }, ...overrides,
  } });
  const records = new Map([
    ['a', report('task-a')], ['retry', report('task-a')], ['b', report('task-b')],
    ['manual', report('task-c', { source: 'manual', telemetry: { status: 'unavailable', reason: 'manual-mode' },
      usage: null, configuration: { model: null } })],
    ['old', report('task-d', { configuration: { model: 'model-x', aiContextVersion: '0.5.0' } })],
    ['failure', report('task-e', { telemetry: { status: 'unavailable', reason: 'scan-limit' },
      usage: null, configuration: { model: null } })],
    ['proposal', { kind: 'proposal', record: {} }],
  ]);
  const result = summarizeReports(records, 'model-x');
  assert.equal(result.reports, 6);
  assert.equal(result.bySource.manual, 1);
  assert.equal(result.byReason['scan-limit'], 1);
  assert.equal(result.knownUsage, 4);
  assert.equal(result.knownModel, 4);
  assert.equal(result.observedTelemetry, 4);
  assert.equal(result.currentVersionModelReports, 3);
  assert.equal(result.largestCurrentVersionCohortDistinctTasks, 2);
  assert.equal(summarizeReports(records, 'other').currentVersionModelReports, 0);
});

test('CLI health is read-only and require-ready fails only on session readiness', t => {
  const f = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(f.root, 'ai-context.config.json'), line(f.config));
  const run = (env, ...args) => spawnSync(process.execPath, [cli, 'telemetry', 'health', ...args], {
    cwd: f.root, env: { ...process.env, CODEX_SESSION_ID: '', CODEX_THREAD_ID: '', CLAUDE_CODE_SESSION_ID: '', ...env },
    encoding: 'utf8',
  });
  const manual = run({});
  assert.equal(manual.status, 0, manual.stderr);
  assert.equal(JSON.parse(manual.stdout).session.status, 'NOT_READY');
  const unavailable = run({}, '--require-ready');
  assert.equal(unavailable.status, 1);
  assert.equal(JSON.parse(unavailable.stdout).session.status, 'NOT_READY');
  writeFileSync(codexFile(f), model('model-x') + token);
  const ready = run(codexEnv, '--model=model-x', '--require-ready');
  assert.equal(ready.status, 0, ready.stderr);
  assert.equal(JSON.parse(ready.stdout).session.status, 'READY');
  assert.equal(run(codexEnv, '--base=main').status, 1);
  assert.equal(run(codexEnv, '--mode=manual', '--mode=codex').status, 1);
  assert.equal(existsSync(f.config.storage.local.path), false);
  assert.equal(existsSync(join(f.root, '.ai-context')), false);
});

test('historical health reads only committed evidence from configured or explicit base', t => {
  const f = fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  f.config.storage.project = { enabled: true, acknowledgeGitHistory: true };
  f.config.selfImprovement = { triggers: { enabled: true, baseRef: 'refs/heads/main' } };
  writeFileSync(join(f.root, 'ai-context.config.json'), line(f.config));
  const storage = new ProjectStorage(f);
  storage.init();
  const report = id => createRecord('fixture', 'report', {
    schemaVersion: 2, issue: 'task-sample', runId: id, summary: 'Reviewed fixture evidence',
    status: 'completed', recordedAt: '2026-01-02T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z', source: 'manual',
    task: { category: 'maintenance', complexity: 'small',
      acceptanceCriteria: [{ id: 'check', description: 'Fixture check passes' }] },
    configuration: { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: version },
    usage: null, usageByRole: { root: null, subagents: null },
    telemetry: { status: 'unavailable', reason: 'manual-mode' },
    outcome: { verificationStatus: 'passed', criteria: [{ id: 'check', status: 'passed', source: 'test',
      evidence: 'Fixture check passed' }], criteriaMet: 1, criteriaTotal: 1, revisionCount: 0,
      humanInterventions: null, unresolvedFindings: 0 },
    delegations: [], findings: [], checks: [], decisions: [],
  });
  storage.write([report(sid)]);
  git('add', '.'); git('commit', '-qm', 'Committed evidence');
  const base = git('rev-parse', 'HEAD');
  storage.write([report('22222222-2222-4222-8222-222222222222')]);
  const statusBefore = git('status', '--porcelain', '--untracked-files=all');
  const result = telemetryHealth(f, { env: {} });
  assert.equal(result.history.status, 'AVAILABLE');
  assert.equal(result.history.baseCommit, base);
  assert.equal(result.history.reports, 1, 'uncommitted reports do not count');
  assert.equal(result.history.knownUsage, 0);
  assert.equal(result.history.byReason['manual-mode'], 1);
  assert.deepEqual(telemetryHealth(f, { env: {}, base }).history, result.history);
  assert.equal(telemetryHealth(f, { env: {}, base: 'f'.repeat(40) }).history.status, 'UNAVAILABLE');
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), statusBefore);
  assert.equal(existsSync(f.config.storage.local.path), false);
});
