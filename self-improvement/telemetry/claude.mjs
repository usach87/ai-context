// Optional Claude Code trace adapter. Maps Claude Code session JSONL into the normalized
// token_usage_record contract used by the Codex adapter. Diagnostic only: missing or
// unverifiable data stays unknown, never zero.
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expandPath } from '../config.mjs';
import { classify, limits, markers, scanLines, unavailable as unknown, observeModel, modelObservation } from './stream.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const agentIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const messageIdPattern = /^[A-Za-z0-9_-]{1,256}$/;

function count(value) {
  if (value === undefined || value === null) { return 0; }
  if (!Number.isSafeInteger(value) || value < 0) { throw Error('trace-unreadable'); }
  return value;
}

/**
 * Normalize Anthropic usage. Codex semantics: input_tokens includes cached input,
 * reasoning_output_tokens is a subset of output_tokens, total = input + output.
 * Cache writes are counted as input; cache reads as cached input.
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') { throw Error('trace-unreadable'); }
  const cacheRead = count(usage.cache_read_input_tokens);
  const input = count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + cacheRead;
  const output = count(usage.output_tokens);
  const reasoning = Math.min(count(usage.output_tokens_details?.thinking_tokens), output);
  const total = input + output;
  if (!Number.isSafeInteger(total)) { throw Error('trace-unreadable'); }
  return { input_tokens: input, cached_input_tokens: cacheRead, output_tokens: output,
    reasoning_output_tokens: reasoning, total_tokens: total };
}

function isUsageRecord(record) {
  return record?.type === 'assistant' && record.message?.usage && record.message.model !== '<synthetic>';
}

/**
 * One event per API message. Claude Code writes one record per content block with the same
 * message id and usage; keep first-appearance order (stable start boundary) and the last usage.
 */
export function messageEvents(records, { sessionId, threadId, sidechain }) {
  const events = new Map();
  for (const record of records) {
    if (!isUsageRecord(record) || Boolean(record.isSidechain) !== sidechain || record.sessionId !== sessionId) {
      continue;
    }
    const id = record.message.id;
    if (typeof id !== 'string' || !messageIdPattern.test(id)) { throw Error('trace-unreadable'); }
    const thread = sidechain ? (threadId ?? record.agentId ?? `${sessionId}:sidechain`) : sessionId;
    if (typeof thread !== 'string' || !(thread === sessionId || agentIdPattern.test(thread) ||
        thread === `${sessionId}:sidechain`)) {
      throw Error('trace-unreadable');
    }
    events.set(`${thread}:${id}`, { type: 'token_usage_record', payload: {
      session_id: sessionId, thread_id: thread, root_turn_id: sessionId, response_id: id,
      usage: normalizeUsage(record.message.usage),
    } });
  }
  return [...events.values()];
}

/** Subagents started by the root session after the start boundary (Agent tool results). */
export function launchedAgents(records, startCount) {
  const ids = new Set();
  for (const record of records.slice(startCount)) {
    const id = record?.type === 'user' && !record.isSidechain ? record.toolUseResult?.agentId : undefined;
    if (id === undefined) { continue; }
    if (typeof id !== 'string' || !agentIdPattern.test(id)) { throw Error('trace-unreadable'); }
    ids.add(id);
  }
  return [...ids].sort();
}

export function toolActions(records, startCount) {
  const seen = new Set();
  const actions = [];
  for (const record of records.slice(startCount)) {
    if (record?.type !== 'assistant' || record.isSidechain || !Array.isArray(record.message?.content)) { continue; }
    for (const item of record.message.content) {
      if (item?.type !== 'tool_use' || typeof item.name !== 'string' || seen.has(item.id)) { continue; }
      seen.add(item.id);
      actions.push({ tool: item.name, namespace: null, callId: typeof item.id === 'string' ? item.id : null, status: null });
    }
  }
  return actions;
}

export function modelFromRecords(records) {
  const models = new Set(records.filter(record => isUsageRecord(record) && !record.isSidechain)
    .map(record => record.message.model).filter(value => typeof value === 'string' && value.trim()));
  return models.size === 1 ? [...models][0] : null;
}

function findSessionFile(projects, sessionId) {
  // Claude Code stores the root session at <projects>/<project-slug>/<sessionId>.jsonl.
  const matches = readdirSync(projects, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink())
    .map(entry => join(entry.name, sessionId + '.jsonl'))
    .filter(name => existsSync(join(projects, name)));
  if (matches.length !== 1) { throw Error(matches.length ? 'trace-ambiguous' : 'trace-missing'); }
  return matches[0];
}

