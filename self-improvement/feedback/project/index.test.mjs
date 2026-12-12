import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProject } from '../../config.mjs';
import { LifecycleManager } from '../../lifecycle/manager/index.mjs';
import { ProjectStorage } from '../../storage/project-storage.mjs';
import { createRecord, json } from '../../storage/project-records.mjs';
import { check } from '../../triggers/engine/index.mjs';
import { localTree, treeHash, captureCodeEvidence } from '../code-evidence.mjs';
import { collectPr, pending, previewBatch, exportBatch, recordShared, syncPending } from './index.mjs';

const repo = 'fixture/project';
const prNumber = 42;
const cli = fileURLToPath(new URL('../../../bin/ai-context.mjs', import.meta.url));
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (root, message) => { git(root, 'add', '.'); git(root, 'commit', '-qm', message); return git(root, 'rev-parse', 'HEAD'); };
const cmd = (root, ...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }));
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'shared-feedback-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture'); git(root, 'config', 'user.email', 'fixture@example.invalid');
  const config = { projectId: 'fixture', modules: { selfImprovement: true },
    storage: { local: { path: join(temp, 'state') }, project: { enabled: true, acknowledgeGitHistory: true } },
    github: { repository: repo, baseBranch: 'main', workflow: '.github/workflows/ci.yml', requiredJobs: ['test'] },
    feedback: { autoSync: true },
    selfImprovement: { triggers: { enabled: true, baseRef: 'refs/heads/main',
      taskVolume: { enabled: false }, qaFailures: { minTasks: 1 }, humanInterventions: { enabled: false } } } };
  writeFileSync(join(root, 'ai-context.config.json'), json(config));
  writeFileSync(join(root, 'app.txt'), 'baseline');
  cmd(root, 'init');
  const base = commit(root, 'Baseline');
  git(root, 'checkout', '-qb', 'task');
  const project = openProject(root);
  const storage = new ProjectStorage(project), manager = new LifecycleManager(project);
  const run = manager.start({ issue: 'task-example', mode: 'manual', task: { category: 'maintenance',
    complexity: 'small', acceptanceCriteria: [{ id: 'test', description: 'Check application' }] } });
  writeFileSync(join(root, 'app.txt'), 'candidate');
  assert.equal(captureCodeEvidence(root), null);
  const code = commit(root, 'Reviewed code');
  manager.finish(run.runId, { summary: 'Fixed candidate', details: { outcome: { criteria: [
    { id: 'test', status: 'passed', source: 'test', evidence: 'Local fixture check' },
  ] } } });
  const preview = manager.preview(run.runId);
  manager.export(run.runId, preview.previewId);
  const key = 'reports/run-' + run.runId + '.json';
  const entry = storage.read().records.get(key);
  assert.equal(entry.record.codeEvidence.commit, code);
  assert.equal(manager.validate(run.runId, base).state, 'VALIDATED');
  const head = commit(root, 'Report');
  assert.equal(treeHash(localTree(root, head)), entry.record.codeEvidence.treeHash);
  const tree = localTree(root, head);
  const treeSha = git(root, 'rev-parse', head + '^{tree}');
  const remote = { head, tree, treeSha, calls: [], snapshot: { number: prNumber, headRefOid: head,
    baseRefName: 'main', url: 'https://github.com/' + repo + '/pull/' + prNumber,
    state: 'OPEN', mergedAt: null, closedAt: null, reviewDecision: 'APPROVED',
    reviews: [{ id: 'review', state: 'APPROVED', commit: { oid: base }, submittedAt: null,
      body: 'PRIVATE REVIEW', author: { login: 'PRIVATE AUTHOR' } }],
    statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }] },
    files: [{ filename: '.ai-context/' + key, status: 'added' }], truncated: false };
  const execute = (bin,args) => {
    assert.equal(bin, 'gh'); assert.equal(args.includes('--method'), false); remote.calls.push(args);
    let data;
    if (args[0] === 'pr' && args[1] === 'view') { data = remote.snapshot; }
    else if (args[0] === 'pr' && args[1] === 'list') { data = [{ number: prNumber, headRefOid: remote.head }]; }
    else if (args.at(-1).includes('/pulls/' + prNumber + '/files?')) { data = remote.files; }
    else if (args.at(-1).endsWith('/git/commits/' + remote.head)) { data = { sha: remote.head, tree: { sha: remote.treeSha } }; }
    else if (args.at(-1).endsWith('/git/trees/' + remote.treeSha + '?recursive=1')) {
      data = { sha: remote.treeSha, truncated: remote.truncated, tree: remote.tree };
    } else { throw Error('Unexpected read-only request'); }
    return JSON.stringify(data);
  };
  return { temp, root, config, project, storage, manager, base, code, head, runId: run.runId, key, entry, remote, execute };
}
const collect = f => collectPr(f.project, prNumber, f.head, f.execute);
function merge(f) { git(f.root, 'checkout', 'main'); git(f.root, 'merge', '--no-edit', 'task'); }

