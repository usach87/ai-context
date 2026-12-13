import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expandPath } from '../config.mjs';
const fields = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'];

export function readSessionRecords(path) {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

export function sessionEvents(records, sessionId) {
  return records
    .filter(event => event.type === 'token_usage_record' && event.payload?.session_id === sessionId);
}

export function toolActions(records, startCount) {
  return records.slice(startCount).filter(event => event.type === 'response_item')
    .map(event => event.payload).filter(item =>
      ['function_call', 'custom_tool_call'].includes(item?.type))
    .map(item => ({ tool: item.name, namespace: item.namespace ?? null,
      callId: item.call_id ?? null, status: item.status ?? null }));
}

export function taskEvents(rootEvents, allEvents, startCount) {
  const root = rootEvents.slice(startCount);
  const turnIds = new Set(root.map(event => event.payload?.root_turn_id).filter(Boolean));
  const eventKey = event => `${event.payload?.thread_id}:${event.payload?.response_id}`;
  const seen = new Set(rootEvents.slice(0, startCount).map(eventKey));
  return allEvents.filter(event => {
    const payload = event.payload;
    const key = eventKey(event);
    if (event.type !== 'token_usage_record' || !turnIds.has(payload?.root_turn_id) ||
        !payload?.thread_id || !payload?.response_id || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function sumUsage(events) {
  const usage = Object.fromEntries(fields.map(field => [field, 0]));
  for (const event of events) {
    for (const field of fields) {
      const value = event.payload?.usage?.[field];
      if (!Number.isSafeInteger(value) || value < 0) {
        throw Error('Invalid token usage field: ' + field);
      }
      usage[field] += value;
      if (!Number.isSafeInteger(usage[field])) { throw Error('Token usage overflow'); }
    }
  }
  return usage;
}


export function sanitizeTokenEvent(event) {
  const p = event.payload;
  return { type: 'token_usage_record', payload: {
    session_id: p.session_id ?? null, thread_id: p.thread_id, root_turn_id: p.root_turn_id,
    response_id: p.response_id, usage: Object.fromEntries(fields.map(field => [field, p.usage[field]])),
  } };
}

export function usageByRole(events, sessionId) {
  const root = events.filter(event => event.payload.thread_id === sessionId);
  const children = events.filter(event => event.payload.thread_id !== sessionId);
  return { root: root.length ? sumUsage(root) : null, subagents: children.length ? sumUsage(children) : null };
}

// Optional diagnostic telemetry: never interpret observed records as a complete task bill.
export const maxTraceBytes = 32 * 1024 * 1024;
export const maxScanBytes = 64 * 1024 * 1024;
export const maxScanFiles = 512;
const unavailable = reason => ({ status: 'unavailable', reason });
export const tracePrefix = records => createHash('sha256').update(JSON.stringify(records)).digest('hex');

export function traceFile(path, budget) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) { throw Error('trace-unreadable'); }
  if (stat.size > maxTraceBytes || stat.size > budget) { throw Error('scan-limit'); }
  const raw = readFileSync(path, 'utf8');
  const bytes = Buffer.byteLength(raw);
  if (bytes > maxTraceBytes || bytes > budget) { throw Error('scan-limit'); }
  return { records: raw.split('\n').filter(Boolean).map(line => JSON.parse(line)), bytes };
}
export function classify(error) {
  return ['trace-missing', 'trace-ambiguous', 'trace-changed', 'scan-limit', 'trace-unreadable'].includes(error.message) ?
    error.message : 'trace-unreadable';
}
export function readRootTrace(sessions, sessionId) {
  try {
    const names = readdirSync(sessions, { recursive: true }).filter(name => name.endsWith(sessionId + '.jsonl'));
    if (names.length !== 1) { throw Error(names.length ? 'trace-ambiguous' : 'trace-missing'); }
    const name = names[0];
    const { records, bytes } = traceFile(join(sessions, name), maxTraceBytes);
    return { name, records, bytes, events: sessionEvents(records, sessionId).filter(event => event.payload?.thread_id === sessionId),
      telemetry: { status: 'observed', reason: null } };
  } catch (error) {
    return { records: [], events: [], telemetry: unavailable(error.code === 'ENOENT' ? 'trace-missing' : classify(error)) };
  }
}
export function collectTaskTrace(sessions, sessionId, marker, root) {
  try {
    if (root.telemetry.status !== 'observed') { return { allEvents: [], telemetry: root.telemetry }; }
    if (marker.tracePrefix && (root.records.length < marker.recordCount ||
        tracePrefix(root.records.slice(0, marker.recordCount)) !== marker.tracePrefix)) {
      throw Error('trace-changed');
    }
    if (root.events.length < marker.eventCount) { throw Error('trace-changed'); }
    const turnIds = new Set(root.events.slice(marker.eventCount).map(event => event.payload?.root_turn_id));
    const allEvents = root.events.slice();
    let bytes = root.bytes, count = 1;
    if (!turnIds.size) { return { allEvents: [], telemetry: unavailable('no-events') }; }
    // Read only traces modified near/after start; older history cannot contain newly appended responses.
    // This is still best effort, especially with reused agents or buffered events.
    const cutoff = Date.parse(marker.startedAt) - 2000;
    for (const name of readdirSync(sessions, { recursive: true }).filter(name => name.endsWith('.jsonl')).sort()) {
      if (name === root.name) { continue; }
      const path = join(sessions, name);
      if (lstatSync(path).mtimeMs < cutoff) { continue; }
      if (++count > maxScanFiles) { throw Error('scan-limit'); }
      const trace = traceFile(path, maxScanBytes - bytes);
      bytes += trace.bytes;
      for (const event of trace.records) {
        if (event.type === 'token_usage_record' && turnIds.has(event.payload?.root_turn_id)) { allEvents.push(event); }
      }
    }
    const candidates = allEvents.filter(event => turnIds.has(event.payload?.root_turn_id));
    if (candidates.some(event => !event.payload?.root_turn_id || !event.payload?.thread_id || !event.payload?.response_id)) {
      throw Error('trace-unreadable');
    }
    const selected = taskEvents(root.events, allEvents, marker.eventCount);
    sumUsage(selected);
    if (!selected.length) { return { allEvents: [], telemetry: unavailable('no-events') }; }
    return { allEvents, telemetry: { status: 'observed', reason: null } };
  } catch (error) { return { allEvents: [], telemetry: unavailable(classify(error)) }; }
}

export function modelFromRecords(records) {
  const models = new Set(records.filter(record => record.type === 'turn_context')
    .map(record => record.payload?.model).filter(value => typeof value === 'string' && value.trim()));
  return models.size === 1 ? [...models][0] : null;
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const codexAdapter = Object.freeze({
  validSessionId(id) { return typeof id === 'string' && uuid.test(id); },
  sessionId(env) {
    const id = env.CODEX_SESSION_ID ?? env.CODEX_THREAD_ID;
    return this.validSessionId(id) ? id : null;
  },
  open(root, config, sessionId) {
    const sessions = expandPath(config.telemetry?.codex?.sessionsPath ?? '~/.codex/sessions', root);
    return {
      readRoot: () => readRootTrace(sessions, sessionId),
      collect: (marker, trace) => collectTaskTrace(sessions, sessionId, marker, trace),
      prefix: tracePrefix,
      actions: toolActions,
      model: modelFromRecords,
    };
  },
});
