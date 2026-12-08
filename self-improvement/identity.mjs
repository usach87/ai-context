// Preserve numeric legacy issue keys; independent local tasks use a distinct namespace.
export function taskKey(value) {
  if ((Number.isSafeInteger(value) && value > 0) ||
      (typeof value === 'string' && /^task-[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value))) {
    return value;
  }
  throw Error('Invalid task identity');
}

export function parseTaskKey(value) {
  return taskKey(/^\d+$/.test(value) ? Number(value) : value);
}

export const archivePattern = /^issue-([1-9][0-9]*|task-[a-zA-Z0-9][a-zA-Z0-9_-]{0,79})-run-([a-f0-9-]{36}|[a-f0-9]{64})\.json$/;

export function cliTaskKey(issue, id) {
  if ((issue === undefined) === (id === undefined)) { throw Error('Specify exactly one --issue=N or --task-id=ID'); }
  return issue !== undefined ? taskKey(Number(issue)) : taskKey('task-' + id);
}