test('report binds exact code excluding evidence; strict PR validator detects stale code', t => {
  const f = fixture(t);
  assert.equal(f.storage.validate({ base: f.base, head: f.head, committed: true, requireBoundReport: true }).newReports, 1);
  assert.equal(cmd(f.root, 'storage', 'validate', '--base=' + f.base, '--head=' + f.head,
    '--committed', '--require-bound-report').newReports, 1);
  writeFileSync(join(f.root, 'app.txt'), 'revised');
  assert.throws(() => f.manager.validate(f.runId, f.base), /Code changed after task finish/);
  const changed = commit(f.root, 'Revised code');
  assert.throws(() => f.storage.validate({ base: f.base, head: changed, committed: true, requireBoundReport: true }), /exact PR head/);
  assert.equal(f.storage.validate({ base: f.base, requireReport: true, committed: true }).newReports, 1);
});

test('verified PR observation is immutable, sanitized, deduplicated and preserves failed CI', t => {
  const f = fixture(t);
  assert.equal(pending(f.project).reports[0].status, 'UNBOUND');
  const a = collect(f);
  assert.equal(a.matched, 1); assert.equal(a.count, 3);
  assert.equal(a.artifacts.find(x => x.record.type === 'ci').record.status, 'failed');
  assert.equal(a.artifacts.find(x => x.record.type === 'review').record.status, 'unknown');
  assert.doesNotMatch(JSON.stringify(a), /PRIVATE REVIEW|PRIVATE AUTHOR/);
  assert.equal(f.storage.validate().counts.feedback, 0);
  assert.deepEqual(previewBatch(f.project, a.batchId).artifacts, a.artifacts);
  assert.equal(collect(f).batchId, a.batchId);
  assert.equal(exportBatch(f.project, a.batchId).written.length, 3);
  assert.equal(exportBatch(f.project, a.batchId).written.length, 0);
  assert.equal(collect(f).count, 0);
  assert.equal(pending(f.project).reports[0].status, 'PENDING');
  f.remote.snapshot.statusCheckRollup[0].conclusion = 'SUCCESS';
  f.remote.snapshot.state = 'MERGED';
  f.remote.snapshot.mergedAt = '2026-01-01T00:00:00Z';
  const next = collect(f);
  assert.equal(next.count, 2);
  exportBatch(f.project, next.batchId);
  assert.equal(pending(f.project).pending, 0);
  assert.equal(f.storage.validate().counts.feedback, 5);
  // Historical failure survives a later pass and becomes a learning signal only after merge.
  assert.equal(check(f.project).status, 'NOT_READY');
  commit(f.root, 'Observed CI');
  merge(f);
  assert.equal(check(f.project).status, 'READY');
  assert.equal(check(f.project).reasons[0].type, 'QA_FAILURES');
});

test('collect after merge in a fresh clone without local archive; manual feedback also works', t => {
  const f = fixture(t);
  merge(f);
  const clone = join(f.temp, 'clone');
  git(f.temp, 'clone', '-q', '--no-hardlinks', f.root, clone);
  const cloneConfig = { ...f.config, storage: { ...f.config.storage, local: { path: join(f.temp, 'clone-state') } } };
  writeFileSync(join(clone, 'ai-context.config.json'), json(cloneConfig));
  const project = openProject(clone);
  assert.equal(project.store.exists('reports'), false);
  f.remote.snapshot.state = 'MERGED'; f.remote.snapshot.mergedAt = '2026-01-01T00:00:00Z';
  const result = collectPr(project, prNumber, f.head, f.execute);
  assert.equal(result.matched, 1);
  exportBatch(project, result.batchId);
  assert.equal(collectPr(project, prNumber, f.head, f.execute).count, 0);
  const input = { type: 'user-feedback', source: 'user', status: 'needs-changes', note: 'One criterion needs refinement',
    reference: 'Explicit user observation' };
  const manual = recordShared(project, 'task-example', f.runId, input);
  exportBatch(project, manual.batchId);
  assert.equal(recordShared(project, 'task-example', f.runId, input).count, 0);
  assert.equal(project.store.exists('reports'), false);
  assert.equal(new ProjectStorage(project).validate().counts.feedback, 4);
});

