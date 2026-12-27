import { hashText } from '../code-evidence.mjs';

export const feedbackId = record => {
  const { id, recordedAt, ...payload } = record;
  return hashText(JSON.stringify(payload));
};

// A PR-level record is physical storage. Consumers use deterministic per-run links.
// The projected ID is exactly the ID of an equivalent legacy shared event.
// Keep the field order identical to the v1 canonical Project Storage schema.
export function feedbackLinks(record) {
  if (record.schemaVersion !== 2) return [record];
  const { pr, reports, ...observation } = record.data;
  return reports.map(({ issue, runId, codeTreeHash, reportChecksum }) => {
    const payload = { schemaVersion: 1, issue, runId, type: record.type, source: record.source,
      status: record.status, observedAt: record.observedAt,
      data: { pr: { number: pr.number, headSha: pr.headSha, repository: pr.repository,
        codeTreeHash, reportChecksum }, ...observation } };
    return { schemaVersion: 1, id: feedbackId(payload), issue, runId, type: record.type,
      source: record.source, status: record.status, observedAt: record.observedAt,
      recordedAt: record.recordedAt, data: payload.data };
  });
}

// Preserve original v1 bytes, timestamps and ordering when both formats exist.
// In particular, adding v2 must not re-open already reviewed v1 evidence links.
export function normalizeFeedback(records) {
  const known = new Map();
  for (const record of records) {
    for (const link of feedbackLinks(record)) {
      const previous = known.get(link.id);
      if (!previous || (record.schemaVersion === 1 && previous.grouped)) {
        known.set(link.id, { link, grouped: record.schemaVersion === 2 });
      }
    }
  }
  return [...known.values()].map(item => item.link);
}

export const sharedFeedback = records => normalizeFeedback([...records.values()]
  .filter(entry => entry.kind === 'feedback').map(entry => entry.record));

// Collectors supply verified bindings, then canonical Project Storage validates the shape.
export function groupFeedback(event, reports) {
  const { pr, ...observation } = event.data;
  return { schemaVersion: 2, scope: 'pr', type: event.type, source: 'github',
    status: event.status, observedAt: event.observedAt,
    data: { pr: { number: pr.number, headSha: pr.headSha, repository: pr.repository },
      reports, ...observation } };
}
export function reportBinding(entry) {
  return { issue: entry.record.issue, runId: entry.record.runId,
    codeTreeHash: entry.record.codeEvidence.treeHash, reportChecksum: entry.checksum };
}

// Binding membership is not the observation identity. A grouped observation is
// immutable; a second group with different parents is a conflict, not a retry.
export function observationKey(record) {
  const { pr, reports: unused, ...observation } = record.data;
  if (record.type === 'ci' && observation.ciRun) {
    const { workflow, id, attempt } = observation.ciRun;
    return JSON.stringify([pr.repository, pr.number, pr.headSha, 'ci', workflow, id, attempt]);
  }
  return JSON.stringify([pr.repository, pr.number, pr.headSha, record.type,
    record.status, record.observedAt, observation]);
}

// Older collectors recorded an unstarted or cancelled check as a failure, and records are immutable.
// A later observation of the same run and head corrects such an undated aggregate only when it proves that
// the earlier one saw the same check runs: they had already completed when it was recorded, and every
// check it called failed is now known as interrupted. Exact CI attempts are never corrected, nor is
// a failure observed after the correction: a rerun can really fail.
export function supersededFailures(events) {
  // Local journals may hold incomplete legacy events; without a bound head nothing can be compared.
  const aggregate = events.filter(event => event.type === 'ci' && event.source === 'github' &&
    event.data?.pr?.headSha && !event.data.ciRun);
  const head = ({ issue, runId, data: { pr } }) => JSON.stringify([issue, runId, pr.repository, pr.number, pr.headSha]);
  const count = (event, results) => {
    const names = new Map();
    for (const { name, result } of event.data.checks ?? []) {
      if (results.includes(result)) { names.set(name, (names.get(name) ?? 0) + 1); }
    }
    return names;
  };
  const corrections = new Map();
  for (const event of aggregate) {
    if (!['not_started', 'cancelled'].includes(event.status) || !event.observedAt) { continue; }
    const items = corrections.get(head(event)) ?? [];
    items.push({ observedAt: Date.parse(event.observedAt), recordedAt: Date.parse(event.recordedAt),
      names: count(event, ['not_started', 'cancelled']) });
    corrections.set(head(event), items);
  }
  return new Set(aggregate.filter(event => event.status === 'failed' && !event.observedAt &&
    (corrections.get(head(event)) ?? []).some(({ observedAt, recordedAt, names }) =>
      Date.parse(event.recordedAt) >= observedAt && Date.parse(event.recordedAt) < recordedAt &&
      [...count(event, ['failed'])].every(([name, failed]) => failed <= (names.get(name) ?? 0))))
    .map(event => event.id));
}
