import { readFileSync } from 'node:fs';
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
