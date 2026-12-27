import { readFileSync } from 'node:fs';
import { captureCodeEvidence } from '../feedback/code-evidence.mjs';
import { recordUsage, taskEvents, sumUsage, readSessionRecords, sessionEvents, toolActions,
  sanitizeTokenEvent, usageByRole } from '../telemetry/index.mjs';
import { resolveReportMode, sessionForMode, openTelemetryAdapter } from '../telemetry/provider/index.mjs';
import { archiveRun, captureConfiguration, newRunId, normalizeOutcome,
  normalizeTask, preserveLatest, readArchivedRun, runIdFor } from './report-v2/index.mjs';

export { taskEvents, sumUsage, readSessionRecords, sessionEvents, toolActions };
import { asStorage } from '../storage/index.mjs';
import { taskKey, cliTaskKey } from '../identity.mjs';
import { version } from '../version.mjs';
import { hash } from '../learning/index.mjs';
import { repositoryBaseline } from '../review/index.mjs';
import { taskInput } from '../evaluation/index.mjs';
import { startTrial, finishTrial } from '../evaluation/integrity.mjs';

export function validateDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    throw Error('Task details must be a JSON object');
  }
  for (const key of ['delegations', 'findings', 'checks', 'decisions', 'commands', 'paths']) {
    if (details[key] !== undefined && !Array.isArray(details[key])) {
      throw Error('Task details field must be an array: ' + key);
    }
  }
  for (const path of details.paths ?? []) {
    if (typeof path !== 'string') {
      throw Error('Task paths must be strings');
    }
  }
  for (const command of details.commands ?? []) {
    if (typeof command?.command !== 'string' || typeof command?.result !== 'string') {
      throw Error('Each command must include command and result strings');
    }
  }
  const required = {
    delegations: ['role', 'scope', 'result'],
    findings: ['id', 'role', 'summary'],
    checks: ['name', 'result'],
    decisions: ['findingId', 'status', 'reason'],
  };
  for (const [key, fields] of Object.entries(required)) {
    for (const item of details[key] ?? []) {
      if (fields.some(field => typeof item?.[field] !== 'string')) {
        throw Error(`Each ${key} item must include: ${fields.join(', ')}`);
      }
    }
  }
  const decisionStatuses = ['accepted', 'rejected', 'needs-investigation', 'escalated'];
  if ((details.decisions ?? []).some(item => !decisionStatuses.includes(item.status))) {
    throw Error('Invalid Root decision status');
  }
  return details;
}

export function finishTask({ state, issue, sessionId, events, allEvents = events,
  summary, details = {}, actions = [], status = 'completed', model = null, source = 'interactive-session', pendingKey, telemetry, codeEvidence, experiment }) {
  taskKey(issue);
  const store = asStorage(state);
  const markerPath = `issue-${issue}-active.json`;
  const marker = JSON.parse(store.read(markerPath));
  if (marker.sessionId !== sessionId || (marker.source ?? 'interactive-session') !== source || marker.issue !== issue || (!telemetry || telemetry.status === 'observed') && events.length < marker.eventCount) {
    throw Error('Issue marker does not match this session');
  }
  if (marker.configuration?.aiContextVersion && marker.configuration.aiContextVersion !== version) {
    throw Error('Package version changed during task; restore the original version before finishing');
  }
  const selected = telemetry && telemetry.status !== 'observed' ? [] : taskEvents(events, allEvents, marker.eventCount).map(sanitizeTokenEvent);
  validateDetails(details);
  const task = normalizeTask(marker.task);
  const outcome = normalizeOutcome(task, details.outcome);
  const runId = runIdFor(marker);
  const configuration = { ...(marker.configuration ?? { baseCommit: null, instructionsHash: null }),
    model: model ?? null, aiContextVersion: marker.configuration?.aiContextVersion ?? null };
  const usage = sumUsage(selected);
  const recordedAt = new Date().toISOString();
  let report = {
    schemaVersion: 2, runId, task, outcome, configuration,
    issue, taskId: typeof issue === 'number' ? 'issue-' + issue : issue.slice(5),
    githubIssue: typeof issue === 'number' && !marker.evaluationPlan ? issue : null, summary, status, recordedAt, source, sessionId,
    startedAt: marker.startedAt, usage: selected.length ? usage : null, usageScope: 'root-and-subagents',
    eventCount: selected.length, usageByRole: usageByRole(selected, sessionId),
    delegations: details.delegations ?? [], findings: details.findings ?? [],
    checks: details.checks ?? [], decisions: details.decisions ?? [],
    commands: details.commands ?? [], paths: details.paths ?? [], actions,
    ...(telemetry ? { telemetry } : {}),
    ...(codeEvidence ? { codeEvidence } : {}),
    ...(experiment ? { experiment } : {}),
  };
  let eventsText = selected.map(event => JSON.stringify(event)).join('\n') +
    (selected.length ? '\n' : '');
  const archived = readArchivedRun(state, issue, runId);
  if (archived) {
    if (archived.report.sessionId !== sessionId || archived.report.issue !== issue) {
      throw Error('Archived run does not match this session');
    }
    report = archived.report;
    eventsText = archived.eventsText;
  }
  // Managed tasks freeze the exact report and telemetry before touching the archive.
  // Recovery can complete these writes without rereading a moving provider trace.
  const prepared = { report, eventsText };
  if (pendingKey) {
    store.writeOnce(pendingKey, JSON.stringify({ ...prepared, checksum: hash(prepared) }) + '\n');
  }
  return completePreparedRun(state, issue, runId, prepared);
}

