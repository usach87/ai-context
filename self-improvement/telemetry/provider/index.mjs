// Optional, built-in trace adapters. No vendor identity is required for a quality report.
// Keep persisted mode names stable for historical lifecycle records. A future adapter must
// provide a trustworthy start/finish boundary and normalized events before it can be registered.
import { codexAdapter } from '../codex.mjs';
import { claudeAdapter } from '../claude.mjs';

// Built-in registry. Each adapter owns its identity format and trace configuration.
const adapters = Object.freeze({ codex: codexAdapter, claude: claudeAdapter });

export function isReportMode(mode) {
  return mode === 'manual' || Object.hasOwn(adapters, mode);
}
export function detectedModes(env = process.env) {
  return Object.keys(adapters).filter(name => adapters[name].sessionId(env));
}
export function resolveReportMode(mode = 'auto', env = process.env) {
  if (mode === 'auto') {
    const matches = detectedModes(env);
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
  if (!Object.hasOwn(adapters, mode) || !adapters[mode].validSessionId(sessionId)) {
    throw Error('Invalid telemetry adapter or session identity');
  }
  return adapters[mode].open(root, config, sessionId);
}
