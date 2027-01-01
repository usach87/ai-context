import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { LocalStorage } from '../storage/index.mjs';
import { openProject, validateConfig } from '../config.mjs';
import { version } from '../version.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-context-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('packed npm package installs, initializes safely, records local tasks, isolates two consumers', { timeout: 60000 }, t => {
  const dir = temp(t);
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, npm_config_cache: join(dir, 'cache'), npm_config_offline: 'true' };
  delete env.CODEX_SESSION_ID; delete env.CODEX_THREAD_ID; delete env.CLAUDE_CODE_SESSION_ID;
  const exec = (command, args, cwd) => execFileSync(command, args, { cwd, env,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const packed = JSON.parse(exec('npm', ['pack', '--json', '--pack-destination', dir], root))[0];
  const tarball = join(dir, packed.filename);
  assert.ok(packed.files.some(file => file.path === 'bin/ai-context.mjs'));
  assert.ok(packed.files.some(file => file.path === 'self-improvement/README.md'));
  assert.ok(packed.files.some(file => file.path === 'self-improvement/README.ru.md'));
  for (const path of ['self-improvement/remote/index.mjs','self-improvement/remote/README.md',
    'self-improvement/remote/README.ru.md','examples/project-storage/ai-context-report.yml',
    'self-improvement/telemetry/provider/index.mjs','self-improvement/telemetry/claude.mjs','self-improvement/telemetry/stream.mjs','self-improvement/telemetry/README.md','self-improvement/telemetry/README.ru.md']) {
    assert.ok(packed.files.some(file => file.path === path), path);
  }
  for (const path of ['self-improvement/storage/project-storage.mjs', 'self-improvement/storage/project-records.mjs',
    'self-improvement/skills/task-reporting/SKILL.md', 'self-improvement/storage/README.ru.md',
    'self-improvement/lifecycle/manager/index.mjs', 'self-improvement/lifecycle/index.mjs', 'self-improvement/lifecycle/README.ru.md',
    'self-improvement/triggers/engine/index.mjs', 'self-improvement/triggers/base.mjs', 'self-improvement/triggers/policy.mjs',
    'self-improvement/triggers/index.mjs', 'self-improvement/triggers/README.ru.md',
    'self-improvement/feedback/project/index.mjs', 'self-improvement/feedback/code-evidence.mjs',
    'self-improvement/feedback/README.md', 'self-improvement/feedback/README.ru.md',
    'self-improvement/activation/candidate.mjs', 'self-improvement/activation/README.md',
    'self-improvement/activation/README.ru.md', 'self-improvement/evaluation/integrity.mjs',
    'self-improvement/evaluation/README.md', 'self-improvement/evaluation/README.ru.md',
    'self-improvement/learning/portable.mjs', 'self-improvement/learning/README.md', 'self-improvement/learning/README.ru.md',
    'self-improvement/monitoring/shared.mjs', 'self-improvement/monitoring/README.md', 'self-improvement/monitoring/README.ru.md']) {
    assert.ok(packed.files.some(file => file.path === path), path);
  }
  assert.ok(packed.files.every(file => !/storage\/(?:github|sync|remote-config)\.mjs$/.test(file.path)));
  assert.ok(packed.files.every(file => !/\.test\.mjs$|\/reports\/|\/events\/|\.jsonl$|\.env|\.project\.json/.test(file.path)));
  const projects = ['one', 'two'].map(name => {
    const cwd = join(dir, name);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name, version: '1.0.0', private: true }));
    exec('npm', ['install', '--save-dev', '--ignore-scripts', '--no-audit', '--no-fund', tarball], cwd);
    assert.ok(!existsSync(join(cwd, 'ai-context.config.json')), 'no postinstall side effects');
    writeFileSync(join(cwd, 'AGENTS.md'), 'User rules\n');
    mkdirSync(join(cwd, '.agents', 'skills', 'learning-reviewer'), { recursive: true });
    const skill = join(cwd, '.agents', 'skills', 'learning-reviewer', 'SKILL.md');
    writeFileSync(skill, 'User-owned skill\n');
    writeFileSync(join(cwd, '.gitignore'), 'custom/\n');
    mkdirSync(join(cwd, 'nested'));
    const cli = (...args) => exec('npx', ['--no-install', 'ai-context', ...args], join(cwd, 'nested'));
    const init = JSON.parse(cli('init'));
    const config = readFileSync(join(cwd, 'ai-context.config.json'), 'utf8');
    const ignore = readFileSync(join(cwd, '.gitignore'), 'utf8');
    const again = JSON.parse(cli('init'));
    assert.equal(again.storage, init.storage);
    assert.equal(config, readFileSync(join(cwd, 'ai-context.config.json'), 'utf8'));
    assert.equal(ignore, readFileSync(join(cwd, '.gitignore'), 'utf8'));
    assert.ok(ignore.startsWith('custom/\n'));
    assert.equal(readFileSync(skill, 'utf8'), 'User-owned skill\n');
    assert.equal(readFileSync(join(cwd, 'AGENTS.md'), 'utf8'), 'User rules\n');
    assert.match(readFileSync(join(cwd, '.agents/skills/learning-agent/SKILL.md'), 'utf8'), /Shared skill/);
    assert.match(cli('skill', 'learning-agent'), /PROPOSED/);
    assert.equal(cli('--version'), version);
    return { cwd, cli, init };
  });
  assert.notEqual(projects[0].init.storage, projects[1].init.storage);
  const a = projects[0], b = projects[1];
  writeFileSync(join(a.cwd, 'task.json'), JSON.stringify({ category: 'fixture', complexity: 'small',
    acceptanceCriteria: [{ id: 'check', description: 'Check the fixture' }] }));
  writeFileSync(join(a.cwd, 'details.json'), JSON.stringify({ outcome: { criteria: [
    { id: 'check', status: 'passed', source: 'test', evidence: 'Synthetic unit test' },
  ] } }));
  a.cli('report', 'start', '--task-id=sample', '--task=task.json');
  a.cli('report', 'finish', '--task-id=sample', '--summary=Fixture', '--details=details.json');
  const reports = join(a.init.storage, 'reports');
  const report = json(join(reports, readdirSync(reports)[0]));
  assert.equal(report.githubIssue, null);
  assert.equal(report.taskId, 'sample');
  assert.equal(report.configuration.aiContextVersion, version);
  assert.equal(report.usage, null);
  assert.equal(report.outcome.verificationStatus, 'passed');
  writeFileSync(join(a.cwd, 'event.json'), JSON.stringify({ type: 'user-feedback', source: 'user',
    status: 'accepted', note: 'Synthetic acceptance', reference: 'fixture' }));
  a.cli('feedback', 'record', '--task-id=sample', '--run-id=' + report.runId, '--event=event.json');
  assert.equal(JSON.parse(a.cli('feedback', 'list', '--task-id=sample', '--run-id=' + report.runId)).length, 1);
  assert.equal(JSON.parse(a.cli('learning', 'prepare')).coverage.selectedRuns, 1);
  assert.equal(JSON.parse(b.cli('learning', 'prepare')).coverage.selectedRuns, 0);
  assert.throws(() => b.cli('feedback', 'list', '--task-id=sample', '--run-id=' + report.runId), /No immutable report/);
  const colliding = json(join(a.cwd, 'ai-context.config.json'));
  writeFileSync(join(b.cwd, 'ai-context.config.json'), JSON.stringify(colliding));
  assert.throws(() => b.cli('learning', 'prepare'), /Immutable artifact conflict/);
  const managed = JSON.parse(a.cli('task', 'start', '--task-id=managed'));
  const id = '--run-id=' + managed.runId;
  assert.equal(JSON.parse(a.cli('task', 'context', id)).mode, 'manual');
  assert.equal(JSON.parse(a.cli('task', 'finish', id, '--summary=Managed fixture')).state, 'FINALIZED');
  assert.equal(JSON.parse(a.cli('task', 'resume', id)).next, 'done');
});

