import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureConfiguration, modelFromRecords, normalizeTask, normalizeOutcome } from './report-v2.mjs';

test('captures commit and instruction content at start, including uncommitted changes', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-config-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: state, stdio: 'ignore' });
    git('init', '-q');
    writeFileSync(join(state, 'AGENTS.md'), 'First');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'Initial');
    const before = captureConfiguration(state);
    assert.match(before.baseCommit, /^[a-f0-9]{40}$/);
    assert.match(before.instructionsHash, /^[a-f0-9]{64}$/);
    writeFileSync(join(state, 'AGENTS.md'), 'Changed');
    const after = captureConfiguration(state);
    assert.equal(after.baseCommit, before.baseCommit);
    assert.notEqual(after.instructionsHash, before.instructionsHash);
    assert.equal(after.model, null);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('does not declare incomplete criteria verified and rejects duplicate IDs', () => {
  const task = normalizeTask({ acceptanceCriteria: [{ id: 'A', description: 'Check' }] });
  assert.equal(normalizeOutcome(task).verificationStatus, 'unverified');
  assert.equal(normalizeOutcome(task).criteriaMet, null);
  assert.throws(() => normalizeTask({ acceptanceCriteria: [
    { id: 'A', description: 'First' }, { id: 'A', description: 'Second' },
  ] }), /duplicate/);
  assert.throws(() => normalizeOutcome(task, { criteria: [
    { id: 'A', status: 'not-run' }, { id: 'A', status: 'unknown' },
  ] }), /duplicate/);
});

test('uses observed model only if consistent across task records', () => {
  const turn = model => ({ type: 'turn_context', payload: { model } });
  assert.equal(modelFromRecords([]), null);
  assert.equal(modelFromRecords([turn('model-a'), turn('model-a')]), 'model-a');
  assert.equal(modelFromRecords([turn('model-a'), turn('model-b')]), null);
});
