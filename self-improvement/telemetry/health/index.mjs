import { version } from '../../version.mjs';
import { detectedModes, resolveReportMode, sessionForMode, openTelemetryAdapter } from '../provider/index.mjs';
import { taskEvents, sumUsage } from '../codex.mjs';
import { safeText } from '../../storage/project-records.mjs';
import { readBase, readCommittedRecords } from '../../triggers/base.mjs';
import { triggerPolicy } from '../../triggers/policy.mjs';

const modelLabel = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const safeModel = value => {
  if (typeof value !== 'string' || !modelLabel.test(value)) { return null; }
  try { return safeText(100)(value); } catch { return null; }
};
const stopped = (mode, reason, status = 'NOT_READY') => ({
  mode, status, reason, rootTrace: 'not-verified', boundary: 'not-verified',
  model: { status: 'unknown', value: null, matchesExpected: null },
  rootTokenEvents: { status: 'unknown', count: null },
  taskIntegrity: 'not-verified', subagentAttribution: 'not-verified',
});

export function probeSession(project, { mode = 'auto', model, env = process.env } = {}) {
  const resolved = resolveReportMode(mode, env);
  if (!project.config.modules.selfImprovement || project.config.telemetry?.enabled === false) {
    return stopped(resolved, 'configured-off');
  }
  if (resolved === 'manual') {
    const reason = mode === 'manual' ? 'manual-mode' :
      detectedModes(env).length > 1 ? 'ambiguous-session' : 'session-not-detected';
    return stopped(resolved, reason);
  }
  let session;
  try { session = sessionForMode(resolved, env); }
  catch { return stopped(resolved, 'session-not-detected'); }
  const adapter = openTelemetryAdapter(resolved, project.root, project.config, session);
  const trace = adapter.readRoot(null, { probe: true });
  if (trace.telemetry.status !== 'observed') {
    return { ...stopped(resolved, trace.telemetry.reason, 'INCONCLUSIVE'), rootTrace: 'unavailable' };
  }

  // This is a readable current boundary, not a verified task start/finish pair.
  const boundary = Number.isSafeInteger(trace.boundary?.bytes) && trace.boundary.bytes > 0 &&
    /^[a-f0-9]{64}$/.test(trace.boundary.prefix ?? '') ? 'available' : 'empty';
  const observation = trace.modelObservation ?? { status: 'missing', value: null };
  const observed = observation.status === 'observed' ? safeModel(observation.value) : null;
  const modelStatus = observation.status === 'observed' && observed === null ? 'invalid' : observation.status;
  const matchesExpected = model === undefined || observed === null ? null : observed === model;
  let rootTokenEvents = { status: 'not-observed', count: 0 };
  try {
    if (trace.events.length) {
      if (trace.events.some(event => !event.payload?.thread_id || !event.payload?.root_turn_id ||
          !event.payload?.response_id)) { throw Error('Invalid event identity'); }
      const selected = taskEvents(trace.events, trace.events, 0);
      if (!selected.length) { throw Error('Invalid events'); }
      sumUsage(selected);
      rootTokenEvents = { status: 'observed', count: selected.length };
    }
  } catch { rootTokenEvents = { status: 'invalid', count: null }; }
  const reason = boundary !== 'available' ? 'empty-trace' :
    modelStatus !== 'observed' ? 'model-' + modelStatus :
      matchesExpected === false ? 'model-mismatch' :
        rootTokenEvents.status === 'invalid' ? 'invalid-token-events' : null;
  return { mode: resolved, status: reason === null ? 'READY' :
    reason === 'model-mismatch' ? 'NOT_READY' : 'INCONCLUSIVE',
  reason, rootTrace: 'readable', boundary, model: { status: modelStatus, value: observed, matchesExpected },
  rootTokenEvents, taskIntegrity: 'not-verified', subagentAttribution: 'not-verified' };
}

const increment = (counts, key) => { counts[key] = (counts[key] ?? 0) + 1; };
export function summarizeReports(records, expectedModel) {
  const counts = { reports: 0, bySource: Object.create(null), byReason: Object.create(null),
    observedTelemetry: 0, knownUsage: 0, knownModel: 0, currentVersionModelReports: 0 };
  const cohorts = new Map();
  for (const { kind, record } of records.values()) {
    if (kind !== 'report') { continue; }
    counts.reports++;
    increment(counts.bySource, record.source ?? 'unknown');
    increment(counts.byReason, record.telemetry?.reason ??
      (record.telemetry?.status === 'observed' ? 'observed' : 'unknown'));
    if (record.telemetry?.status === 'observed') { counts.observedTelemetry++; }
    if (Number.isSafeInteger(record.usage?.total_tokens) && record.usage.total_tokens >= 0) { counts.knownUsage++; }
    const model = safeModel(record.configuration?.model);
    if (model) { counts.knownModel++; }
    if (!model || record.source !== 'interactive-session' || record.configuration?.aiContextVersion !== version ||
        (expectedModel !== undefined && model !== expectedModel)) { continue; }
    counts.currentVersionModelReports++;
    if (!record.task?.category || !record.task?.complexity) { continue; }
    const key = JSON.stringify([model, record.task.category, record.task.complexity]);
    if (!cohorts.has(key)) { cohorts.set(key, new Set()); }
    cohorts.get(key).add(record.issue);
  }
  return { ...counts, currentVersionCohorts: cohorts.size,
    largestCurrentVersionCohortDistinctTasks: Math.max(0, ...[...cohorts.values()].map(tasks => tasks.size)) };
}

function history(project, { base, model }) {
  if (!project.config.modules.selfImprovement || !project.config.storage.project?.enabled) {
    return { status: 'UNAVAILABLE', reason: 'project-storage-disabled' };
  }
  try {
    const policy = triggerPolicy(project.config);
    if (!base && !policy.enabled) { return { status: 'UNAVAILABLE', reason: 'no-committed-base-selected' }; }
    const { commit, records } = base ? readCommittedRecords(project.root, project.config.projectId, base) :
      readBase(project, policy);
    return { status: 'AVAILABLE', provenance: 'project-reported', baseCommit: commit,
      ...summarizeReports(records, model) };
  } catch { return { status: 'UNAVAILABLE', reason: 'base-unavailable-or-invalid' }; }
}

export function telemetryHealth(project, options = {}) {
  return { schemaVersion: 1, aiContextVersion: version,
    session: probeSession(project, options), history: history(project, options),
    monitoring: { status: 'NOT_ASSESSED', reason: 'requires-activation-and-comparable-cohorts' } };
}

function parseArgs(args) {
  const usage = 'Use telemetry health [--mode=auto|manual|codex|claude] [--model=NAME] [--base=SHA] [--require-ready]';
  if (args[0] !== 'health') { throw Error(usage); }
  const options = {};
  for (const arg of args.slice(1)) {
    if (arg === '--require-ready' && !Object.hasOwn(options, 'requireReady')) { options.requireReady = true; continue; }
    const match = /^--(mode|model|base)=(.+)$/.exec(arg);
    if (!match || Object.hasOwn(options, match[1])) { throw Error(usage); }
    options[match[1]] = match[2];
  }
  if (options.model !== undefined && !safeModel(options.model) || options.base !== undefined && !sha.test(options.base)) {
    throw Error('Invalid model identifier or full base commit SHA');
  }
  return options;
}

export function runCli(project) {
  const options = parseArgs(process.argv.slice(2));
  const result = telemetryHealth(project, options);
  console.log(JSON.stringify(result, null, 2));
  if (options.requireReady && result.session.status !== 'READY') { process.exitCode = 1; }
}
