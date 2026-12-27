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
import { assess, check } from '../../triggers/engine/index.mjs';
import { triggerPolicy } from '../../triggers/policy.mjs';
import { feedbackId, feedbackLinks, sharedFeedback } from '../normalize/index.mjs';
import { buildSnapshot } from '../../learning/index.mjs';
import { committedEvidence } from '../../learning/portable.mjs';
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
    } else if (args.at(-1).endsWith('/actions/jobs/1') && remote.job) {
      data = { id: 1, run_id: 5, run_attempt: 1, conclusion: 'failure', ...remote.job };
    } else if (args.at(-1).endsWith('/actions/runs/5/attempts/1') && remote.run) { data = remote.run;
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
  const changed = structuredClone(a.artifacts[0].record);
  changed.data.reports[0].reportChecksum = '0'.repeat(64);
  changed.id = feedbackId(changed);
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

function multipleReports(f) {
  const others = Array.from({length:3}, (_,i) => createRecord('fixture', 'report', {
    ...f.entry.record, issue:'task-extra-'+i, runId: '0000000'+(i+1)+'-1111-4111-8111-111111111111',
  }));
  f.storage.write(others);
  f.head = commit(f.root, 'Additional reports for same reviewed code');
  f.remote.head = f.head;
  f.remote.snapshot.headRefOid = f.head;
  f.remote.tree = localTree(f.root, f.head);
  f.remote.treeSha = git(f.root, 'rev-parse', f.head + '^{tree}');
  f.remote.files.push(...others.map(item=>({filename:'.ai-context/'+item.key,status:'added'})));
  return others;
}
const entriesFor = artifacts => artifacts.map(({record})=>createRecord('fixture','feedback',record));

test('four reports produce three shared observations, and mixed v1/v2 stays equivalent', t => {
  const f=fixture(t);
  multipleReports(f);
  const a=collect(f);
  assert.equal(a.matched,4);
  assert.equal(a.count,3);
  assert.ok(a.artifacts.every(({record})=>record.schemaVersion===2 && record.data.reports.length===4));
  const grouped=entriesFor(a.artifacts);
  const legacy=grouped.flatMap(item=>feedbackLinks(item.entry.record).map(record=>createRecord('fixture','feedback',record)));
  assert.equal(legacy.length,12);
  const parents=f.storage.read().records;
  const combined=items=>new Map([...parents,...items.map(x=>[x.key,x.entry])]);
  const old=combined(legacy), current=combined(grouped), mixed=combined([...legacy,...grouped]);
  const policy=triggerPolicy(f.config);
  assert.deepEqual(assess(old,policy).signals,assess(current,policy).signals);
  assert.deepEqual(assess(old,policy).signals,assess(mixed,policy).signals);
  assert.equal(assess(current,policy).signals.find(x=>x.type==='QA_FAILURES').actual,4);
  assert.equal(sharedFeedback(mixed).length,12);
  assert.equal(assess(current,policy).coverage.physicalFeedbackRecords,3);
  const snapshot=records=>buildSnapshot(f.project.store,50,committedEvidence(records));
  assert.deepEqual(snapshot(old),snapshot(current));
  assert.deepEqual(snapshot(old),snapshot(mixed));
  // Existing immutable v1 observations suppress equivalent grouped re-collection.
  f.storage.write(legacy);
  assert.equal(collect(f).count,0);
  assert.equal(exportBatch(f.project,a.batchId).written.length,0);
  assert.equal(f.storage.validate().counts.feedback,12);
});
test('all grouped parent bindings must match exact head; no partial group on unavailable report', t => {
  const f=fixture(t);
  const others=multipleReports(f);
  const a=collect(f);
  const record=structuredClone(a.artifacts.find(x=>x.record.type==='ci').record);
  record.data.reports[1].reportChecksum='0'.repeat(64);
  record.id=feedbackId(record);
  assert.throws(()=>f.storage.write([createRecord('fixture','feedback',record)]),/binding/);
  const wrongHead=structuredClone(a.artifacts[0].record);
  wrongHead.data.pr.headSha=f.code;
  wrongHead.id=feedbackId(wrongHead);
  assert.throws(()=>f.storage.write([createRecord('fixture','feedback',wrongHead)]),/exact PR head/);
  const path='.ai-context/'+others[0].key;
  const blob=f.remote.tree.find(item=>item.path===path);
  blob.sha='f'.repeat(40);
  assert.equal(collect(f).count,0);
  assert.equal(f.storage.validate().counts.feedback,0);
});
test('grouped export preserves per-run coverage and replay writes no new files',t=>{
  const f=fixture(t);
  multipleReports(f);
  const a=collect(f);
  assert.equal(exportBatch(f.project,a.batchId).written.length,3);
  assert.equal(exportBatch(f.project,a.batchId).written.length,0);
  assert.equal(collect(f).count,0);
  assert.equal(pending(f.project).reports.length,4);
  assert.equal(f.storage.validate().counts.feedback,3);
  const records=f.storage.read().records;
  const result=assess(records,triggerPolicy(f.config));
  const one=sharedFeedback(records).find(e=>e.type==='ci');
  const reviewed='feedback:'+one.id;
  records.set('fixture-retrospective',{kind:'retrospective',record:{runRefs:['run:'+one.issue+':'+one.runId],feedbackRefs:[reviewed]}});
  const after=assess(records,triggerPolicy(f.config));
  assert.equal(result.signals.find(x=>x.type==='QA_FAILURES').actual,4);
  assert.equal(after.signals.find(x=>x.type==='QA_FAILURES').actual,3);
  assert.equal(after.coverage.unreviewedFeedback,11);
});

test('a merged false failure stays in history but stops counting after an exact re-observation', t => {
  const f = fixture(t);
  Object.assign(f.remote.snapshot, { state: 'MERGED', mergedAt: '2026-01-01T00:00:00Z' });
  Object.assign(f.remote.snapshot.statusCheckRollup[0], { completedAt: '2026-01-01T00:00:00Z' });
  const old = collect(f);
  exportBatch(f.project, old.batchId);
  commit(f.root, 'Older collector recorded a failure');
  merge(f);
  assert.equal(check(f.project).status, 'READY');
  assert.equal(buildSnapshot(f.project.store, 20, committedEvidence(f.storage.read().records)).metrics.observedCiFailures, 1);
  f.remote.snapshot.statusCheckRollup[0].detailsUrl = `https://github.com/${repo}/actions/runs/5/job/1`;
  assert.throws(() => collect(f), /job lookup failed/);
  f.remote.job = { steps: [], runner_id: 0, runner_name: '' };
  const next = collect(f);
  assert.deepEqual(next.artifacts.map(item => [item.record.type, item.record.status]), [['ci', 'not_started']]);
  exportBatch(f.project, next.batchId);
  assert.equal(collect(f).count, 0);
  assert.equal(pending(f.project).pending, 0);
  assert.equal(f.storage.validate().counts.feedback, 4);
  commit(f.root, 'Exact observation');
  const result = check(f.project);
  assert.equal(result.status, 'NOT_READY');
  assert.equal(result.signals.find(signal => signal.type === 'QA_FAILURES').actual, 0);
  assert.equal(buildSnapshot(f.project.store, 20, committedEvidence(f.storage.read().records)).metrics.observedCiFailures, 0);
  // The same head is rerun and really fails: a new fact which must count, once.
  f.remote.job = { steps: [{ name: 'Test' }], runner_id: 9, runner_name: 'hosted', started_at: '2026-01-02T00:00:00Z' };
  f.remote.run = { id: 5, run_attempt: 1, conclusion: 'failure' };
  f.remote.snapshot.statusCheckRollup[0].completedAt = '2026-01-02T00:05:00Z';
  const real = collect(f);
  assert.deepEqual(real.artifacts.map(item => [item.record.status, item.record.observedAt]),
    [['failed', '2026-01-02T00:05:00.000Z']]);
  exportBatch(f.project, real.batchId);
  assert.equal(collect(f).count, 0);
  commit(f.root, 'Real failure');
  assert.equal(check(f.project).signals.find(signal => signal.type === 'QA_FAILURES').actual, 1);
});
