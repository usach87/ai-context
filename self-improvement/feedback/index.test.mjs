import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendFeedback, fetchPr as fetchGitHubPr, githubEvents as normalizeGitHubEvents, manualEvent, readFeedback, requireRun } from './index.mjs';
import { resolveInterruptions } from './github.mjs';
import { supersededFailures } from './normalize/index.mjs';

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

const done = '2026-12-03T08:05:00.000Z', later = '2026-12-03T09:00:00.000Z';
const actionsCheck = (id, name, overrides = {}) => ({ name, workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE',
  completedAt: done, detailsUrl: `https://github.com/${repo}/actions/runs/5/job/${id}`, ...overrides });
const started = { steps: [{ name: 'Test' }], runner_id: 9, runner_name: 'hosted' };
const unstarted = { steps: [], runner_id: 0, runner_name: '' };
function resolved(checks, jobs, runConclusion = 'failure') {
  const calls = [];
  const execute = (command, args) => {
    const path = args.at(-1); calls.push(path);
    const job = /actions\/jobs\/(\d+)$/.exec(path);
    if (job) {
      if (!jobs[job[1]]) { throw Error('SECRET'); }
      return JSON.stringify({ id: Number(job[1]), run_id: 5, run_attempt: 2, conclusion: 'failure', ...jobs[job[1]] });
    }
    if (path.endsWith('/actions/runs/5/attempts/2/jobs?per_page=100')) {
      return JSON.stringify({ total_count: 1, jobs: [{ conclusion: 'cancelled', completed_at: '2026-12-03T08:04:00Z' }] });
    }
    assert.match(path, /actions\/runs\/5\/attempts\/2$/);
    return JSON.stringify({ id: 5, run_attempt: 2, conclusion: runConclusion });
  };
  const snapshot = resolveInterruptions(pr({ statusCheckRollup: checks }), repo, execute);
  return { ci: githubEvents(54, run, 70, head, snapshot)[1], calls };
}

test('a job without a runner and steps is not started, neither failed nor passed', () => {
  const { ci } = resolved([actionsCheck(1, 'code'), actionsCheck(2, 'gate'),
    actionsCheck(3, 'browser', { conclusion: 'SKIPPED' }), actionsCheck(4, 'docs', { conclusion: 'SUCCESS' })],
  { 1: unstarted, 2: unstarted });
  assert.equal(ci.status, 'not_started');
  assert.equal(ci.observedAt, done);
  assert.equal(resolved([actionsCheck(1, 'code'), actionsCheck(2, 'gate', { completedAt: null })],
    { 1: unstarted, 2: unstarted }).ci.observedAt, null);
  assert.deepEqual(ci.data.checks.map(check => [check.name, check.result]).sort(),
    [['browser', 'skipped'], ['code', 'not_started'], ['docs', 'passed'], ['gate', 'not_started']]);
});

test('a real or external failure and incomplete job evidence stay failures', () => {
  assert.equal(resolved([actionsCheck(1, 'code'), actionsCheck(2, 'gate')], { 1: started, 2: unstarted }).ci.status, 'failed');
  assert.equal(resolved([actionsCheck(1, 'code'), { context: 'deploy', state: 'FAILURE' }], { 1: unstarted }).ci.status, 'failed');
  for (const job of [{ steps: [] }, { runner_id: 0, runner_name: '' }, { ...unstarted, conclusion: 'timed_out' }]) {
    assert.equal(resolved([actionsCheck(1, 'code')], { 1: job }).ci.status, 'failed');
  }
});

test('a cancelled run is not a failure, including its gate job; passed checks need no lookup', () => {
  const { ci, calls } = resolved([actionsCheck(1, 'code', { conclusion: 'CANCELLED' }), actionsCheck(2, 'gate'),
    actionsCheck(3, 'docs', { conclusion: 'SUCCESS' })], { 2: { ...started, started_at: '2026-12-03T08:04:02Z' } }, 'cancelled');
  assert.equal(ci.status, 'cancelled');
  assert.equal(calls.length, 3);
  // A job that ran before the cancellation really failed.
  assert.equal(resolved([actionsCheck(1, 'code', { conclusion: 'CANCELLED' }), actionsCheck(2, 'lint')],
    { 2: { ...started, started_at: '2026-12-03T08:00:00Z' } }, 'cancelled').ci.status, 'failed');
  assert.equal(resolved([actionsCheck(1, 'code', { conclusion: 'CANCELLED' }), actionsCheck(2, 'gate')],
    { 2: started }).ci.status, 'failed');
  assert.equal(resolved([actionsCheck(1, 'code'), { name: 'other', status: 'IN_PROGRESS' }], { 1: unstarted }).ci.status, 'pending');
});

test('unreadable or mismatched job evidence records nothing and hides raw errors', () => {
  assert.throws(() => resolved([actionsCheck(1, 'code')], {}), /^Error: GitHub job lookup failed; no feedback recorded$/);
  assert.throws(() => resolved([actionsCheck(1, 'code')], { 1: { ...unstarted, run_id: 6 } }), /mismatch/);
});

test('a later observation corrects an old failure only for the same completed checks', () => {
  const event = (status, checks, overrides = {}) => ({ id: status + JSON.stringify(checks), issue: 54, runId: run, type: 'ci',
    source: 'github', status, observedAt: null, recordedAt: later, ...overrides,
    data: { pr: { repository: repo, number: 70, headSha: head }, checks: checks.map(([name, result]) => ({ name, result })),
      ...overrides.data } });
  const old = event('failed', [['code', 'failed'], ['gate', 'failed'], ['browser', 'skipped']]);
  const names = [['code', 'not_started'], ['gate', 'not_started'], ['browser', 'skipped']];
  const corrected = '2026-12-03T09:30:00.000Z';
  const fix = event('not_started', names, { observedAt: done, recordedAt: corrected });
  assert.deepEqual([...supersededFailures([old, fix])], [old.id]);
  assert.deepEqual([...supersededFailures([fix, old])], [old.id]);
  assert.equal(supersededFailures([old]).size, 0);
  // A rerun of the same head really failed after the correction.
  assert.equal(supersededFailures([fix, { ...old, recordedAt: '2026-12-03T11:00:00.000Z' }]).size, 0);
  assert.equal(supersededFailures([{ ...old, observedAt: done }, fix]).size, 0);
  // The interrupted checks completed after the failure was recorded: this is a rerun.
  assert.equal(supersededFailures([old, { ...fix, observedAt: '2026-12-03T10:00:00.000Z' }]).size, 0);
  assert.equal(supersededFailures([old, { ...fix, observedAt: null }]).size, 0);
  assert.equal(supersededFailures([old, event('not_started', [['code', 'not_started'], ['gate', 'passed']],
    { observedAt: done, recordedAt: corrected })]).size, 0);
  assert.equal(supersededFailures([old, event('passed', [['code', 'passed'], ['gate', 'passed']],
    { observedAt: done, recordedAt: corrected })]).size, 0);
  assert.equal(supersededFailures([old, event('not_started', names, { observedAt: done, recordedAt: corrected,
    data: { pr: { repository: repo, number: 70, headSha: 'b'.repeat(40) } } })]).size, 0);
  assert.equal(supersededFailures([{ ...old, data: { ...old.data, ciRun: { id: 5, attempt: 1 } } }, fix]).size, 0);
});
