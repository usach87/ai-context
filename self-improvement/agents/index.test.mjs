import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { classifyAgentPath, committedInstructionsHash, workingInstructionsHash } from './index.mjs';
import { validateConfig } from '../config.mjs';
import { protectTarget, validateCandidate } from '../activation/candidate.mjs';
import { captureConfiguration } from '../reporting/report-v2/index.mjs';

function repo(t, files) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'example-agents-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'State');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  for (const [path, text] of Object.entries(files)) { write(path, text); }
  return { cwd, git, write, commit };
}

test('registry classifies instructions, roles, skills and settings at every level', () => {
  const expected = {
    'AGENTS.md': ['instruction', false], 'packages/app/AGENTS.override.md': ['instruction', false],
    'CLAUDE.md': ['instruction', false], 'packages/app/CLAUDE.local.md': ['instruction', false],
    '.claude/CLAUDE.md': ['instruction', false], '.claude/rules/web/style.md': ['instruction', false],
    '.agents/skills/build/SKILL.md': ['skill', false], '.agents/skills/build/scripts/run.mjs': ['skill', false],
    'packages/app/.agents/skills/build/SKILL.md': ['skill', false],
    '.claude/skills/build/reference.md': ['skill', false], '.claude/commands/deploy.md': ['skill', false],
    '.agents/skills/task-reporting/SKILL.md': ['skill', true], '.claude/skills/learning-agent/SKILL.md': ['skill', true],
    'packages/app/.agents/skills/learning-monitor/notes.md': ['skill', true],
    '.claude/commands/learning-agent.md': ['skill', true],
    '.codex/skills/build/SKILL.md': ['skill', true], '.codex/AGENTS.md': ['instruction', true],
    '.claude/agents/qa.md': ['role', true], '.codex/agents/qa.toml': ['role', true],
    '.codex/config.toml': ['settings', true], 'packages/app/.codex/config.toml': ['settings', true],
    '.claude/settings.json': ['settings', true], '.claude/hooks/check.sh': ['settings', true],
    '.mcp.json': ['settings', true],
    // Nested directories of different agents and other letter case.
    '.agents/x/.codex/config.toml': ['settings', true], '.agents/skills/build/.claude/settings.json': ['skill', true],
    '.agents/x/.codex/skills/build/SKILL.md': ['skill', true], '.claude/.codex/skills/build/SKILL.md': ['skill', true],
    'claude.md': ['instruction', false], '.CLAUDE/settings.json': ['settings', true],
    '.agents/skills/Learning-Agent/SKILL.md': ['skill', true], '.claude': ['instruction', true],
  };
  for (const [path, [type, isProtected]] of Object.entries(expected)) {
    assert.deepEqual(classifyAgentPath(path), { type, protected: isProtected }, path);
    const check = () => protectTarget(path, {});
    if (isProtected) { assert.throws(check, /Protected/, path); } else { assert.doesNotThrow(check, path); }
  }
  for (const path of ['README.md', 'docs/agent-roles.md', 'src/claude/index.ts', 'skills/build/SKILL.md', 'MY-AGENTS.md', '.agents/notes.md']) {
    assert.equal(classifyAgentPath(path), null, path);
  }
});

test('fingerprint covers every instruction, role and skill file; report and commit agree', t => {
  const files = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', '.claude/rules/style.md', '.claude/agents/qa.md',
    '.codex/agents/qa.toml', '.claude/skills/build/SKILL.md', '.agents/skills/build/SKILL.md', '.agents/skills/build/scripts/run.mjs'];
  const f = repo(t, Object.fromEntries([...files, '.claude/settings.json', 'src/index.ts'].map(path => [path, 'first\n'])));
  let previous = committedInstructionsHash(f.cwd, f.commit());
  assert.equal(workingInstructionsHash(f.cwd), previous);
  for (const path of files) {
    f.write(path, 'second\n');
    const dirty = captureConfiguration(f.cwd);
    assert.notEqual(dirty.instructionsHash, previous, path);
    assert.equal(dirty.instructionsHashVersion, 2);
    previous = committedInstructionsHash(f.cwd, f.commit());
    assert.equal(dirty.instructionsHash, previous, path);
  }
  f.write('.claude/settings.json', 'second\n');
  f.write('src/index.ts', 'second\n');
  assert.equal(committedInstructionsHash(f.cwd, f.commit()), previous);
});

test('linked instructions, non-ASCII and binary skill files keep report and commit fingerprints equal', t => {
  const f = repo(t, { 'AGENTS.md': 'Rules\n', '.agents/skills/build/SKILL.md': 'Skill\n', '.agents/skills/build/пример.md': 'Text\n' });
  f.write('.agents/skills/build/assets/icon.bin', Buffer.from([0, 255, 10, 13, 10, 0]));
  f.write('.agents/skills/build/empty.txt', '');
  symlinkSync('AGENTS.md', join(f.cwd, 'CLAUDE.md'));
  mkdirSync(join(f.cwd, '.claude'));
  symlinkSync('../.agents/skills', join(f.cwd, '.claude/skills'));
  const commit = f.commit();
  assert.equal(workingInstructionsHash(f.cwd), committedInstructionsHash(f.cwd, commit));
});