test('rejects project-contained storage, same projectId across roots, unsafe keys and symlink traversal', t => {
  const dir = temp(t);
  const a = join(dir, 'a'), b = join(dir, 'b');
  mkdirSync(a); mkdirSync(b);
  const config = { projectId: 'same', modules: { selfImprovement: true },
    storage: { local: { path: '../state' } } };
  const write = (cwd, data) => writeFileSync(join(cwd, 'ai-context.config.json'), JSON.stringify(data));
  write(a, config); write(b, config);
  const { store } = openProject(a);
  assert.throws(() => openProject(b), /Immutable artifact conflict/);
  write(b, { ...config, storage: { local: { path: '../state/nested' } } });
  assert.throws(() => openProject(b), /cannot nest/);
  execFileSync('git', ['init', '-q'], { cwd: a });
  assert.equal(openProject(a).store.path(), store.path());
  write(b, { ...config, storage: { local: { path: './state' } } });
  assert.throws(() => openProject(b), /outside the project/);
  assert.throws(() => store.path('../secret'), /Unsafe storage key/);
  symlinkSync(b, join(store.path(), 'escape'), 'dir');
  assert.throws(() => store.path('escape/file'), /Symlink/);
  store.writeOnce('one.json', 'one');
  store.writeOnce('one.json', 'one');
  assert.throws(() => store.writeOnce('one.json', 'two'), /Immutable artifact conflict/);
  assert.equal(store.read('one.json'), 'one');
  assert.throws(() => validateConfig({ ...config, projectId: 123 }), /Invalid/);
});

