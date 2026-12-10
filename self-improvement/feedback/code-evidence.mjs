import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const sha = /^[a-f0-9]{40}$/;
const git = (root, args) => execFileSync('git', args, {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' },
});
export const hashText = value => createHash('sha256').update(value).digest('hex');
export const blobSha = content => createHash('sha1').update('blob ' + Buffer.byteLength(content) + '\0').update(content).digest('hex');
export const isEvidencePath = path => path === '.ai-context' || path.startsWith('.ai-context/');
export function treeHash(entries) {
  const paths = new Set(), rows = [];
  for (const { path, mode, type, sha: oid } of entries) {
    if (typeof path !== 'string' || !path || paths.has(path) || path.includes('\0') ||
        !sha.test(oid ?? '') || !['100644:blob', '100755:blob', '120000:blob', '160000:commit', '040000:tree'].includes(mode + ':' + type)) {
      throw Error('Invalid Git tree entry');
    }
    paths.add(path);
    if (type !== 'tree' && !isEvidencePath(path)) { rows.push([path, mode, type, oid]); }
  }
  rows.sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return hashText(JSON.stringify(rows));
}
export function localTree(root, commit) {
  if (!sha.test(commit ?? '') || git(root, ['cat-file', '-t', commit]).toString().trim() !== 'commit') {
    throw Error('Expected local SHA-1 commit');
  }
  const raw = git(root, ['ls-tree', '-r', '-z', commit]);
  const text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) { throw Error('Non-UTF8 Git path cannot be bound'); }
  return text.split('\0').filter(Boolean).map(line => {
    const match = /^([0-9]+) (blob|commit) ([a-f0-9]{40})\t([\s\S]+)$/.exec(line);
    if (!match) { throw Error('Invalid local tree'); }
    return { mode: match[1], type: match[2], sha: match[3], path: match[4] };
  });
}
export function captureCodeEvidence(root) {
  try {
    const commit = git(root, ['rev-parse', 'HEAD']).toString().trim();
    // Include staged, unstaged and untracked non-ignored files, except engineering evidence.
    if (git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none',
      '--', '.', ':(exclude).ai-context']).length) { return null; }
    return { commit, treeHash: treeHash(localTree(root, commit)) };
  } catch { return null; }
}
