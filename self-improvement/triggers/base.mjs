import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseRecord, projectId, json, maxRecords, maxStoreBytes, maxArtifactBytes, validateRetrospectiveLinks } from '../storage/project-records.mjs';
import { triggerPolicy } from './policy.mjs';

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const git = (root, args, input, maxBuffer = 8 * 1024 * 1024) => execFileSync('git', args, {
  cwd: root, input, maxBuffer, stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: '' },
});
const text = (root, args) => git(root, args).toString('utf8').trim();
export function readBase({ root, config }, policy) {
  if (realpathSync(text(root, ['rev-parse', '--show-toplevel'])) !== realpathSync(root)) {
    throw Error('Trigger Engine requires the Git repository root');
  }
  let commit;
  try { commit = text(root, ['show-ref', '--verify', '--hash', policy.baseRef]); }
  catch { throw Error('Configured base ref is unavailable locally; update it through normal project workflow'); }
  if (!sha.test(commit) || text(root, ['cat-file', '-t', commit]) !== 'commit') { throw Error('Invalid trigger base commit'); }
  const baseline = JSON.parse(git(root, ['show', commit + ':ai-context.config.json']).toString('utf8'));
  if (baseline.projectId !== config.projectId || JSON.stringify(triggerPolicy(baseline)) !== JSON.stringify(policy)) {
    throw Error('Trigger policy must match the committed base configuration; merge policy changes first');
  }
  return readCommittedRecords(root, config.projectId, commit);
}

// Read the exact committed evidence tree, without checking out or using working-tree data.
export function readCommittedRecords(root, id, commit) {
  if (!sha.test(commit ?? '') || text(root, ['cat-file', '-t', commit]) !== 'commit') { throw Error('Invalid evidence commit'); }
  const algorithm = text(root, ['rev-parse', '--show-object-format']);
  if (!['sha1', 'sha256'].includes(algorithm)) { throw Error('Unsupported Git object format'); }
  const tree = git(root, ['ls-tree', '-r', '-l', '-z', commit, '--', '.ai-context']).toString('utf8');
  const files = [];
  let total = 0;
  for (const line of tree.split('\0').filter(Boolean)) {
    const match = /^100644 blob ([a-f0-9]+) +([0-9]+)\t\.ai-context\/([A-Za-z0-9/_.-]+)$/.exec(line);
    if (!match || !sha.test(match[1])) { throw Error('Unexpected base artifact type or path'); }
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < 1 || size > maxArtifactBytes) { throw Error('Base artifact size limit exceeded'); }
    files.push({ oid: match[1], size, key: match[3] }); total += size;
    if (files.length > maxRecords + 1 || total > maxStoreBytes) { throw Error('Base artifact store limit exceeded'); }
  }
  if (!files.some(file => file.key === 'manifest.json')) { throw Error('Project Storage manifest missing on committed base'); }
  // Single bounded, local batch read. No checkout, filters, network or uncommitted file access.
  const bytes = git(root, ['cat-file', '--batch'], files.map(file => file.oid).join('\n') + '\n',
    maxStoreBytes + 4 * 1024 * 1024);
  let offset = 0;
  const records = new Map(), seen = new Set();
  for (const { oid, size, key } of files) {
    const end = bytes.indexOf(10, offset);
    if (end < 0 || bytes.subarray(offset, end).toString() !== oid + ' blob ' + size ||
        bytes[end + 1 + size] !== 10 || seen.has(key)) { throw Error('Invalid base blob response'); }
    seen.add(key);
    const raw = bytes.subarray(end + 1, end + 1 + size);
    if (createHash(algorithm).update('blob ' + size + '\0').update(raw).digest('hex') !== oid) {
      throw Error('Base blob integrity mismatch');
    }
    const content = raw.toString('utf8');
    if (!Buffer.from(content).equals(raw)) { throw Error('Invalid base artifact UTF-8'); }
    if (key === 'manifest.json') {
      if (content !== json({ schemaVersion: 1, projectId: projectId(id) })) {
        throw Error('Base manifest project mismatch');
      }
    } else { records.set(key, parseRecord(id, key, content)); }
    offset = end + 2 + size;
  }
  if (offset !== bytes.length) { throw Error('Unexpected trailing base blob data'); }
  validateRetrospectiveLinks(records);
  return { commit, records };
}