test('Git filters, submodules and deleted files do not break equality of a clean checkout', t => {
  const f = repo(t, { '.gitattributes': '*.sh text eol=crlf\n', 'AGENTS.md': 'Rules\n', '.agents/skills/build/run.sh': 'one\ntwo\n' });
  f.commit();
  rmSync(join(f.cwd, '.agents/skills/build/run.sh'));
  f.git('checkout', '--', '.agents/skills/build/run.sh');
  assert.match(readFileSync(join(f.cwd, '.agents/skills/build/run.sh'), 'utf8'), /\r\n/);
  assert.equal(f.git('status', '--porcelain'), '');
  const clean = committedInstructionsHash(f.cwd, f.git('rev-parse', 'HEAD'));
  assert.equal(workingInstructionsHash(f.cwd), clean);
  const nested = repo(t, { 'SKILL.md': 'first\n' });
  nested.commit();
  f.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', nested.cwd, '.agents/skills/external');
  const added = committedInstructionsHash(f.cwd, f.commit());
  assert.notEqual(added, clean);
  assert.equal(workingInstructionsHash(f.cwd), added);
  const inner = join(f.cwd, '.agents/skills/external');
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'Next'], { cwd: inner });
  const moved = workingInstructionsHash(f.cwd);
  assert.notEqual(moved, added);
  assert.equal(committedInstructionsHash(f.cwd, f.commit()), moved);
  rmSync(join(f.cwd, '.agents/skills/build/run.sh'));
  assert.notEqual(workingInstructionsHash(f.cwd), moved);
});

test('edits hidden from Git status still change the fingerprint; sparse files keep it', t => {
  const f = repo(t, { 'AGENTS.md': 'Rules\n', 'CLAUDE.md': 'Rules\n', 'README.md': 'Text\n' });
  const clean = committedInstructionsHash(f.cwd, f.commit());
  for (const flag of ['skip-worktree', 'assume-unchanged']) {
    f.git('update-index', '--' + flag, 'AGENTS.md');
    assert.equal(workingInstructionsHash(f.cwd), clean, flag);
    f.write('AGENTS.md', 'Private rules\n');
    assert.equal(f.git('status', '--porcelain'), '');
    assert.notEqual(workingInstructionsHash(f.cwd), clean, flag);
    f.write('AGENTS.md', 'Rules\n');
    f.git('update-index', '--no-' + flag, 'AGENTS.md');
  }
  f.git('update-index', '--skip-worktree', 'CLAUDE.md');
  rmSync(join(f.cwd, 'CLAUDE.md'));
  assert.equal(workingInstructionsHash(f.cwd), clean);
});

test('directory in place of a tracked link does not depend on unrelated commits', t => {
  const f = repo(t, { 'AGENTS.md': 'Rules\n', 'tools/a.md': 'Text\n' });
  mkdirSync(join(f.cwd, '.claude'));
  symlinkSync('../tools', join(f.cwd, '.claude/skills'));
  const clean = committedInstructionsHash(f.cwd, f.commit());
  rmSync(join(f.cwd, '.claude/skills'));
  mkdirSync(join(f.cwd, '.claude/skills'));
  const replaced = workingInstructionsHash(f.cwd);
  assert.notEqual(replaced, clean);
  f.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'Unrelated');
  assert.equal(workingInstructionsHash(f.cwd), replaced);
});

test('version 1 reproduces existing fingerprints; versions differ and unknown ones are refused', t => {
  const f = repo(t, { 'AGENTS.md': 'Rules\n', '.agents/skills/build/SKILL.md': 'Skill\n' });
  const first = f.commit();
  const hash = value => createHash('sha256').update(value).digest('hex');
  const legacy = hash(JSON.stringify(['.agents/skills/build/SKILL.md', hash('Skill\n')]) + JSON.stringify(['AGENTS.md', hash('Rules\n')]));
  assert.equal(committedInstructionsHash(f.cwd, first, 1), legacy);
  f.write('CLAUDE.md', 'More rules\n');
  const second = f.commit();
  assert.equal(committedInstructionsHash(f.cwd, second, 1), legacy);
  assert.notEqual(committedInstructionsHash(f.cwd, second), committedInstructionsHash(f.cwd, first));
  assert.notEqual(committedInstructionsHash(f.cwd, first), legacy);
  assert.throws(() => committedInstructionsHash(f.cwd, first, 3), /Unsupported instruction fingerprint/);
});

const declared = [{ name: 'example', instructions: ['EXAMPLE.md', '.example/rules/'], roles: ['.example/roles'],
  skills: ['.example/skills/'], settings: ['.example/'] }];