test('conditional jobs need a separate required gate job', () => {
  const check = extra => validateConfig({ projectId: 'same', modules: { selfImprovement: true },
    storage: { local: { path: '../state' } }, github: { repository: 'example/project', baseBranch: 'main',
      workflow: '.github/workflows/ci.yml', requiredJobs: ['code', 'browser', 'gate'], ...extra } });
  assert.doesNotThrow(() => check({}));
  assert.doesNotThrow(() => check({ conditionalJobs: ['browser'], gateJob: 'gate' }));
  for (const extra of [
    { conditionalJobs: ['browser'] },
    { gateJob: 'gate' },
    { conditionalJobs: [], gateJob: 'gate' },
    { conditionalJobs: 'browser', gateJob: 'gate' },
    { conditionalJobs: ['browser', 'browser'], gateJob: 'gate' },
    { conditionalJobs: ['docs'], gateJob: 'gate' },
    { conditionalJobs: ['browser'], gateJob: 'other' },
    { conditionalJobs: ['browser', 'gate'], gateJob: 'gate' },
  ]) { assert.throws(() => check(extra), /conditionalJobs/, JSON.stringify(extra)); }
});
test('a configured inactive module creates no skill loaders or storage', t => {
  const cwd = temp(t);
  writeFileSync(join(cwd, 'ai-context.config.json'), JSON.stringify({
    projectId: 'disabled', modules: { selfImprovement: false }, storage: { local: { path: '/unused' } },
  }));
  const cli = fileURLToPath(new URL('../../bin/ai-context.mjs', import.meta.url));
  const result = JSON.parse(execFileSync(process.execPath, [cli, 'init'], { cwd, encoding: 'utf8' }));
  assert.match(result.message, /disabled/);
  assert.ok(!existsSync(join(cwd, '.agents')));
  assert.throws(() => openProject(cwd), /disabled/);
});

test('GitHub feedback schema patterns are not tied to one repository', () => {
  const schema = json(join(root, 'self-improvement/feedback/schema.json'));
  let count = 0;
  function walk(value) {
    if (!value || typeof value !== 'object') { return; }
    if (value.properties?.repository && value.properties?.url) {
      assert.ok(new RegExp(value.properties.repository.pattern).test('other-owner/other-project'));
      assert.ok(new RegExp(value.properties.url.pattern).test('https://github.com/other-owner/other-project/pull/42'));
      count++;
    }
    Object.values(value).forEach(walk);
  }
  walk(schema);
  assert.equal(count, 3);
});
