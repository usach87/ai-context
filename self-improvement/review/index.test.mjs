import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { archiveRun, normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { prepare, saveProposal } from '../learning/index.mjs';
import { checkIds, prepareReview, readReview, saveReview } from './index.mjs';

function fixture(t) {
  const state = mkdtempSync(join(tmpdir(), 'example-review-state-'));
  const cwd = mkdtempSync(join(tmpdir(), 'example-review-repo-'));
  t.after(() => {
    rmSync(state, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(cwd, 'AGENTS.md'), 'Do not bypass tests.\n');
  git('add', '.');
  git('commit', '-qm', 'baseline');
  const runId = 'a'.repeat(64);
  const ref = 'run:1:' + runId;
  const task = normalizeTask({ category: 'bug' });
  const outcome = normalizeOutcome(task);
  archiveRun(state, 1, runId, JSON.stringify({
    schemaVersion: 2, issue: 1, runId, recordedAt: '2026-01-01T00:00:00Z',
    task, outcome, configuration: {}, findings: [], checks: [], decisions: [],
  }), null);
  const { snapshot, path: snapshotPath } = prepare(state);
  const { artifact: proposal, path: proposalPath } = saveProposal(state, snapshot.snapshotId, {
    kind: 'test', scope: 'single-incident', title: 'Add regression test', evidenceRefs: [ref],
    observation: 'A regression was observed', hypothesis: 'A test could help', uncertainty: 'One incident',
    targetPath: 'tests/regression.test.mjs', proposedChange: 'Test the case', expectedEffect: 'Detect it',
    risks: 'Fixture bias', evaluations: [{ task: 'Replay', criterion: 'Fails before fix', regression: 'Valid case' }],
  });
  const context = prepareReview(state, proposal.proposalId, cwd);
  const draft = {
    proposalId: proposal.proposalId, snapshotId: snapshot.snapshotId, baselineCommit: context.baselineCommit,
    reviewerRef: 'separate reviewer context', independent: true,
    checks: checkIds.map(id => ({ id, status: 'pass', notes: 'Reviewed fixture evidence',
      evidenceRefs: ['evidence', 'generalization'].includes(id) ? [ref] : [] })),
    conclusion: 'Ready to test, not to apply',
  };
  return { state, cwd, git, context, draft, proposalPath, snapshotPath };
}

function record(f) {
  return saveReview(f.state, f.draft.proposalId, f.draft, f.cwd);
}

test('passing review is immutable, bound to baseline and allows only evaluation', t => {
  const f = fixture(t);
  const original = readFileSync(f.proposalPath, 'utf8');
  const snapshot = readFileSync(f.snapshotPath, 'utf8');
  assert.equal(f.context.existingReview, null);
  const { artifact, path } = record(f);
  assert.equal(artifact.verdict, 'PASS_FOR_EVALUATION');
  assert.equal(record(f).path, path);
  assert.deepEqual(readReview(f.state, f.draft.proposalId, f.draft.baselineCommit), artifact);
  assert.deepEqual(prepareReview(f.state, f.draft.proposalId, f.cwd).existingReview, artifact);
  assert.equal(readFileSync(f.proposalPath, 'utf8'), original);
  assert.equal(readFileSync(f.snapshotPath, 'utf8'), snapshot);
  assert.equal(readFileSync(join(f.cwd, 'AGENTS.md'), 'utf8'), 'Do not bypass tests.\n');
  assert.ok(!existsSync(join(f.cwd, 'tests/regression.test.mjs')));
  f.draft.conclusion = 'Attempted replacement';
  assert.throws(() => record(f), /Immutable artifact conflict/);
});

test('derived verdict fails closed on failure, revision, uncertainty and nonindependence', t => {
  for (const [status, independent, verdict] of [
    ['fail', true, 'REJECTED'], ['revise', true, 'CHANGES_REQUIRED'],
    ['unknown', true, 'INCONCLUSIVE'], ['pass', false, 'INCONCLUSIVE'],
  ]) {
    const f = fixture(t);
    f.draft.checks[1].status = status;
    f.draft.independent = independent;
    assert.equal(record(f).artifact.verdict, verdict);
  }
});

test('rejects forged verdict, incomplete checklists and unsupported references', t => {
  const f = fixture(t);
  const original = JSON.parse(JSON.stringify(f.draft));
  for (const mutate of [
    d => { d.verdict = 'PASS_FOR_EVALUATION'; },
    d => { d.checks.pop(); },
    d => { d.checks[1].id = d.checks[0].id; },
    d => { d.checks[0].evidenceRefs = []; },
    d => { d.checks[0].evidenceRefs.push('run:99:unknown'); },
    d => { d.checks[1].notes = ''; },
    d => { d.snapshotId = '0'.repeat(64); },
    d => { delete d.independent; },
    d => { d.checks[1].status = 'approved'; },
  ]) {
    f.draft = JSON.parse(JSON.stringify(original));
    mutate(f.draft);
    assert.throws(() => record(f));
  }
  assert.equal(prepareReview(f.state, original.proposalId, f.cwd).existingReview, null);
});

test('dirty or changed repository invalidates old review draft; new baseline is separate', t => {
  const f = fixture(t);
  record(f);
  writeFileSync(join(f.cwd, 'AGENTS.md'), 'Changed rules\n');
  assert.throws(() => record(f), /clean repository/);
  f.git('add', '.');
  f.git('commit', '-qm', 'changed');
  assert.throws(() => record(f), /current baseline/);
  const next = prepareReview(f.state, f.draft.proposalId, f.cwd);
  assert.equal(next.existingReview, null);
  f.draft.baselineCommit = next.baselineCommit;
  assert.equal(record(f).artifact.baselineCommit, next.baselineCommit);
});

test('rejects tampered proposal, snapshot, review and path traversal', t => {
  const f = fixture(t);
  const { path, artifact } = record(f);
  writeFileSync(path, JSON.stringify({ ...artifact, verdict: 'ACTIVE' }));
  assert.throws(() => prepareReview(f.state, f.draft.proposalId, f.cwd), /integrity/);
  const proposal = readFileSync(f.proposalPath, 'utf8');
  writeFileSync(f.proposalPath, JSON.stringify({ ...JSON.parse(proposal), status: 'APPROVED' }));
  assert.throws(() => record(f), /Proposal integrity/);
  writeFileSync(f.proposalPath, proposal);
  const snapshot = JSON.parse(readFileSync(f.snapshotPath, 'utf8'));
  writeFileSync(f.snapshotPath, JSON.stringify({ ...snapshot, runs: [] }));
  assert.throws(() => record(f), /Snapshot integrity/);
  assert.throws(() => prepareReview(f.state, '../AGENTS.md', f.cwd), /Invalid proposal ID/);
});
