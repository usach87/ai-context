import { asStorage } from '../storage/index.mjs';

export function recordUsage(state, entry) {
  const store = asStorage(state);
  store.withLock('usage.lock', () => {
    const key = 'usage.jsonl';
    if (entry.runId && store.exists(key) && store.read(key).split('\n').filter(Boolean)
      .some(line => JSON.parse(line).runId === entry.runId)) { return; }
    store.append(key, JSON.stringify(entry) + '\n');
  });
}
