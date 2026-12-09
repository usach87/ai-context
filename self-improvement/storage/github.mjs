import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dataBranch, validateRemote } from './remote-config.mjs';
import { artifactPattern, maxRecords, maxArtifactBytes, json, parseArtifact } from './projection.mjs';

const shaPattern = /^[a-f0-9]{40}$/;
const sha = value => {
  if (typeof value !== 'string' || !shaPattern.test(value)) { throw Error('Invalid GitHub object SHA'); }
  return value;
};
export const blobSha = text => createHash('sha1')
  .update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');

export class ApiError extends Error {
  constructor(status) { super('GitHub API request failed' + (status ? ' (HTTP ' + status + ')' : '')); this.status = status; }
}
export function ghApi(method, endpoint, body) {
  const args = ['api', '--hostname', 'github.com', '--method', method,
    '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', endpoint];
  if (body !== undefined) { args.push('--input', '-'); }
  const result = spawnSync('gh', args, { input: body === undefined ? undefined : JSON.stringify(body),
    encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
  if (result.error) { throw Error('GitHub CLI unavailable, timed out or exceeded response limit'); }
  if (result.status !== 0) {
    throw new ApiError(Number(/\bHTTP (\d{3})\b/.exec(result.stderr ?? '')?.[1]) || null);
  }
  try { return JSON.parse(result.stdout); } catch { throw Error('Invalid GitHub API response'); }
}

// Remote adapter contract: inspect() -> immutable snapshot; readBlob(); init(); publish(snapshot, entries).
// All mutations are on a dedicated ref and never force-update or modify source code.
export class GitHubStorage {
  constructor({ repository, projectId }, api = ghApi) {
    validateRemote({ enabled: true, adapter: 'github', repository });
    if (typeof projectId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(projectId)) {
      throw Error('Invalid remote project ID');
    }
    this.repository = repository;
    this.projectId = projectId;
    this.api = api;
    this.prefix = 'repos/' + repository;
  }
  assertPrivate(write = false) {
    const repo = this.api('GET', this.prefix);
    if (repo.private !== true || repo.visibility !== 'private' ||
        typeof repo.full_name !== 'string' || repo.full_name.toLowerCase() !== this.repository.toLowerCase() ||
        !Number.isSafeInteger(repo.id) || repo.id < 1 || repo.default_branch === dataBranch ||
        repo.archived === true) { throw Error('Remote must be the configured private GitHub repository with a separate data branch'); }
    if (write && repo.permissions?.push !== true) { throw Error('Remote write permission required'); }
    if (this.repositoryId !== undefined && this.repositoryId !== repo.id) { throw Error('Remote repository ID changed'); }
    this.repositoryId = repo.id;
    return repo;
  }
  get(path) { return this.api('GET', this.prefix + '/git/' + path); }
  mutate(method, path, body) {
    this.assertPrivate(true);
    return this.api(method, this.prefix + '/git/' + path, body);
  }
  manifest() { return json({ schemaVersion: 1, projectId: this.projectId, repositoryId: this.repositoryId }); }
  readBlob(objectSha, max = maxArtifactBytes) {
    const blob = this.get('blobs/' + sha(objectSha));
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string' ||
        !Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > max ||
        blob.content.length > max * 2 + 100) { throw Error('Invalid GitHub blob encoding/size'); }
    const bytes = Buffer.from(blob.content, 'base64');
    const text = bytes.toString('utf8');
    if (bytes.length !== blob.size || !Buffer.from(text).equals(bytes) || blobSha(text) !== objectSha) {
      throw Error('Remote blob integrity check failed');
    }
    return text;
  }
  inspect() {
    this.assertPrivate();
    let ref;
    try { ref = this.get('ref/heads/' + dataBranch); }
    catch (error) { if (error instanceof ApiError && error.status === 404) { return null; } throw error; }
    if (ref.ref !== 'refs/heads/' + dataBranch || ref.object?.type !== 'commit') { throw Error('Unexpected remote ref'); }
    const head = sha(ref.object.sha);
    const commit = this.get('commits/' + head);
    const tree = sha(commit.tree?.sha);
    const result = this.get('trees/' + tree + '?recursive=1');
    if (result.truncated !== false || !Array.isArray(result.tree) || result.tree.length > maxRecords + 2) {
      throw Error('Remote tree is incomplete or exceeds record limit');
    }
    const entries = new Map();
    const seen = new Set();
    let manifest = false;
    for (const item of result.tree) {
      if (seen.has(item.path)) { throw Error('Duplicate remote tree entry'); }
      seen.add(item.path);
      if (item.path === 'artifacts' && item.type === 'tree' && item.mode === '040000') { continue; }
      if (item.type !== 'blob' || item.mode !== '100644' || !Number.isSafeInteger(item.size) ||
          item.size < 1 || item.size > maxArtifactBytes) { throw Error('Unsupported remote tree entry'); }
      if (item.path === 'manifest.json') {
        if (this.readBlob(item.sha) !== this.manifest()) { throw Error('Remote manifest/project mismatch'); }
        manifest = true;
      } else {
        const name = typeof item.path === 'string' && item.path.startsWith('artifacts/') ? item.path.slice(10) : '';
        if (!artifactPattern.test(name)) { throw Error('Unexpected file in remote data branch'); }
        entries.set(name, sha(item.sha));
      }
    }
    if (!manifest || (entries.size && !seen.has('artifacts'))) { throw Error('Missing remote manifest or artifact tree'); }
    return { head, tree, entries };
  }
  init() {
    const current = this.inspect();
    if (current) { return current; }
    const tree = sha(this.mutate('POST', 'trees', { tree: [
      { path: 'manifest.json', mode: '100644', type: 'blob', content: this.manifest() },
    ] }).sha);
    const commit = sha(this.mutate('POST', 'commits', { message: 'Initialize AI Context data store', tree, parents: [] }).sha);
    // Create a root commit only; a simultaneous initializer may win. Never overwrite that ref.
    try { this.mutate('POST', 'refs', { ref: 'refs/heads/' + dataBranch, sha: commit }); }
    catch (error) { if (!(error instanceof ApiError && [409, 422].includes(error.status))) { throw error; } }
    const initialized = this.inspect();
    if (!initialized) { throw Error('Remote initialization failed; check repository permissions and branch rules'); }
    return initialized;
  }
  publish(snapshot, entries) {
    if (!snapshot || !entries.size || entries.size > 100) { throw Error('Invalid remote publish batch'); }
    if (snapshot.entries.size + entries.size > maxRecords) { throw Error('Remote record limit exceeded'); }
    const treeEntries = [];
    for (const [name, content] of entries) {
      parseArtifact(name, content);
      if (snapshot.entries.has(name)) { throw Error('Remote publish would overwrite existing artifact'); }
      treeEntries.push({ path: 'artifacts/' + name, mode: '100644', type: 'blob', content });
    }
    const tree = sha(this.mutate('POST', 'trees', { base_tree: sha(snapshot.tree), tree: treeEntries }).sha);
    const commit = sha(this.mutate('POST', 'commits', { message: 'Append AI Context artifact projections',
      tree, parents: [sha(snapshot.head)] }).sha);
    // The branch head can advance in parallel; the non-force ref update rejects divergent commits.
    const updated = this.mutate('PATCH', 'refs/heads/' + dataBranch, { sha: commit, force: false });
    if (updated.ref !== 'refs/heads/' + dataBranch || updated.object?.sha !== commit) {
      throw Error('Remote ref update was not verified; rerun sync');
    }
    return commit;
  }
}