export function completePreparedRun(state, issue, runId, prepared) {
  taskKey(issue);
  const store = asStorage(state);
  const { report, eventsText } = prepared;
  if (report?.schemaVersion !== 2 || report.issue !== issue || report.runId !== runId ||
      typeof eventsText !== 'string') { throw Error('Prepared report identity mismatch'); }
  const markerPath = 'issue-' + issue + '-active.json';
  const marker = store.exists(markerPath) ? JSON.parse(store.read(markerPath)) : null;
  const reportText = JSON.stringify(report, null, 2) + '\n';
  const archived = readArchivedRun(state, issue, runId);
  if (archived && (JSON.stringify(archived.report, null, 2) + '\n' !== reportText || archived.eventsText !== eventsText)) {
    throw Error('Prepared report conflicts with immutable archive');
  }
  if (!marker || runIdFor(marker) !== runId) {
    if (archived) { return archived.report; }
    throw Error('No matching active marker for prepared report');
  }
  if (marker.issue !== issue || marker.sessionId !== report.sessionId ||
      (marker.source ?? 'interactive-session') !== report.source ||
      report.startedAt !== marker.startedAt ||
      (marker.configuration?.aiContextVersion && marker.configuration.aiContextVersion !== version)) {
    throw Error('Prepared report does not match active marker or package version');
  }
  if (!archived) {
    preserveLatest(state, issue);
    archiveRun(state, issue, runId, reportText, eventsText);
  }
  store.write('issue-' + issue + '-report.json', reportText);
  store.write('issue-' + issue + '-events.jsonl', eventsText);
  recordUsage(state, { issue, runId, recordedAt: report.recordedAt, status: report.status,
    totalTokens: report.usage?.total_tokens ?? null, source: report.source,
    sessionId: report.sessionId, startedAt: marker.startedAt, usageScope: 'root-and-subagents',
    ...(report.telemetry ? { telemetry: report.telemetry } : {}) });
  store.remove(markerPath);
  return report;
}

