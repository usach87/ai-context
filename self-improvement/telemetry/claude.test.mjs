import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAdapter, normalizeUsage } from './claude.mjs';
import { taskEvents, sumUsage, usageByRole, sanitizeTokenEvent } from './codex.mjs';

const sid = '77777777-7777-4777-8777-777777777777';
const usage = (input, write, read, output, thinking) => ({ input_tokens: input, cache_creation_input_tokens: write,
  cache_read_input_tokens: read, output_tokens: output, ...(thinking ? { output_tokens_details: { thinking_tokens: thinking } } : {}) });
const assistant = (id, u, extra = {}) => ({ type: 'assistant', sessionId: sid, isSidechain: false,
  message: { id, model: 'claude-test-1', usage: u, content: [{ type: 'tool_use', id: 'tool-' + id, name: 'Bash', input: { secret: 'x' } }] }, ...extra });
const line = record => JSON.stringify(record) + '\n';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-context-claude-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, '-work-project');
  mkdirSync(project, { recursive: true });
  const file = join(project, sid + '.jsonl');
  return { dir, project, file };
}
function run(dir, file, after) {
  const reader = claudeAdapter.open('/unused', { telemetry: { claude: { projectsPath: dir } } }, sid);
  const start = reader.readRoot(null);
  const marker = { startedAt: new Date().toISOString(), eventCount: start.events.length,
    traceBytes: start.boundary?.bytes, tracePrefix: start.boundary?.prefix };
  after();
  const finish = reader.readRoot(marker);
  return { reader, marker, finish, capture: reader.collect(marker, finish) };
}

test('Claude identity comes only from CLAUDE_CODE_SESSION_ID as a UUID', () => {
  assert.equal(claudeAdapter.sessionId({ CLAUDE_CODE_SESSION_ID: sid }), sid);
  assert.equal(claudeAdapter.sessionId({ CLAUDE_CODE_SESSION_ID: 'nope' }), null);
  assert.equal(claudeAdapter.sessionId({ CODEX_SESSION_ID: sid }), null);
});

test('usage maps to the normalized Codex contract', () => {
  assert.deepEqual(normalizeUsage(usage(2, 100, 1000, 50, 20)), { input_tokens: 1102, cached_input_tokens: 1000,
    output_tokens: 50, reasoning_output_tokens: 20, total_tokens: 1152 });
  assert.throws(() => normalizeUsage(usage(-1, 0, 0, 0)), /trace-unreadable/);
});

test('task usage counts root messages and subagents launched after start, once per message', t => {
  const { dir, project, file } = fixture(t);
  writeFileSync(file, line(assistant('msg_before', usage(1, 0, 0, 1))) +
    line({ type: 'user', sessionId: sid, toolUseResult: { agentId: 'oldagent' } }));
  const subagents = join(project, sid, 'subagents');
  mkdirSync(subagents, { recursive: true });
  const sub = (id, u) => line({ ...assistant(id, u), isSidechain: true, agentId: 'a1', message: { id, model: 'claude-small', usage: u, content: [] } });
  writeFileSync(join(subagents, 'agent-oldagent.jsonl'), sub('msg_old', usage(100, 0, 0, 100)));
  const { capture, finish, marker, reader } = run(dir, file, () => {
    // Two content-block records of the same API message carry the same id and usage.
    appendFileSync(file, line(assistant('msg_root', usage(2, 10, 100, 5, 3))) + line(assistant('msg_root', usage(2, 10, 100, 5, 3))) +
      line({ type: 'user', sessionId: sid, toolUseResult: { agentId: 'a1', prompt: 'private' } }) +
      line(assistant('msg_synthetic', usage(9, 9, 9, 9), { message: { id: 'msg_synthetic', model: '<synthetic>', usage: usage(9, 9, 9, 9) } })));
    writeFileSync(join(subagents, 'agent-a1.jsonl'), sub('msg_sub', usage(1, 20, 0, 4)) + sub('msg_sub', usage(1, 20, 0, 4)));
  });
  assert.deepEqual(capture.telemetry, { status: 'observed', reason: null });
  const selected = taskEvents(finish.events, capture.allEvents, marker.eventCount).map(sanitizeTokenEvent);
  assert.deepEqual(selected.map(event => event.payload.response_id), ['msg_root', 'msg_sub']);
  assert.deepEqual(usageByRole(selected, sid), {
    root: { input_tokens: 112, cached_input_tokens: 100, output_tokens: 5, reasoning_output_tokens: 3, total_tokens: 117 },
    subagents: { input_tokens: 21, cached_input_tokens: 0, output_tokens: 4, reasoning_output_tokens: 0, total_tokens: 25 },
  });
  assert.equal(sumUsage(selected).total_tokens, 142);
  assert.equal(reader.verified(marker, finish), true);
  assert.deepEqual(reader.actions(marker, finish), [{ tool: 'Bash', namespace: null, callId: 'tool-msg_root', status: null }]);
  assert.equal(reader.model(marker, finish), 'claude-test-1');
  assert.ok(!JSON.stringify(selected).includes('private') && !JSON.stringify(selected).includes('secret'));
});

test('legacy in-file sidechain records after start count as subagent usage', t => {
  const { dir, file } = fixture(t);
  writeFileSync(file, line(assistant('msg_before', usage(1, 0, 0, 1))));
  const { capture, finish, marker } = run(dir, file, () => appendFileSync(file,
    line(assistant('msg_root', usage(1, 0, 0, 1))) + line({ ...assistant('msg_side', usage(3, 0, 0, 3)), isSidechain: true })));
  const selected = taskEvents(finish.events, capture.allEvents, marker.eventCount);
  assert.deepEqual(selected.map(event => event.payload.thread_id), [sid, `${sid}:sidechain`]);
});

test('missing, ambiguous, rewritten or idle traces leave usage unknown', t => {
  const { dir, project, file } = fixture(t);
  const reader = claudeAdapter.open('/unused', { telemetry: { claude: { projectsPath: dir } } }, sid);
  assert.deepEqual(reader.readRoot().telemetry, { status: 'unavailable', reason: 'trace-missing' });
  writeFileSync(file, line(assistant('msg_a', usage(1, 0, 0, 1))));
  const idle = run(dir, file, () => {});
  assert.deepEqual(idle.capture.telemetry, { status: 'unavailable', reason: 'no-events' });
  const changed = run(dir, file, () => writeFileSync(file, line(assistant('msg_b', usage(1, 0, 0, 1))) + line(assistant('msg_c', usage(1, 0, 0, 1)))));
  assert.deepEqual(changed.capture.telemetry, { status: 'unavailable', reason: 'trace-changed' });
  const other = join(dir, '-other-project');
  mkdirSync(other);
  symlinkSync(file, join(other, sid + '.jsonl'));
  assert.deepEqual(reader.readRoot().telemetry, { status: 'unavailable', reason: 'trace-ambiguous' });
  rmSync(other, { recursive: true });
  // Lines without a relevant marker are not parsed; a broken relevant line makes the trace unreadable.
  appendFileSync(file, '{broken unrelated line\n');
  assert.deepEqual(reader.readRoot().telemetry, { status: 'observed', reason: null });
  appendFileSync(file, '{"type":"assistant",broken\n');
  assert.deepEqual(reader.readRoot().telemetry, { status: 'unavailable', reason: 'trace-unreadable' });
  void project;
});
