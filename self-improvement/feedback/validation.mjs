import { taskKey } from '../identity.mjs';
export const runPattern = /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/;
export const shaPattern = /^[a-f0-9]{40}$/;
export function positive(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) { throw Error('Invalid ' + name); }
  return value;
}

export function bounded(value, name, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw Error('Invalid ' + name);
  }
  return value;
}

export function timestamp(value) {
  if (value === null || value === undefined || value === '' || value === '0001-01-01T00:00:00Z') {
    return null;
  }
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw Error('Invalid observation timestamp');
  }
  return new Date(value).toISOString();
}

export function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw Error('Invalid ' + name); }
  return value;
}

export function identity(issue, runId) {
  taskKey(issue);
  if (typeof runId !== 'string' || !runPattern.test(runId)) { throw Error('Invalid run ID'); }
  return { issue, runId };
}
