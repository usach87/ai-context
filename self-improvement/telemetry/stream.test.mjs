import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { scanLines, firstLine, markers } from './stream.mjs';
import { codexAdapter } from './codex.mjs';
import { taskEvents, usageByRole, sanitizeTokenEvent } from './codex.mjs';

const temp = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-context-stream-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const line = value => JSON.stringify(value) + '\n';
// Filler similar to Codex compacted history: large, irrelevant to telemetry.
const filler = (bytes) => line({ type: 'compacted', payload: { message: 'x'.repeat(Math.max(0, bytes - 60)) } });
const fill = (path, totalBytes, lineBytes = 1024 * 1024) => {
  const chunk = filler(lineBytes).repeat(16);
  for (let written = 0; written < totalBytes; written += Buffer.byteLength(chunk)) { appendFileSync(path, chunk); }
};

test('scanLines streams only marked complete lines and reports the boundary hash', t => {
  const path = join(temp(t), 'trace.jsonl');
  const head = line({ type: 'keep', n: 1 }) + line({ type: 'skip' });
  writeFileSync(path, head + line({ type: 'keep', n: 2 }) + '{"type":"keep","partial":');
  const seen = [];
  const result = scanLines(path, { markers: markers('"keep"'), prefixAt: Buffer.byteLength(head),
    onLine: (text, offset) => seen.push([JSON.parse(text).n, offset]) });
  assert.deepEqual(seen, [[1, 0], [2, Buffer.byteLength(head)]]);
  const complete = head + line({ type: 'keep', n: 2 });
  assert.equal(result.bytes, Buffer.byteLength(complete));
  assert.equal(result.prefix, createHash('sha256').update(complete).digest('hex'));
  assert.equal(result.prefixAt, createHash('sha256').update(head).digest('hex'));
  assert.equal(scanLines(path, { prefixAt: 3 }).prefixAt, null, 'an unaligned boundary never matches');
  assert.equal(firstLine(path).n, 1);
});

test('scanLines enforces line and budget guards as scan-limit', t => {
  const path = join(temp(t), 'trace.jsonl');
  writeFileSync(path, filler(2048));
  assert.throws(() => scanLines(path, { maxLineBytes: 1024 }), /scan-limit/);
  assert.throws(() => scanLines(path, { budget: 1024 }), /scan-limit/);
});

const sid = '11111111-1111-4111-8111-111111111111';
const token = (thread, turn, response, input = 10, output = 2) => line({ type: 'token_usage_record', payload: {
  session_id: sid, thread_id: thread, root_turn_id: turn, response_id: response,
  usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output },
} });
const meta = (id, session = sid, extra = {}) => line({ type: 'session_meta', payload: { id, session_id: session, ...extra } });

test('Codex root over the old 32 MB limit is observed; children are selected by session_meta', { timeout: 120000 }, t => {
  const sessions = temp(t);
  const day = join(sessions, '2026', '12', '13');
  mkdirSync(day, { recursive: true });
  const rootPath = join(day, `rollout-${sid}.jsonl`);
  writeFileSync(rootPath, meta(sid) + token(sid, 'turn-0', 'r0'));
  fill(rootPath, 40 * 1024 * 1024);
  const reader = codexAdapter.open('/unused', { telemetry: { codex: { sessionsPath: sessions } } }, sid);
  const start = reader.readRoot(null);
  assert.deepEqual(start.telemetry, { status: 'observed', reason: null });
  const marker = { startedAt: new Date(Date.now() - 1000).toISOString(), eventCount: start.events.length,
    traceBytes: start.boundary.bytes, tracePrefix: start.boundary.prefix };

  appendFileSync(rootPath, line({ type: 'turn_context', payload: { model: 'model-x' } }) +
    line({ type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: 'secret' } }) +
    token(sid, 'turn-1', 'r1', 100, 5));
  // Forked subagent: copied parent history without token records, then its own tokens.
  const fork = join(day, 'rollout-fork.jsonl');
  writeFileSync(fork, meta('22222222-2222-4222-8222-222222222222', sid, { thread_source: 'subagent', forked_from_id: sid }));
  fill(fork, 8 * 1024 * 1024);
  appendFileSync(fork, token('22222222-2222-4222-8222-222222222222', 'turn-1', 's1', 30, 3));
  // Approval reviewer thread of the same session.
  writeFileSync(join(day, 'rollout-guardian.jsonl'), meta('33333333-3333-4333-8333-333333333333', sid,
    { thread_source: 'guardian_review' }) + token('33333333-3333-4333-8333-333333333333', 'turn-1', 'g1', 7, 1));
  // Another session modified after start: skipped from line 1 even with a matching turn id.
  writeFileSync(join(day, 'rollout-other.jsonl'), meta('44444444-4444-4444-8444-444444444444',
    '44444444-4444-4444-8444-444444444444') + token('44444444-4444-4444-8444-444444444444', 'turn-1', 'o1', 999, 999));
  // Legacy child without session_meta is still read with the old root-turn rule.
  writeFileSync(join(day, 'legacy-child.jsonl'), token('55555555-5555-4555-8555-555555555555', 'turn-1', 'l1', 4, 0));
  // Old child modified before start is not read.
  const old = join(day, 'old-child.jsonl');
  writeFileSync(old, token('66666666-6666-4666-8666-666666666666', 'turn-1', 'x1', 500, 0));
  utimesSync(old, new Date(0), new Date(0));

  const finish = reader.readRoot(marker);
  assert.equal(reader.verified(marker, finish), true);
  const capture = reader.collect(marker, finish);
  assert.deepEqual(capture.telemetry, { status: 'observed', reason: null });
  const selected = taskEvents(finish.events, capture.allEvents, marker.eventCount).map(sanitizeTokenEvent);
  assert.deepEqual(selected.map(event => event.payload.response_id).sort(), ['g1', 'l1', 'r1', 's1']);
  const roles = usageByRole(selected, sid);
  assert.equal(roles.root.total_tokens, 105);
  assert.equal(roles.subagents.total_tokens, 33 + 8 + 4);
  assert.deepEqual(reader.actions(marker, finish), [{ tool: 'shell', namespace: null, callId: 'c1', status: null }]);
  assert.equal(reader.model(marker, finish), 'model-x');
  assert.ok(!JSON.stringify(reader.actions(marker, finish)).includes('secret'));
});

test('Codex rewritten history before the boundary is trace-changed, not counted', t => {
  const sessions = temp(t);
  const rootPath = join(sessions, `rollout-${sid}.jsonl`);
  writeFileSync(rootPath, meta(sid) + token(sid, 'turn-0', 'r0'));
  const reader = codexAdapter.open('/unused', { telemetry: { codex: { sessionsPath: sessions } } }, sid);
  const start = reader.readRoot(null);
  const marker = { startedAt: new Date().toISOString(), eventCount: start.events.length,
    traceBytes: start.boundary.bytes, tracePrefix: start.boundary.prefix };
  writeFileSync(rootPath, meta(sid) + token(sid, 'turn-0', 'rX') + token(sid, 'turn-1', 'r1'));
  const finish = reader.readRoot(marker);
  assert.equal(reader.verified(marker, finish), false);
  assert.deepEqual(reader.collect(marker, finish).telemetry, { status: 'unavailable', reason: 'trace-changed' });
  const idle = codexAdapter.open('/unused', { telemetry: { codex: { sessionsPath: join(sessions, 'missing') } } }, sid);
  assert.deepEqual(idle.readRoot(null).telemetry, { status: 'unavailable', reason: 'trace-missing' });
});
