// Optional, built-in trace adapters. No vendor identity is required for a quality report.
// Keep persisted mode names stable for historical lifecycle records. A future adapter must
// provide a trustworthy start/finish boundary and normalized events before it can be registered.
import { expandPath } from '../config.mjs';
import { readRootTrace, collectTaskTrace, tracePrefix, toolActions, modelFromRecords } from './codex.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const adapters = Object.freeze({
  codex: Object.freeze({
    sessionId(env) {
      const id = env.CODEX_SESSION_ID ?? env.CODEX_THREAD_ID;
      return uuid.test(id ?? '') ? id : null;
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
  }),
});

export function isReportMode(mode) {
  return mode === 'manual' || Object.hasOwn(adapters, mode);
}
export function resolveReportMode(mode = 'auto', env = process.env) {
  if (mode === 'auto') {
    const matches = Object.keys(adapters).filter(name => adapters[name].sessionId(env));
    // Ambiguous or unrecognized environment: quality-only report, never guess identity.
    return matches.length === 1 ? matches[0] : 'manual';
  }
  if (!isReportMode(mode)) { throw Error('Invalid report mode'); }
  return mode;
}
export function sessionForMode(mode, env = process.env) {
  if (mode === 'manual') { return null; }
  if (!Object.hasOwn(adapters, mode)) { throw Error('Invalid report mode'); }
  const id = adapters[mode].sessionId(env);
  if (!id) { throw Error('No active session for the selected telemetry adapter; use --mode=manual for unknown usage'); }
  return id;
}
export function openTelemetryAdapter(mode, root, config, sessionId) {
  if (mode === 'manual') { return null; }
  if (!Object.hasOwn(adapters, mode) || !uuid.test(sessionId ?? '')) {
    throw Error('Invalid telemetry adapter or session identity');
  }
  return adapters[mode].open(root, config, sessionId);
}