test('declared agents extend protection and never weaken built-in rules', () => {
  const expected = {
    'EXAMPLE.md': ['instruction', false], 'packages/app/EXAMPLE.md': ['instruction', false],
    '.example/rules/style.md': ['instruction', false], '.example/skills/build/run.mjs': ['skill', false],
    '.example/skills/learning-agent/SKILL.md': ['skill', true], '.example/roles/qa.md': ['role', true],
    'packages/app/.example/config.json': ['settings', true],
  };
  for (const [path, [type, isProtected]] of Object.entries(expected)) {
    assert.equal(classifyAgentPath(path), null, path);
    assert.deepEqual(classifyAgentPath(path, declared), { type, protected: isProtected }, path);
    const check = () => protectTarget(path, { agents: declared });
    if (isProtected) { assert.throws(check, /Protected/, path); } else { assert.doesNotThrow(check, path); }
  }
  assert.equal(classifyAgentPath('docs/EXAMPLE.md.txt', declared), null);
  const weaker = [{ name: 'weaker', instructions: ['.codex/', '.claude/', '.agents/skills/'] }];
  for (const path of ['.codex/config.toml', '.claude/settings.json', '.claude/agents/qa.md', '.agents/skills/task-reporting/SKILL.md']) {
    assert.equal(classifyAgentPath(path, weaker).protected, true, path);
  }
  assert.equal(classifyAgentPath('.claude/agents/qa.md', [{ name: 'x', settings: ['.claude/'] }]).type, 'role');
});

test('the most specific declared path decides; equal paths keep protection', () => {
  const same = [{ name: 'a', instructions: ['.x/'] }, { name: 'b', settings: ['.x/'] }];
  assert.deepEqual(classifyAgentPath('.x/rules.md', same), { type: 'instruction', protected: true });
  const nested = [{ name: 'a', instructions: ['.x/'], settings: ['.x/private/'] }];
  assert.equal(classifyAgentPath('.x/rules.md', nested).protected, false);
  assert.equal(classifyAgentPath('.X/private/rules.md', nested).protected, true);
  const longName = [{ name: 'a', instructions: ['EXAMPLE-RULES.md'], settings: ['.x/hooks/'] }];
  assert.equal(classifyAgentPath('.x/hooks/EXAMPLE-RULES.md', longName).protected, true);
});

test('rollback stays possible after the target was declared protected', t => {
  const config = agents => JSON.stringify({ projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: '~/x' } }, ...(agents ? { agents } : {}) });
  const f = repo(t, { 'ai-context.config.json': config(), '.x/rules.md': 'baseline\n' });
  const original = f.commit();
  f.write('.x/rules.md', 'improved\n');
  f.commit();
  f.write('ai-context.config.json', config([{ name: 'x', settings: ['.x/'] }]));
  const base = f.commit();
  f.write('.x/rules.md', 'baseline\n');
  const head = f.commit();
  assert.throws(() => validateCandidate(f.cwd, base, head, '.x/rules.md'), /Protected/);
  assert.equal(validateCandidate(f.cwd, base, head, '.x/rules.md', { restoreFrom: original }).head, head);
});

test('config refuses malformed agents instead of silently ignoring them', () => {
  const config = agents => ({ projectId: 'fixture', modules: { selfImprovement: true }, storage: { local: { path: '~/x' } }, agents });
  assert.doesNotThrow(() => validateConfig(config(undefined)));
  assert.doesNotThrow(() => validateConfig(config(declared)));
  for (const agents of [{}, [{}], [{ name: 'x' }], [{ name: 'x', instruction: ['X.md'] }], [{ name: 'x', settings: [] }],
    [{ name: 'x', settings: 'X.md' }], [{ name: 'x', settings: ['../X.md'] }], [{ name: 'x', settings: ['/X.md'] }],
    [{ name: 'x', settings: ['/'] }], [{ name: 'x', settings: ['.ai-context/'] }], [...declared, ...declared]]) {
    assert.throws(() => validateConfig(config(agents)), /agents/, JSON.stringify(agents));
  }
});

test('fingerprint includes declared agents and the list itself', t => {
  const f = repo(t, { 'AGENTS.md': 'Rules\n', 'EXAMPLE.md': 'first\n', 'ai-context.config.json': '{}' });
  const before = committedInstructionsHash(f.cwd, f.commit());
  f.write('ai-context.config.json', JSON.stringify({ agents: declared }));
  const listed = committedInstructionsHash(f.cwd, f.commit());
  assert.notEqual(listed, before);
  assert.equal(workingInstructionsHash(f.cwd), listed);
  f.write('EXAMPLE.md', 'second\n');
  const changed = workingInstructionsHash(f.cwd);
  assert.notEqual(changed, listed);
  assert.equal(committedInstructionsHash(f.cwd, f.commit()), changed);
});

test('project without instructions has no fingerprint and no version', t => {
  const f = repo(t, { 'README.md': 'Text\n' });
  assert.equal(committedInstructionsHash(f.cwd, f.commit()), null);
  const configuration = captureConfiguration(f.cwd);
  assert.equal(configuration.instructionsHash, null);
  assert.equal(Object.hasOwn(configuration, 'instructionsHashVersion'), false);
});
