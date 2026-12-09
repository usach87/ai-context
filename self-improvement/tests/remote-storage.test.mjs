import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStorage } from '../storage/index.mjs';
import { validateRemote } from '../storage/remote-config.mjs';
import { collectArtifacts, parseArtifact, json } from '../storage/projection.mjs';
import { ApiError, GitHubStorage, blobSha } from '../storage/github.mjs';
import { RemoteSync } from '../storage/sync.mjs';

const repoName = 'example/private';
const config = { projectId: 'example', storage: { remote: { enabled: true, adapter: 'github', repository: repoName } } };
const rid = '11111111-1111-4111-8111-111111111111';
function store(t) {
  const root = mkdtempSync(join(tmpdir(), 'remote-storage-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return new LocalStorage(root);
}
function report(s, runId = rid, issue = 'task-test', count = 10) {
  s.mkdir('reports');
  s.writeOnce('reports/issue-' + issue + '-run-' + runId + '.json', json({
    schemaVersion: 2, issue, runId, source: 'manual', status: 'completed',
    recordedAt: '2026-01-01T00:00:00.000Z', summary: 'secret example not for export',
    configuration: { aiContextVersion: '0.2.0', model: 'secret-model' },
    task: { category: 'private feature' }, usage: null,
    outcome: { verificationStatus: 'passed', criteriaMet: 1, criteriaTotal: 1,
      revisionCount: count, humanInterventions: null, unresolvedFindings: 0,
      criteria: [{ evidence: 'secret evidence' }] },
    findings: [{ summary: 'secret finding' }], paths: ['secret/path'], commands: ['secret command'],
  }));
}
function fakeGitHub() {
  let seq = 0;
  let head = null;
  let publicRepo = false;
  let defaultBranch = 'main';
  let failOnce = false;
  const trees = new Map(), commits = new Map(), blobs = new Map(), mutations = [];
  const id = () => (++seq).toString(16).padStart(40, '0');
  const api = (method, endpoint, body) => {
    if (endpoint === 'repos/' + repoName) {
      return { id: 123, full_name: repoName, private: !publicRepo, visibility: publicRepo ? 'public' : 'private',
        default_branch: defaultBranch, permissions: { push: true } };
    }
    const path = endpoint.slice(('repos/' + repoName + '/git/').length);
    if (method === 'GET') {
      if (path === 'ref/heads/ai-context-data') {
        if (!head) { throw new ApiError(404); }
        return { ref: 'refs/heads/ai-context-data', object: { type: 'commit', sha: head } };
      }
      if (path.startsWith('commits/')) { return commits.get(path.slice(8)); }
      if (path.startsWith('trees/')) {
        const tree = trees.get(path.slice(6).split('?')[0]);
        return { truncated: false, tree: [...tree.values()] };
      }
      if (path.startsWith('blobs/')) {
        const text = blobs.get(path.slice(6));
        return { encoding: 'base64', content: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) };
      }
      throw Error('unexpected GET');
    }
    mutations.push({ method, path, body });
    if (path === 'trees') {
      const tree = new Map(body.base_tree ? trees.get(body.base_tree) : []);
      for (const entry of body.tree) {
        const sha = blobSha(entry.content);
        blobs.set(sha, entry.content);
        if (entry.path.startsWith('artifacts/')) {
          tree.set('artifacts', { path: 'artifacts', type: 'tree', mode: '040000' });
        }
        tree.set(entry.path, { path: entry.path, type: 'blob', mode: '100644', sha, size: Buffer.byteLength(entry.content) });
      }
      const sha = id(); trees.set(sha, tree); return { sha };
    }
    if (path === 'commits') {
      const sha = id(); commits.set(sha, { tree: { sha: body.tree }, parents: body.parents }); return { sha };
    }
    if (path === 'refs') {
      if (head) { throw new ApiError(422); }
      assert.equal(body.ref, 'refs/heads/ai-context-data');
      head = body.sha; return {};
    }
    if (path === 'refs/heads/ai-context-data' && method === 'PATCH') {
      assert.equal(body.force, false);
      if (failOnce) { failOnce = false; throw new ApiError(409); }
      if (commits.get(body.sha).parents[0] !== head) { throw new ApiError(422); }
      head = body.sha; return { ref: 'refs/heads/ai-context-data', object: { sha: head } };
    }
    throw Error('unexpected mutation');
  };
  return { adapter: projectId => new GitHubStorage({ repository: repoName, projectId }, api), mutations,
    setPublic: () => { publicRepo = true; }, setDefault: () => { defaultBranch = 'ai-context-data'; },
    failNext: () => { failOnce = true; },
    currentTree: () => trees.get(commits.get(head).tree.sha) };
}
test('remote config opt-in and dedicated ref; public/default branch rejected before mutation', t => {
  validateRemote(undefined); validateRemote({ enabled: false }); validateRemote(config.storage.remote);
  assert.throws(() => validateRemote({ ...config.storage.remote, branch: 'main' }));
  assert.throws(() => validateRemote({ ...config.storage.remote, token: 'secret' }));
  const fake = fakeGitHub(); fake.setPublic();
  const sync = new RemoteSync({ config, store: store(t) }, fake.adapter('example'));
  assert.throws(() => sync.init(), /private/); assert.equal(fake.mutations.length, 0);
  const other = fakeGitHub(); other.setDefault();
  assert.throws(() => other.adapter('example').init(), /private/); assert.equal(other.mutations.length, 0);
});
test('projection excludes arbitrary text and rejects incoming extra fields', t => {
  const s = store(t); report(s);
  const [[name, text]] = collectArtifacts(s, 'example');
  assert.doesNotMatch(text, /secret|private feature|task-test/);
  const value = parseArtifact(name, text);
  assert.equal(value.data.revisionCount, 10); assert.equal(value.data.usage, null);
  value.data.extra = 'not allowed';
  assert.throws(() => parseArtifact(name, json(value)), /non-canonical/);
  assert.throws(() => parseArtifact('../' + name, text));
});
test('orphan initialization, two project clones, append-only union, idempotency, offline list', t => {
  const fake = fakeGitHub(), a = store(t), b = store(t);
  const first = new RemoteSync({ config, store: a }, fake.adapter('example'));
  const second = new RemoteSync({ config, store: b }, fake.adapter('example'));
  report(a);
  assert.equal(first.status().initialized, false);
  first.init();
  assert.deepEqual(fake.mutations.find(x => x.path === 'commits').body.parents, []);
  const n = fake.mutations.length; first.init(); assert.equal(fake.mutations.length, n);
  assert.equal(first.status().pendingPush, 1);
  assert.equal(first.push().uploaded, 1);
  assert.equal(first.push().uploaded, 0);
  assert.equal(second.pull().downloaded, 1);
  assert.equal(second.list().total, 1);
  assert.equal(b.exists('reports'), false);
  assert.equal(b.exists('learning'), false);
  report(b, '22222222-2222-4222-8222-222222222222', 'task-other');
  fake.failNext(); assert.equal(second.sync().uploaded, 1);
  assert.equal(first.pull().downloaded, 1);
  assert.equal(first.list().total, 2);
  assert.equal(second.sync().uploaded, 0);
  assert.throws(() => fake.adapter('different').inspect(), /manifest/);
  fake.setPublic();
  assert.throws(() => first.push(), /private/);
  assert.equal(first.list().total, 2);
});
test('remote/local content conflict and remote history deletion fail closed', t => {
  const fake = fakeGitHub(), a = store(t), b = store(t);
  report(a); report(b, rid, 'task-test', 11);
  const first = new RemoteSync({ config, store: a }, fake.adapter('example'));
  const second = new RemoteSync({ config, store: b }, fake.adapter('example'));
  first.init(); first.push();
  assert.throws(() => second.push(), /conflict/);
  const tree = fake.currentTree();
  const name = [...tree.keys()].find(key => key.startsWith('artifacts/'));
  tree.delete(name);
  assert.throws(() => first.pull(), /history conflict/);
});
test('unexpected remote files and truncated trees cannot be treated as data', t => {
  const fake = fakeGitHub(), s = store(t);
  const sync = new RemoteSync({ config, store: s }, fake.adapter('example'));
  sync.init();
  fake.currentTree().set('AGENTS.md', { path: 'AGENTS.md', type: 'blob', mode: '100644', size: 12, sha: 'a'.repeat(40) });
  assert.throws(() => sync.pull(), /Unexpected file/);
  assert.equal(s.exists('reports'), false);
});
test('disabled storage never constructs a working remote sync', t => {
  assert.throws(() => new RemoteSync({ config: { ...config, storage: {} }, store: store(t) }), /disabled/);
});

test('all supported artifact kinds export only typed metadata; preview is offline', t => {
  const s = store(t); report(s);
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64), d = 'd'.repeat(64);
  const e = 'e'.repeat(64), f = 'f'.repeat(64), baseline = '1'.repeat(40);
  s.writeOnce('feedback.jsonl', json({ schemaVersion: 1, id: a, issue: 'task-test', runId: rid,
    recordedAt: '2026-01-01T00:00:00Z', source: 'user', type: 'user-feedback', status: 'accepted',
    data: { note: 'SECRET', reference: 'SECRET' } }));
  function put(dir, name, data) {
    s.mkdir(dir); s.writeOnce(dir + '/' + name + '.json', json({ schemaVersion: 1, ...data, note: 'SECRET' }));
  }
  put('learning/proposals', b, { proposalId: b, status: 'PROPOSED', scope: 'recurring', kind: 'test',
    distinctIssues: 5, proposedChange: 'SECRET' });
  put('learning/reviews', b + '-' + baseline, { proposalId: b, reviewId: c,
    independent: true, verdict: 'PASS_FOR_EVALUATION', conclusion: 'SECRET' });
  put('learning/evaluations/results', b + '-' + baseline, { proposalId: b, evaluationId: d,
    independent: true, comparable: true, verdict: 'PASS_FOR_APPROVAL', conclusion: 'SECRET' });
  put('learning/activation', b + '-' + baseline + '-decision', { eventId: e,
    identity: { proposalId: b, baselineCommit: baseline }, stage: 'decision',
    data: { decision: 'APPROVED', confirmation: 'SECRET' } });
  put('learning/monitoring/results', f, { resultId: f, activationId: e, asOf: '2026-01-01T00:00:00Z',
    windowComplete: false, status: 'INSUFFICIENT_DATA', selected: 'SECRET' });
  const sync = new RemoteSync({ config, store: s }, { inspect() { throw Error('network is forbidden'); } });
  const preview = sync.preview();
  assert.equal(preview.total, 7);
  assert.deepEqual(new Set(preview.artifacts.map(x => x.kind)),
    new Set(['report', 'feedback', 'proposal', 'review', 'evaluation', 'activation', 'monitoring']));
  assert.doesNotMatch(JSON.stringify(preview), /SECRET|secret|task-test|private feature/);
  const reports = preview.artifacts.find(x => x.kind === 'report');
  const feedback = preview.artifacts.find(x => x.kind === 'feedback');
  assert.equal(reports.data.runHash, feedback.data.runHash);
  assert.equal(sync.preview(2).artifacts.length, 2);
  assert.throws(() => sync.preview(0), /limit/);
});
test('non-404 API failure does not initialize; invalid adapter repository rejected', t => {
  const adapter = new GitHubStorage({ repository: repoName, projectId: 'example' }, (method, endpoint) => {
    assert.equal(method, 'GET');
    if (endpoint === 'repos/' + repoName) {
      return { id: 123, full_name: repoName, private: true, visibility: 'private', default_branch: 'main' };
    }
    throw new ApiError(403);
  });
  assert.throws(() => new RemoteSync({ config, store: store(t) }, adapter).init(), /403/);
  assert.throws(() => new GitHubStorage({ repository: '../public', projectId: 'example' }));
});
