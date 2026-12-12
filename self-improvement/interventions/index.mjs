// Agent-reported observations, not independent human attestation.
// IDs identify actual corrective user events within a task, never raw messages.
const idPattern = /^[a-f0-9]{64}$/;
export const categories = ['defect', 'ci-failure', 'requirement-violation', 'incorrect-result', 'other-correction'];
const maxEvents = 50;
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) { throw Error('Invalid intervention fields'); }
}
export function normalizeIntervention(event) {
  exact(event, ['eventId', 'category']);
  if (typeof event.eventId !== 'string' || !idPattern.test(event.eventId) || !categories.includes(event.category)) {
    throw Error('Invalid intervention event');
  }
  return { eventId: event.eventId, category: event.category };
}
export function mergeEvents(...groups) {
  const events = new Map();
  for (const group of groups) {
    if (!Array.isArray(group) || group.length > maxEvents) { throw Error('Invalid intervention event list'); }
    for (const input of group) {
      const event = normalizeIntervention(input);
      if (events.has(event.eventId) && events.get(event.eventId).category !== event.category) {
        throw Error('Conflicting intervention category');
      }
      events.set(event.eventId, event);
    }
  }
  if (events.size > maxEvents) { throw Error('Intervention event limit exceeded'); }
  return [...events.values()].sort((a,b) => a.eventId.localeCompare(b.eventId));
}
export function normalizeTracking(value) {
  exact(value, ['coverage', 'events']);
  if (!['complete', 'partial'].includes(value.coverage)) { throw Error('Invalid intervention coverage'); }
  return { coverage: value.coverage, events: mergeEvents(value.events) };
}
export const eventKey = (issue, eventId) => JSON.stringify([issue, eventId]);
export function trackingFor(report, feedback = []) {
  const observations = [
    ...(report.outcome.interventionTracking === undefined ? [] :
      [normalizeTracking(report.outcome.interventionTracking)]),
    ...feedback.filter(event => event.type === 'intervention' && event.issue === report.issue &&
      event.runId === report.runId).map(event => normalizeTracking(event.data)),
  ];
  if (!observations.length) return null;
  const events = mergeEvents(...observations.map(item => item.events));
  const complete = observations.filter(item => item.coverage === 'complete');
  // A completeness claim is exact for this run, not the entire task or conversation.
  if (complete.some(item => JSON.stringify(item.events) !== JSON.stringify(events))) {
    throw Error('Conflicting complete intervention observation');
  }
  const legacy = report.outcome.humanInterventions;
  if (report.outcome.interventionTracking === undefined && legacy != null &&
      (events.length > legacy || (complete.length && events.length !== legacy))) {
    throw Error('Intervention observation conflicts with known legacy count');
  }
  return { coverage: complete.length ? 'complete' : 'partial', events };
}
export function interventionCount(report, feedback = []) {
  const tracked = trackingFor(report, feedback);
  if (tracked?.coverage === 'complete') return tracked.events.length;
  return report.outcome.humanInterventions ?? null;
}