function value(name) {
  return process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

// Called under the reporting lock by either CLI or Lifecycle Manager.
export function executeReport({ root, config, store: state }, options) {
    const { action, issue, expectedRunId, pendingKey } = options;
    taskKey(issue);
    if (!['start', 'finish'].includes(action)) { throw Error('Use report start|finish with a task identity'); }
    const mode = resolveReportMode(options.mode);
    const manual = mode === 'manual';
    const source = manual ? 'manual' : 'interactive-session';
    const sessionId = sessionForMode(mode);
    const plan = options.plan;
    if (expectedRunId !== undefined && (!/^[a-f0-9-]{36}$/.test(expectedRunId) || plan)) { throw Error('Invalid managed run ID or evaluation plan'); }
    if (expectedRunId === undefined && !plan && action === 'start' && state.exists('lifecycle/runs')) {
      for (const name of state.list('lifecycle/runs').filter(name => /^[a-f0-9-]{36}\.json$/.test(name))) {
        const run = JSON.parse(state.read('lifecycle/runs/' + name));
        if (['STARTING', 'RUNNING', 'ABANDONING'].includes(run.state) &&
            (run.issue === issue || (!manual && run.sessionId === sessionId))) {
          throw Error('An unfinished Lifecycle Manager run owns this task or session');
        }
      }
    }
    const projectStore = state;
    if (plan) {
      if (manual) { throw Error('Evaluation trials require a supported interactive trace adapter with actual session/model evidence'); }
      if (!/^[a-f0-9]{64}$/.test(plan)) { throw Error('Invalid evaluation plan ID'); }
      state = state.scope('learning/evaluations/runs/' + plan);
    }
    const adapter = openTelemetryAdapter(mode, root, config, sessionId);
    const disabled = config.telemetry?.enabled === false;
    // Adapters stream their traces; the start boundary is a byte offset plus a SHA-256 prefix.
    const readTrace = marker => manual || (disabled && !plan) ? { events: [], telemetry: {
      status: disabled ? 'disabled' : 'unavailable', reason: disabled ? 'configured-off' : 'manual-mode',
    } } : adapter.readRoot(marker);
    state.mkdir();
    const markerPath = `issue-${issue}-active.json`;
    if (action === 'start') {
      if (state.exists(markerPath)) {
        throw Error('Issue already has an active marker');
      }
      for (const name of state.list().filter(name => /^issue-.*-active\.json$/.test(name))) {
        const active = JSON.parse(state.read(name));
        if (!manual && active.sessionId === sessionId) {
          throw Error('Another Issue is already active in this session');
        }
      }
      const rootTrace = readTrace(null);
      const { events } = rootTrace;
      const task = normalizeTask(options.task ?? {});
      const configuration = captureConfiguration(root);
      let experimentStart;
      if (plan) {
        const plans = 'learning/evaluations/plans';
        const candidates = projectStore.exists(plans) ? projectStore.list(plans).filter(name => name.endsWith('.json'))
          .map(name => JSON.parse(projectStore.read(plans + '/' + name))).filter(item => item.planId === plan) : [];
        if (candidates.length !== 1) { throw Error('Evaluation plan not found or ambiguous'); }
        const { planId, ...payload } = candidates[0];
        if (hash(payload) !== planId || payload.aiContextVersion !== version) { throw Error('Invalid frozen evaluation plan'); }
        if ((payload.instructionsHashVersion ?? 1) !== (configuration.instructionsHashVersion ?? 1)) {
          throw Error('Evaluation plan uses another instruction fingerprint version; prepare a new experiment');
        }
        const slot = payload.tasks.flatMap(item => ['baseline', 'candidate'].map(arm => ({ item, arm })))
          .find(({ item, arm }) => item.issues[arm] === issue);
        if (!slot || repositoryBaseline(root) !== payload[slot.arm + 'Commit'] ||
            configuration.instructionsHash !== payload.instructionHashes[slot.arm] ||
            JSON.stringify(task) !== JSON.stringify(taskInput(candidates[0], slot.item))) {
          throw Error('Evaluation slot, clean checkout, task criteria or package version mismatch');
        }
        if (payload.hardening) { experimentStart = startTrial(root, candidates[0], slot.arm, options.trialContext); }
      } else if (task.category?.startsWith('evaluation:')) {
        throw Error('Evaluation tasks require --evaluation-plan');
      }
      const marker = { issue, sessionId, source, runId: expectedRunId ?? newRunId(), task, configuration, evaluationPlan: plan ?? null,
        ...(expectedRunId ? { managed: true } : {}),
        ...(experimentStart ? { experimentStart } : {}),
        startedAt: new Date().toISOString(), eventCount: events.length,
        telemetry: disabled ? { status: 'disabled', reason: 'configured-off' } : rootTrace.telemetry,
        ...(rootTrace.telemetry.status === 'observed' ?
          { traceBytes: rootTrace.boundary.bytes, tracePrefix: rootTrace.boundary.prefix } : {}) };
      state.create(markerPath, JSON.stringify(marker) + '\n');
      return marker;
    } else {
      const marker = JSON.parse(state.read(markerPath));
      if ((marker.evaluationPlan ?? null) !== (plan ?? null)) { throw Error('Evaluation plan changed'); }
      const rootTrace = readTrace(marker);
      const { events } = rootTrace;
      const verified = rootTrace.telemetry.status === 'observed' && adapter.verified(marker, rootTrace);
      let experiment;
      if (plan) {
        const paths = 'learning/evaluations/plans';
        const matches = projectStore.list(paths).map(name => JSON.parse(projectStore.read(paths + '/' + name))).filter(item => item.planId === plan);
        if (matches.length !== 1) { throw Error('Evaluation plan not found or ambiguous'); }
        const { planId, ...payload } = matches[0];
        if (hash(payload) !== planId || payload.aiContextVersion !== version) { throw Error('Invalid frozen evaluation plan'); }
        const slot = payload.tasks.flatMap(item => ['baseline','candidate'].map(arm => ({ item, arm }))).find(({ item, arm }) => item.issues[arm] === issue);
        if (!slot) { throw Error('Evaluation slot mismatch'); }
        if (payload.hardening) { experiment = finishTrial(root, matches[0], slot.arm, options.trialContext, marker.experimentStart); }
      }
      // A missing start boundary cannot be reconstructed later. Preserve quality evidence
      // and leave tokens unknown instead of blocking the task or counting earlier work.
      const capture = disabled ? { allEvents: [], telemetry: { status: 'disabled', reason: 'configured-off' } } :
        marker.telemetry && marker.telemetry.status !== 'observed' ?
        { allEvents: [], telemetry: marker.telemetry } :
        rootTrace.telemetry.status === 'observed' ? adapter.collect(marker, rootTrace) :
          { allEvents: [], telemetry: rootTrace.telemetry };
      if (marker.managed ? marker.runId !== expectedRunId : expectedRunId !== undefined) {
        throw Error('Managed task must be finished through its Lifecycle Manager run ID');
      }
      return finishTask({ state, issue, sessionId, events, allEvents: capture.allEvents, telemetry: capture.telemetry,
        summary: options.summary ?? '', details: options.details ?? {},
        actions: !disabled && marker.telemetry?.status === 'observed' && verified ? adapter.actions(marker, rootTrace) : [],
        model: (marker.telemetry?.status === 'observed' || plan) && verified ? adapter.model(marker, rootTrace) : null,
        status: options.status ?? 'completed', source, pendingKey, experiment,
        codeEvidence: !plan && config.storage.project?.enabled ? captureCodeEvidence(root) : null });
    }
}
export function runCli(project) {
  try {
    const action = process.argv[2];
    const issue = cliTaskKey(value('issue'), value('task-id'));
    const result = project.store.withLock('reporting.lock', () => executeReport(project, {
      action, issue, mode: value('mode'), plan: value('evaluation-plan'),
      trialContext: value('trial-context') ? JSON.parse(readFileSync(value('trial-context'), 'utf8')) : undefined,
      task: value('task') ? JSON.parse(readFileSync(value('task'), 'utf8')) : undefined,
      summary: value('summary'), details: value('details') ? JSON.parse(readFileSync(value('details'), 'utf8')) : undefined,
      status: value('status'),
    }));
    if (action === 'start') {
      process.stdout.write('Started task ' + issue + ' (' + (result.source === 'manual' ? 'manual; usage unavailable' : 'interactive adapter capture') + ')\n');
    } else {
      const state = value('evaluation-plan') ? project.store.scope('learning/evaluations/runs/' + value('evaluation-plan')) : project.store;
      process.stdout.write('Task ' + issue + ': ' + (result.usage?.total_tokens ?? 'unavailable') + ' tokens; runId: ' +
        result.runId + '; report: ' + state.path('issue-' + issue + '-report.json') + '\n');
    }
  } catch (error) {
    process.stderr.write(`ai-context:report: ${error.message}\n`);
    process.exitCode = 1;
  }
}
