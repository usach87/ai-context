import { lstatSync } from 'node:fs';
import { validateRemote } from './remote-config.mjs';
import { ApiError, GitHubStorage, blobSha } from './github.mjs';
import { artifactPattern, collectArtifacts, digest, maxArtifactBytes, maxRecords, parseArtifact } from './projection.mjs';

export class RemoteSync {
  constructor({ config, store }, adapter) {
    validateRemote(config.storage.remote);
    const remote = config.storage.remote;
    if (!remote?.enabled) { throw Error('Remote storage is disabled; explicitly configure storage.remote'); }
    this.store = store;
    this.projectId = config.projectId;
    this.remote = adapter ?? new GitHubStorage({ repository: remote.repository, projectId: config.projectId });
    this.cache = store.scope('remote-cache/' + digest(JSON.stringify([config.projectId, remote.repository.toLowerCase()])));
  }
  local() { return collectArtifacts(this.store, this.projectId); }
  cached() {
    const result = new Map();
    if (!this.cache.exists('artifacts')) { return result; }
    for (const name of this.cache.list('artifacts').sort()) {
      if (!artifactPattern.test(name)) { throw Error('Unexpected file in remote cache'); }
      const key = 'artifacts/' + name;
      const stat = lstatSync(this.cache.path(key));
      if (!stat.isFile() || stat.size > maxArtifactBytes) { throw Error('Invalid cached artifact'); }
      const text = this.cache.read(key);
      parseArtifact(name, text);
      result.set(name, text);
      if (result.size > maxRecords) { throw Error('Cache record limit exceeded'); }
    }
    return result;
  }
  inspect() {
    const snapshot = this.remote.inspect();
    const cached = this.cached();
    if (!snapshot) {
      if (cached.size || this.cache.exists('initialized.json')) { throw Error('Previously initialized data branch is missing'); }
      return { snapshot: null, cached };
    }
    // Never silently accept deletion or modification of an already observed record.
    for (const [name, text] of cached) {
      if (snapshot.entries.get(name) !== blobSha(text)) { throw Error('Remote history conflict; cached artifact missing or modified'); }
    }
    if (this.cache.exists('initialized.json') &&
        this.cache.read('initialized.json') !== this.remote.manifest()) {
      throw Error('Remote repository/project changed');
    }
    return { snapshot, cached };
  }
  pending(snapshot, local) {
    const missing = new Map();
    for (const [name, text] of local) {
      const existing = snapshot.entries.get(name);
      if (!existing) { missing.set(name, text); }
      else if (existing !== blobSha(text)) { throw Error('Immutable remote/local projection conflict'); }
    }
    return missing;
  }
  status() {
    const local = this.local();
    const { snapshot, cached } = this.inspect();
    return { initialized: Boolean(snapshot), local: local.size, remote: snapshot?.entries.size ?? 0,
      cached: cached.size, pendingPush: snapshot ? this.pending(snapshot, local).size : local.size,
      pendingPull: snapshot ? snapshot.entries.size - cached.size : 0 };
  }
  init() {
    return this.store.withLock('remote-sync.lock', () => {
      this.inspect();
      this.remote.init();
      const { snapshot } = this.inspect();
      if (!snapshot) { throw Error('Remote initialization not verified'); }
      this.cache.mkdir();
      this.cache.writeOnce('initialized.json', this.remote.manifest());
      return { initialized: true, head: snapshot.head };
    });
  }
  pullUnlocked() {
    const { snapshot, cached } = this.inspect();
    if (!snapshot) { throw Error('Initialize remote storage first'); }
    this.pending(snapshot, this.local());
    const additions = new Map();
    // Validate the entire incoming set before persisting any artifact.
    for (const [name, sha] of snapshot.entries) {
      if (cached.has(name)) { continue; }
      const text = this.remote.readBlob(sha);
      if (blobSha(text) !== sha) { throw Error('Remote artifact integrity mismatch'); }
      parseArtifact(name, text);
      additions.set(name, text);
    }
    this.cache.mkdir('artifacts');
    this.cache.writeOnce('initialized.json', this.remote.manifest());
    for (const [name, text] of additions) { this.cache.writeOnce('artifacts/' + name, text); }
    return { downloaded: additions.size, remote: snapshot.entries.size, head: snapshot.head };
  }
  pull() { return this.store.withLock('remote-sync.lock', () => this.pullUnlocked()); }
  pushUnlocked() {
    const local = this.local();
    let attempts = 0;
    let uploaded = 0;
    // Batches are atomic at the ref; a failed network response can be retried idempotently.
    while (true) {
      const { snapshot } = this.inspect();
      if (!snapshot) { throw Error('Initialize remote storage first'); }
      const pending = this.pending(snapshot, local);
      if (!pending.size) { return { uploaded, remaining: 0, head: snapshot.head }; }
      // Validate existing remote history and cache before appending.
      this.pullUnlocked();
      const batch = new Map([...pending].slice(0, 100));
      try {
        this.remote.publish(snapshot, batch);
        uploaded += batch.size;
        attempts = 0;
      } catch (error) {
        if (!(error instanceof ApiError && [409, 422].includes(error.status)) || ++attempts > 3) { throw error; }
        // Re-read and union with the winning writer. Do not retry permanent rule failures indefinitely.
      }
    }
  }
  push() { return this.store.withLock('remote-sync.lock', () => {
    const result = this.pushUnlocked();
    return { ...result, ...this.pullUnlocked() };
  }); }
  sync() { return this.store.withLock('remote-sync.lock', () => {
    const first = this.pullUnlocked();
    const pushed = this.pushUnlocked();
    const last = this.pullUnlocked();
    return { ...pushed, downloaded: first.downloaded + last.downloaded, remote: last.remote, head: last.head };
  }); }
  list(limit = 50) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) { throw Error('Invalid list limit (1–1000)'); }
    const cached = this.cached();
    return { total: cached.size, artifacts: [...cached].slice(0, limit).map(([name, text]) => parseArtifact(name, text)) };
  }
}
export function runCli(project) {
  const [action, ...args] = process.argv.slice(2);
  if (!['init', 'status', 'pull', 'push', 'sync', 'list'].includes(action) ||
      (action === 'list' ? args.length > 1 || args.some(arg => !/^--limit=[0-9]+$/.test(arg)) : args.length > 0)) {
    throw Error('Usage: storage init|status|pull|push|sync|list [--limit=N (list only)]');
  }
  const sync = new RemoteSync(project);
  const result = action === 'list' ? sync.list(args.length ? Number(args[0].slice(8)) : undefined) : sync[action]();
  console.log(JSON.stringify(result, null, 2));
}