test('missing, changed, mismatched or legacy report cannot be bound to a remote head', t => {
  const f = fixture(t);
  assert.throws(() => collectPr(f.project, prNumber, 'f'.repeat(40), f.execute), /head changed/);
  f.remote.snapshot.baseRefName = 'wrong';
  assert.throws(() => collect(f), /base mismatch/);
  f.remote.snapshot.baseRefName = 'main';
  f.remote.truncated = true;
  assert.throws(() => collect(f), /Incomplete PR tree/);
  f.remote.truncated = false;
  const app = f.remote.tree.find(item => item.path === 'app.txt');
  const original = app.sha; app.sha = 'e'.repeat(40);
  assert.equal(collect(f).skipped[0].reason, 'code-tree-changed');
  app.sha = original;
  const report = f.remote.tree.find(item => item.path === '.ai-context/' + f.key);
  report.sha = 'f'.repeat(40);
  assert.equal(collect(f).skipped[0].reason, 'report-blob-mismatch');
  assert.equal(f.storage.validate().counts.feedback, 0);
  assert.equal(f.project.store.exists('feedback/batches'), false);
});

test('bounded task-start sync is opt-in, returns reviewable batches and does not export', t => {
  const f = fixture(t);
  assert.deepEqual(syncPending({ ...f.project, config: { ...f.config, feedback: { autoSync: false } } }, 2,
    () => { throw Error('No network permitted'); }), { status: 'DISABLED' });
  const result = syncPending(f.project, 2, f.execute);
  assert.equal(result.status, 'CHECKED'); assert.equal(result.scanned, 1);
  assert.equal(result.results[0].count, 3);
  assert.equal(f.storage.validate().counts.feedback, 0);
  const batch = result.results[0].batchId;
  assert.equal(cmd(f.root, 'feedback', 'preview', '--batch=' + batch).count, 3);
  assert.equal(cmd(f.root, 'feedback', 'export', '--batch=' + batch).written.length, 3);
  assert.equal(cmd(f.root, 'feedback', 'pending').pending, 1);
});

test('batch tampering and mismatched feedback parent reject without writes', t => {
  const f = fixture(t);
  const a = collect(f);
  const path = f.project.store.path('feedback/batches/' + a.batchId + '.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data.records[0].record.status = 'closed';
  writeFileSync(path, json(data));
  assert.throws(() => exportBatch(f.project, a.batchId), /integrity/);
  const changed = { ...a.artifacts[0].record, data: { ...a.artifacts[0].record.data,
    pr: { ...a.artifacts[0].record.data.pr, reportChecksum: '0'.repeat(64) } } };
  assert.throws(() => f.storage.write([createRecord('fixture', 'feedback', changed)]), /binding/);
  assert.equal(f.storage.validate().counts.feedback, 0);
});

test('historical interventions import through the shared CLI without rewriting a merged report', t => {
  const f = fixture(t);
  merge(f);
  const old = readFileSync(join(f.root,'.ai-context',f.key),'utf8');
  assert.equal(check(f.project).coverage.unknownInterventions,1);
  const input = {type:'intervention',source:'agent',status:'complete',
    data:{coverage:'complete',events:[{eventId:'a'.repeat(64),category:'ci-failure'}]}};
  const path = join(f.temp,'intervention.json');
  writeFileSync(path,json(input));
  const result = cmd(f.root,'feedback','record-shared','--task-id=example','--run-id='+f.runId,'--event='+path);
  assert.equal(result.count,1);
  assert.equal(cmd(f.root,'feedback','preview','--batch='+result.batchId).count,1);
  assert.equal(cmd(f.root,'feedback','export','--batch='+result.batchId).written.length,1);
  assert.equal(cmd(f.root,'feedback','export','--batch='+result.batchId).written.length,0);
  assert.equal(cmd(f.root,'feedback','record-shared','--task-id=example','--run-id='+f.runId,'--event='+path).count,0);
  assert.equal(readFileSync(join(f.root,'.ai-context',f.key),'utf8'),old);
  assert.equal(check(f.project).coverage.unknownInterventions,1,'unmerged observations do not affect trigger');
  commit(f.root,'Historical intervention evidence');
  const next=check(f.project);
  assert.equal(next.coverage.unknownInterventions,0);
  assert.equal(next.coverage.knownInterventions,1);
  assert.equal(next.coverage.distinctUnreviewedInterventionEvents,1);
  assert.equal(next.signals.find(x=>x.type==='HUMAN_INTERVENTIONS').actual,1);
  assert.equal(f.storage.validate().counts.feedback,1);
  const conflicting=recordShared(f.project,'task-example',f.runId,{...input,status:'partial',
    data:{coverage:'partial',events:[{eventId:'b'.repeat(64),category:'defect'}]}});
  assert.throws(()=>exportBatch(f.project,conflicting.batchId),/Conflicting complete/);
  assert.equal(f.storage.validate().counts.feedback,1);
});
