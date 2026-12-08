import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendFeedback, fetchPr as fetchGitHubPr, githubEvents as normalizeGitHubEvents, manualEvent, readFeedback, requireRun } from './index.mjs';

const run = '12345678-1234-1234-1234-123456789abc';
const repo = 'example-org/example-project';
const githubEvents = (...args) => normalizeGitHubEvents(...args, repo);
const fetchPr = (number, execute) => fetchGitHubPr(number, repo, execute);
const head = 'a'.repeat(40);
const date = '2026-12-03T08:00:00Z';
const pr = (overrides = {}) => ({
  number: 70, headRefOid: head, url: 'https://github.com/example-org/example-project/pull/70',
  state: 'OPEN', mergedAt: null, closedAt: null, reviewDecision: 'REVIEW_REQUIRED',
  statusCheckRollup: [{ name: 'Unit tests', workflowName: 'CI', status: 'IN_PROGRESS',
    conclusion: '', startedAt: date, detailsUrl: 'private URL' }],
  reviews: [{ id: 'review-id', state: 'COMMENTED', submittedAt: date, body: 'private review body',
    author: { login: 'private-person' }, commit: { oid: head } }],
  ...overrides,
});
const manual = { type: 'user-feedback', status: 'accepted', source: 'user',
  observedAt: date, note: 'Confirmed the expected behavior', reference: 'User acceptance after test' };
const fixture = callback => {
  const state = mkdtempSync(join(tmpdir(), 'example-feedback-'));
  const reportPath = join(state, 'reports', `issue-54-run-${run}.json`);
  try {
    mkdirSync(join(state, 'reports'));
    writeFileSync(reportPath, JSON.stringify({ schemaVersion: 2, issue: 54, runId: run }));
    callback(state, reportPath);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
};

test('manual observations are append-only, deduplicated and do not mutate the task report', () => {
  fixture((state, reportPath) => {
    const original = readFileSync(reportPath, 'utf8');
    const event = manualEvent(54, run, manual);
    const [recorded] = appendFeedback(state, 54, run, [event]);
    assert.equal(recorded.type, 'user-feedback');
    assert.equal(appendFeedback(state, 54, run, [event]).length, 0);
    const correction = manualEvent(54, run, { ...manual, type: 'correction', status: 'required', source: 'agent' });
    assert.equal(appendFeedback(state, 54, run, [correction]).length, 1);
    assert.equal(readFeedback(state).length, 2);
    assert.equal(readFileSync(reportPath, 'utf8'), original);
  });
});

test('rejects invalid run, user feedback source and invalid feedback statuses', () => {
  fixture(state => {
    assert.throws(() => requireRun(state, 55, run), /immutable report/);
    assert.throws(() => requireRun(state, 54, '../private'), /run ID/);
    assert.throws(() => manualEvent(54, run, { ...manual, source: 'agent' }), /explicit user/);
    assert.throws(() => manualEvent(54, run, { ...manual, status: 'passed' }), /type\/status/);
    assert.throws(() => manualEvent(54, run, { ...manual, note: 'raw\nlog' }), /note/);
    assert.equal(existsSync(join(state, 'feedback.jsonl')), false);
  });
});

test('GitHub collection captures pending, failing and passing checks without private content', () => {
  fixture(state => {
    const first = githubEvents(54, run, 70, head, pr());
    assert.equal(first[1].status, 'pending');
    assert.equal(appendFeedback(state, 54, run, first).length, 3);
    assert.equal(appendFeedback(state, 54, run, first).length, 0);
    for (const [conclusion, status] of [['FAILURE', 'failed'], ['SUCCESS', 'passed']]) {
      const snapshot = pr({ statusCheckRollup: [{ name: 'Unit tests', status: 'COMPLETED', conclusion }] });
      const events = githubEvents(54, run, 70, head, snapshot);
      assert.equal(events[1].status, status);
      assert.equal(appendFeedback(state, 54, run, events).length, 1);
    }
    const raw = readFileSync(join(state, 'feedback.jsonl'), 'utf8');
    assert.doesNotMatch(raw, /private URL|private review body|private-person/);
    assert.equal(readFeedback(state).length, 5);
  });
});

test('empty, skipped, and unknown checks do not imply success', () => {
  for (const items of [[], [{ name: 'Unit tests', status: 'COMPLETED', conclusion: 'SKIPPED' }]]) {
    const events = githubEvents(54, run, 70, head, pr({ statusCheckRollup: items }));
    assert.equal(events[1].status, 'unknown');
  }
});

test('rejects wrong PR/head and changing a previously bound head', () => {
  fixture(state => {
    assert.throws(() => githubEvents(54, run, 71, head, pr()), /mismatch/);
    assert.throws(() => githubEvents(54, run, 70, 'b'.repeat(40), pr()), /mismatch/);
    assert.throws(() => githubEvents(54, run, 70, head, pr({ url: 'https://example.com/pull/70' })), /mismatch/);
    appendFeedback(state, 54, run, githubEvents(54, run, 70, head, pr()));
    const newHead = 'b'.repeat(40);
    const changed = githubEvents(54, run, 70, newHead, pr({ headRefOid: newHead }));
    assert.throws(() => appendFeedback(state, 54, run, changed), /already bound/);
    assert.equal(readFeedback(state).length, 3);
  });
});

test('GitHub command uses fixed repository and omits raw stderr on failure', () => {
  const event = fetchPr(70, (command, args) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args.slice(0, 5), ['pr', 'view', '70', '--repo', 'example-org/example-project']);
    assert.ok(args.includes('--jq'));
    return JSON.stringify(pr());
  });
  assert.equal(event.number, 70);
  assert.throws(() => fetchPr(70, () => { throw Error('SECRET'); }), /^Error: GitHub lookup failed/);
});

test('invalid journal and single-writer lock fail closed', () => {
  fixture(state => {
    const event = manualEvent(54, run, manual);
    const path = join(state, 'feedback.jsonl');
    writeFileSync(path, '{partial');
    assert.throws(() => appendFeedback(state, 54, run, [event]), /Incomplete/);
    assert.equal(readFileSync(path, 'utf8'), '{partial');
    rmSync(path);
    writeFileSync(join(state, 'feedback.lock'), '');
    assert.throws(() => appendFeedback(state, 54, run, [event]), /locked/);
    assert.equal(existsSync(path), false);
  });
});
