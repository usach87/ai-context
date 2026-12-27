import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { asStorage } from '../storage/index.mjs';
import { cliTaskKey } from '../identity.mjs';
import { normalizeTracking, trackingFor } from '../interventions/index.mjs';

import { positive, bounded, timestamp, object, identity, shaPattern } from './validation.mjs';
import { fetchPr, githubEvents, resolveInterruptions } from './github.mjs';
export { fetchPr, githubEvents };

const manualStatuses = {
  'user-feedback': ['accepted', 'rejected', 'needs-changes'],
  'review-finding': ['reported', 'resolved', 'rejected'],
  regression: ['reported', 'confirmed', 'resolved'],
  correction: ['required', 'completed'],
  intervention: ['complete', 'partial'],
};

export function requireRun(state, issue, runId) {
  identity(issue, runId);
  const store = asStorage(state);
  const path = `reports/issue-${issue}-run-${runId}.json`;
  if (!store.exists(path)) { throw Error('No immutable report for this issue/run ID'); }
  const report = JSON.parse(store.read(path));
  if (report.schemaVersion !== 2 || report.issue !== issue || report.runId !== runId) {
    throw Error('Report identity/version mismatch; Feedback Collector requires Task Report v2');
  }
  return report;
}

function eventId(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function eventFor(link, type, source, status, observedAt, data) {
  return { schemaVersion: 1, ...link, type, source, status, observedAt, data };
}

export function manualEvent(issue, runId, input) {
  const link = identity(issue, runId);
  object(input, 'feedback');
  const { type, source, status } = input;
  if (!Object.hasOwn(manualStatuses, type) || !manualStatuses[type].includes(status)) {
    throw Error('Invalid manual feedback type/status');
  }
  if (!['user', 'agent'].includes(source) || (type === 'user-feedback' && source !== 'user')) {
    throw Error('User acceptance requires explicit user feedback');
  }
  if (type === 'intervention') {
    if (source !== 'agent' || Object.keys(input).some(key => !['type','source','status','observedAt','data'].includes(key))) {
      throw Error('Interventions require sanitized agent-reported observations');
    }
    const data = normalizeTracking(input.data);
    if (data.coverage !== status) { throw Error('Intervention coverage mismatch'); }
    return eventFor(link, type, source, status, timestamp(input.observedAt), data);
  }
  const data = {
    note: bounded(input.note, 'sanitized feedback note'),
    reference: bounded(input.reference, 'evidence reference'),
  };
  return eventFor(link, type, source, status, timestamp(input.observedAt), data);
}

export function readFeedback(state) {
  const store = asStorage(state);
  const path = 'feedback.jsonl';
  if (!store.exists(path)) { return []; }
  const contents = store.read(path);
  if (contents && !contents.endsWith('\n')) { throw Error('Incomplete feedback journal; repair before retry'); }
  return contents.split('\n').filter(Boolean).map(line => {
    const { id, recordedAt, ...payload } = JSON.parse(line);
    if (payload.schemaVersion !== 1 || id !== eventId(payload) || !timestamp(recordedAt)) {
      throw Error('Invalid feedback journal entry');
    }
    identity(payload.issue, payload.runId);
    return { ...payload, id, recordedAt };
  });
}

// Accept only normalized payloads produced by manualEvent/githubEvents.
export function appendFeedback(state, issue, runId, payloads) {
  const report = requireRun(state, issue, runId);
  for (const payload of payloads) {
    if (payload.issue !== issue || payload.runId !== runId) { throw Error('Feedback identity mismatch'); }
  }
  const store = asStorage(state);
  return store.withLock('feedback.lock', () => {
    const current = readFeedback(state);
    if (payloads.some(event => event.type === 'intervention')) { trackingFor(report, [...current, ...payloads]); }
    const bound = current.find(event => event.issue === issue && event.runId === runId && event.source === 'github');
    const next = payloads.find(event => event.source === 'github');
    if (bound && next && (bound.data.pr.number !== next.data.pr.number ||
        bound.data.pr.headSha !== next.data.pr.headSha)) {
      throw Error('Run already bound to another PR/head; record a new task run for revised code');
    }
    const known = new Set(current.map(event => event.id));
    const recordedAt = new Date().toISOString();
    const events = [];
    for (const payload of payloads) {
      const id = eventId(payload);
      if (!known.has(id)) {
        known.add(id);
        events.push({ ...payload, id, recordedAt });
      }
    }
    if (events.length) {
      store.append('feedback.jsonl', events.map(event => JSON.stringify(event)).join('\n') + '\n');
    }
    return events;
  });
}

function option(name) {
  return process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

export async function runCli(project) {
  const { root, config, store: state } = project;
  try {
    const action = process.argv[2];
    if (['pending','collect','sync-pending','record-shared','preview','export'].includes(action)) {
      const allowed = { pending: ['limit'], collect: ['pr','head-sha'], 'sync-pending': ['limit'],
        'record-shared': ['issue','task-id','run-id','event'], preview: ['batch'], export: ['batch'] };
      const seen = new Set();
      for (const arg of process.argv.slice(3)) {
        const match = /^--([a-z-]+)=(.+)$/.exec(arg);
        if (!match || !allowed[action].includes(match[1]) || seen.has(match[1])) { throw Error('Invalid feedback option'); }
        seen.add(match[1]);
      }
      const shared = await import('./project/index.mjs');
      const limit = option('limit') === undefined ? undefined : Number(option('limit'));
      let result;
      if (action === 'pending') { result = shared.pending(project, limit); }
      else if (action === 'sync-pending') { result = shared.syncPending(project, limit); }
      else if (action === 'collect') { result = shared.collectPr(project, Number(option('pr')), option('head-sha')); }
      else if (action === 'record-shared') {
        if (!option('event')) { throw Error('Use --event=/path/to/feedback.json'); }
        result = shared.recordShared(project, cliTaskKey(option('issue'), option('task-id')),
          option('run-id'), JSON.parse(readFileSync(option('event'), 'utf8')));
      } else { result = shared[action === 'preview' ? 'previewBatch' : 'exportBatch'](project, option('batch')); }
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const issue = cliTaskKey(option('issue'), option('task-id'));
    const runId = option('run-id');
    requireRun(state, issue, runId);
    if (action === 'list') {
      process.stdout.write(JSON.stringify(readFeedback(state)
        .filter(event => event.issue === issue && event.runId === runId), null, 2) + '\n');
    } else {
      let payloads;
      if (action === 'record') {
        const path = option('event');
        if (!path) { throw Error('Use --event=/path/to/feedback.json'); }
        payloads = [manualEvent(issue, runId, JSON.parse(readFileSync(path, 'utf8')))];
      } else if (action === 'sync') {
        const pr = positive(Number(option('pr')), 'PR');
        const head = option('head-sha');
        if (!shaPattern.test(head ?? '')) { throw Error('Expected full PR head SHA is required'); }
        const repo = config.github?.repository;
        payloads = githubEvents(issue, runId, pr, head, resolveInterruptions(fetchPr(pr, repo), repo), repo);
      } else {
        throw Error('Use record|sync|list --issue=N --run-id=ID');
      }
      const entries = appendFeedback(state, issue, runId, payloads);
      process.stdout.write(`Recorded ${entries.length} new feedback event(s) for Issue #${issue}, run ${runId}\n`);
    }
  } catch (error) {
    process.stderr.write('ai-context:feedback: ' + (error instanceof SyntaxError ? 'Invalid JSON' : error.message) + '\n');
    process.exitCode = 1;
  }
}
