import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishTask, taskEvents, toolActions, validateDetails } from './index.mjs';

const event = (thread, turn, response, tokens) => ({ type: 'token_usage_record', payload: {
  thread_id: thread, root_turn_id: turn, response_id: response,
  usage: { input_tokens: tokens - 2, cached_input_tokens: 1, output_tokens: 2,
    reasoning_output_tokens: 1, total_tokens: tokens },
} });

test('counts only the marked task and its subagent once', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-interactive-'));
  try {
    writeFileSync(join(state, 'issue-54-active.json'), JSON.stringify({ issue: 54,
      sessionId: 'root', startedAt: '2026-11-24T10:00:00Z', eventCount: 1 }));
    const old = event('root', 'old', 'a', 10);
    const root = event('root', 'current', 'b', 20);
    const child = event('child', 'current', 'c', 30);
    const events = [old, root];
    assert.deepEqual(taskEvents(events, [old, root, child, child], 1), [root, child]);
    const report = finishTask({ state, issue: 54, sessionId: 'root', events,
      allEvents: [old, root, child, child], summary: 'Done',
      details: { commands: [{ command: 'npm run check', result: 'passed' }],
        paths: ['self-improvement/reporting/index.mjs'] },
      actions: [{ tool: 'exec', namespace: 'functions', callId: 'call-1', status: 'completed' }] });
    assert.equal(report.usage.total_tokens, 50);
    assert.equal(report.usageByRole.root.total_tokens, 20);
    assert.equal(report.usageByRole.subagents.total_tokens, 30);
    assert.equal(report.eventCount, 2);
    assert.equal(report.commands[0].command, 'npm run check');
    assert.equal(report.paths[0], 'self-improvement/reporting/index.mjs');
    assert.equal(report.actions[0].tool, 'exec');
    assert.equal(JSON.parse(readFileSync(join(state, 'issue-54-report.json'))).source,
      'interactive-session');
    assert.equal(JSON.parse(readFileSync(join(state, 'usage.jsonl'))).totalTokens, 50);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('extracts tool call metadata without copying tool arguments', () => {
  const records = [
    { type: 'response_item', payload: { type: 'function_call', name: 'old', arguments: 'secret' } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec',
      namespace: 'functions', call_id: 'call-1', status: 'completed', input: 'secret' } },
  ];
  assert.deepEqual(toolActions(records, 1), [{ tool: 'exec', namespace: 'functions',
    callId: 'call-1', status: 'completed' }]);
  assert.throws(() => validateDetails({ commands: [{ command: 'npm run check' }] }),
    /command and result/);
  assert.throws(() => validateDetails({ decisions: [{ findingId: 'F1', status: 'unknown',
    reason: 'No evidence' }] }), /decision status/);
});

test('records discrete runs, preserves old latest and distinguishes unknown from zero', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-run-history-'));
  try {
    const marker = join(state, 'issue-54-active.json');
    const first = { issue: 54, sessionId: 'root', startedAt: '2026-11-24T10:00:00Z', eventCount: 0 };
    const legacy = { issue: 54, summary: 'Earlier legacy report' };
    writeFileSync(join(state, 'issue-54-report.json'), JSON.stringify(legacy));
    writeFileSync(join(state, 'issue-54-events.jsonl'), 'legacy event\n');
    writeFileSync(marker, JSON.stringify(first));
    const a = finishTask({ state, issue: 54, sessionId: 'root', events: [], summary: 'First' });
    assert.equal(a.schemaVersion, 2);
    assert.equal(a.usage, null);
    assert.equal(a.outcome.verificationStatus, 'unverified');
    assert.equal(a.outcome.criteriaMet, null);
    assert.equal(a.outcome.humanInterventions, null);
    assert.equal(a.configuration.baseCommit, null);
    const runId = '12345678-1234-1234-1234-123456789abc';
    writeFileSync(marker, JSON.stringify({ ...first, runId, task: {
      category: 'backend', complexity: 'medium',
      acceptanceCriteria: [{ id: 'C1', description: 'Test passes' }],
    } }));
    const b = finishTask({ state, issue: 54, sessionId: 'root', events: [], summary: 'Second',
      details: { outcome: { criteria: [{ id: 'C1', status: 'passed', source: 'test', evidence: 'npm test' }],
        humanInterventions: 0, revisionCount: 1, unresolvedFindings: 0 } } });
    assert.equal(b.runId, runId);
    assert.equal(b.outcome.verificationStatus, 'passed');
    assert.equal(b.outcome.criteriaMet, 1);
    assert.equal(b.outcome.humanInterventions, 0);
    const reports = readdirSync(join(state, 'reports'));
    assert.equal(reports.length, 3);
    const archived = reports.map(name => JSON.parse(readFileSync(join(state, 'reports', name), 'utf8')));
    assert.ok(archived.some(item => item.summary === legacy.summary));
    assert.ok(archived.some(item => item.runId === a.runId));
    assert.equal(JSON.parse(readFileSync(join(state, 'issue-54-report.json'))).runId, b.runId);
    assert.equal(readFileSync(join(state, 'usage.jsonl'), 'utf8').trim().split('\n').length, 2);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('validates frozen criteria and preserves marker on rejected outcome', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-invalid-outcome-'));
  try {
    const marker = join(state, 'issue-54-active.json');
    writeFileSync(marker, JSON.stringify({ issue: 54, sessionId: 'root',
      startedAt: '2026-11-24T10:00:00Z', eventCount: 0,
      task: { acceptanceCriteria: [{ id: 'C1', description: 'Test' }, { id: 'C2', description: 'Review' }] } }));
    const input = { state, issue: 54, sessionId: 'root', events: [], summary: 'Done' };
    for (const outcome of [
      { criteria: [{ id: 'C3', status: 'passed', source: 'test', evidence: 'test' }] },
      { criteria: [{ id: 'C1', status: 'passed' }] },
      { revisionCount: -1 },
    ]) {
      assert.throws(() => finishTask({ ...input, details: { outcome } }));
      assert.ok(existsSync(marker));
      assert.ok(!existsSync(join(state, 'reports')));
    }
    const result = finishTask({ ...input, details: { outcome: {
      criteria: [{ id: 'C1', status: 'failed', source: 'test', evidence: 'test failed' }],
    } } });
    assert.equal(result.outcome.verificationStatus, 'failed');
    assert.equal(result.outcome.criteriaMet, null);
    assert.equal(result.outcome.criteriaTotal, 2);
    assert.equal(result.outcome.criteria[1].status, 'unknown');
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('retries completed archive without duplicating usage', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-retry-'));
  try {
    const marker = join(state, 'issue-54-active.json');
    const initial = { issue: 54, sessionId: 'root', startedAt: '2026-11-24T10:00:00Z', eventCount: 0 };
    const input = { state, issue: 54, sessionId: 'root', events: [], summary: 'Done' };
    writeFileSync(marker, JSON.stringify(initial));
    const first = finishTask(input);
    // Simulates interruption after writing history/usage but before deleting the active marker.
    writeFileSync(marker, JSON.stringify(initial));
    assert.deepEqual(finishTask({ ...input, summary: 'Retry' }), first);
    assert.equal(readFileSync(join(state, 'usage.jsonl'), 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('excludes root responses before start even within the same turn', () => {
  const old = event('root', 'same-turn', 'a', 10);
  const current = event('root', 'same-turn', 'b', 20);
  const child = event('child', 'same-turn', 'c', 30);
  assert.deepEqual(taskEvents([old, current], [old, current, child], 1), [current, child]);
});

test('rejects mid-task version changes without touching the marker or archive', () => {
  const state = mkdtempSync(join(tmpdir(), 'example-version-'));
  try {
    const marker = join(state, 'issue-task-local-active.json');
    writeFileSync(marker, JSON.stringify({ issue: 'task-local', sessionId: 'root',
      startedAt: '2026-01-01T10:00:00Z', eventCount: 0,
      configuration: { aiContextVersion: '0.0.0' } }));
    assert.throws(() => finishTask({ state, issue: 'task-local', sessionId: 'root', events: [],
      summary: 'Fixture' }), /version changed/);
    assert.ok(existsSync(marker));
    assert.ok(!existsSync(join(state, 'reports')));
  } finally { rmSync(state, { recursive: true, force: true }); }
});