// Streaming reader: only assistant records and subagent launch results are parsed; the start
// boundary is a byte offset with the SHA-256 of the bytes before it.
const rootMarkers = markers('"type":"assistant"', '"agentId"');
const childMarkers = markers('"type":"assistant"');

export function readRootTrace(projects, sessionId, marker = null, { probe = false } = {}) {
  try {
    const name = findSessionFile(projects, sessionId);
    const boundary = marker?.traceBytes ?? null;
    const usageRecords = [];
    const tail = [];
    const models = new Set();
    const scan = scanLines(join(projects, name), { markers: rootMarkers, prefixAt: boundary, onLine: (line, offset) => {
      const record = JSON.parse(line);
      if (isUsageRecord(record)) {
        usageRecords.push(record);
        if (probe && !record.isSidechain && record.sessionId === sessionId) { observeModel(models, record.message.model); }
      }
      if (boundary !== null && offset >= boundary) { tail.push(record); }
    } });
    return { name, bytes: scan.bytes, events: messageEvents(usageRecords, { sessionId, sidechain: false }), tail,
      boundary: { bytes: scan.bytes, prefix: scan.prefix }, prefixAtMarker: scan.prefixAt,
      telemetry: { status: 'observed', reason: null },
      ...(probe ? { modelObservation: modelObservation(models) } : {}) };
  } catch (error) {
    return { events: [], tail: [], telemetry: unknown(classify(error)) };
  }
}

export function collectTaskTrace(projects, sessionId, marker, root) {
  try {
    if (root.telemetry.status !== 'observed') { return { allEvents: [], telemetry: root.telemetry }; }
    if (!marker.tracePrefix || root.prefixAtMarker !== marker.tracePrefix || root.events.length < marker.eventCount) {
      throw Error('trace-changed');
    }
    if (root.events.length === marker.eventCount) { return { allEvents: [], telemetry: unknown('no-events') }; }
    const allEvents = root.events.slice();
    // Legacy layout: sidechain records inside the root file. Only records after the boundary count.
    allEvents.push(...messageEvents(root.tail, { sessionId, sidechain: true }));
    // Current layout: <project>/<sessionId>/subagents/agent-<agentId>.jsonl, attributed to the task
    // only when the root session launched the agent after the start boundary.
    const directory = join(projects, dirname(root.name), sessionId, 'subagents');
    let bytes = root.bytes;
    let files = 1;
    for (const agentId of launchedAgents(root.tail, 0)) {
      const path = join(directory, `agent-${agentId}.jsonl`);
      if (!existsSync(path)) { continue; }
      if (lstatSync(path).isSymbolicLink()) { throw Error('trace-unreadable'); }
      if (++files > limits.maxScanFiles) { throw Error('scan-limit'); }
      const records = [];
      const scan = scanLines(path, { markers: childMarkers, budget: limits.maxTaskBytes - bytes,
        onLine: line => { records.push(JSON.parse(line)); } });
      bytes += scan.bytes;
      allEvents.push(...messageEvents(records, { sessionId, threadId: agentId, sidechain: true }));
    }
    return { allEvents, telemetry: { status: 'observed', reason: null } };
  } catch (error) { return { allEvents: [], telemetry: unknown(classify(error)) }; }
}

export const claudeAdapter = Object.freeze({
  validSessionId(id) { return typeof id === 'string' && uuid.test(id); },
  sessionId(env) {
    const id = env.CLAUDE_CODE_SESSION_ID;
    return this.validSessionId(id) ? id : null;
  },
  open(root, config, sessionId) {
    const projects = expandPath(config.telemetry?.claude?.projectsPath ?? '~/.claude/projects', root);
    return {
      readRoot: (marker, options) => readRootTrace(projects, sessionId, marker, options),
      collect: (marker, trace) => collectTaskTrace(projects, sessionId, marker, trace),
      verified: (marker, trace) => trace.telemetry.status === 'observed' && Boolean(marker.tracePrefix) &&
        trace.prefixAtMarker === marker.tracePrefix,
      actions: (marker, trace) => toolActions(trace.tail, 0),
      model: (marker, trace) => modelFromRecords(trace.tail),
    };
  },
});
