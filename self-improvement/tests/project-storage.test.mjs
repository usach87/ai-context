import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalStorage } from '../storage/index.mjs';
import { ProjectStorage, prepareExport } from '../storage/project-storage.mjs';
import { createRecord, digest, json, parseRecord } from '../storage/project-records.mjs';
import { openProject, validateConfig } from '../config.mjs';
import { buildSnapshot, readProposal, saveProposal, readSnapshot } from '../learning/index.mjs';
import { prepareReview, saveReview, checkIds } from '../review/index.mjs';
import { restoreProposal, portableStatus } from '../learning/portable.mjs';
import { version } from '../version.mjs';

const cli = fileURLToPath(new URL('../../bin/ai-context.mjs', import.meta.url));
const runId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';
const localKey = id => 'reports/issue-task-sample-run-' + id + '.json';
const configFor = path => ({ projectId: 'fixture', modules: { selfImprovement: true },
  storage: { local: { path }, project: { enabled: true, acknowledgeGitHistory: true } } });
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function exec(root, ...args) {
  return execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'ai-context-project-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, 'project'); mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  const config = configFor(join(temp, 'local'));
  writeFileSync(join(root, 'ai-context.config.json'), json(config));
  const project = openProject(root);
  const storage = new ProjectStorage(project);
  return { temp, root, config, project, storage };
}
function report(id = runId, overrides = {}) {
  return { schemaVersion: 2, issue: 'task-sample', runId: id,
    summary: 'Avoid duplicate requests by checking the request cache.',
    status: 'completed', recordedAt: '2026-01-02T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:00.000Z', source: 'manual',
    task: { category: 'maintenance', complexity: 'small',
      acceptanceCriteria: [{ id: 'check', description: 'Request is not duplicated' }] },
    configuration: { baseCommit: null, instructionsHash: null, model: null, aiContextVersion: version },
    usage: null, usageByRole: { root: null, subagents: null },
    outcome: { verificationStatus: 'passed', criteria: [{ id: 'check', status: 'passed', source: 'test',
      evidence: 'Regression test passed' }], criteriaMet: 1, criteriaTotal: 1, revisionCount: 1,
      humanInterventions: null, unresolvedFindings: 0 },
    delegations: [{ role: 'reviewer', scope: 'Cache logic', result: 'Reviewed' }],
    findings: [{ id: 'cache', role: 'reviewer', summary: 'The repeated call bypassed the cache.' }],
    checks: [{ name: 'unit tests', result: 'passed' }], decisions: [{ findingId: 'cache',
      status: 'accepted', reason: 'One request per cache key.' }],
    sessionId: 'RAW_SESSION_NOT_FOR_GIT', commands: [{ command: 'RAW_COMMAND', result: 'RAW_LOG' }],
    paths: ['RAW_PATH'], actions: [{ tool: 'RAW_TOOL' }], ...overrides };
}
function saveReport(project, id = runId, overrides) {
  project.store.mkdir('reports');
  project.store.writeOnce(localKey(id), json(report(id, overrides)));
}
function commit(root, message) { git(root, 'add', '.'); git(root, 'commit', '-qm', message); return git(root, 'rev-parse', 'HEAD'); }

test('fingerprint version is optional, bounded and preserved in shared reports', () => {
  const store = configuration => createRecord('fixture-project', 'report', report(runId, { configuration })).entry.record.configuration;
  const base = { baseCommit: null, instructionsHash: 'a'.repeat(64), model: null, aiContextVersion: version };
  assert.deepEqual(store(base), base);
  assert.equal(store({ ...base, instructionsHashVersion: 2 }).instructionsHashVersion, 2);
  assert.throws(() => store({ ...base, instructionsHashVersion: 3 }), /enum/);
  assert.throws(() => store({ ...base, instructionsHash: null, instructionsHashVersion: 2 }), /without fingerprint/);
});

test('explicit opt-in, no remote configuration, no writes by default', t => {
  const { config, root, storage } = fixture(t);
  assert.throws(() => validateConfig({ ...config, storage: { ...config.storage, project: { enabled: true } } }), /acknowledgeGitHistory/);
  assert.throws(() => validateConfig({ ...config, storage: { ...config.storage, remote: { enabled: true } } }), /Remote Storage/);
  assert.throws(() => new ProjectStorage({ root, config: { ...config, storage: { ...config.storage,
    project: { enabled: false } } } }), /disabled/);
  assert.equal(existsSync(join(root, '.ai-context')), false);
  storage.init();
  assert.equal(storage.validate().total, 0);
});

test('export report and feedback preserves semantic evidence but excludes raw fields', t => {
  const { project, storage } = fixture(t);
  storage.init(); saveReport(project);
  const payload = { schemaVersion: 1, issue: 'task-sample', runId, type: 'user-feedback',
    source: 'user', status: 'accepted', observedAt: null, data: { note: 'This fixes the duplication.', reference: 'review note' } };
  project.store.writeOnce('feedback.jsonl', JSON.stringify({ ...payload,
    id: digest(JSON.stringify(payload)), recordedAt: '2026-01-03T00:00:00.000Z' }) + '\n');
  const entries = prepareExport(project, { taskId: 'sample', runId });
  assert.equal(entries.length, 2);
  assert.match(entries[0].content, /request cache/);
  assert.doesNotMatch(entries[0].content, /RAW_|sessionId|commands|actions|paths/);
  assert.equal(storage.validate().total, 0, 'preview does not write');
  storage.write(entries); storage.write(entries);
  assert.equal(storage.validate().total, 2);
  assert.throws(() => storage.evidence(), /commit|Commit/);
  commit(project.root, 'Record report');
  const snapshot = buildSnapshot(project.store, 20, storage.evidence());
  assert.equal(snapshot.runs[0].provenance, 'project-reported');
  assert.equal(snapshot.runs[0].feedback.items[0].note, 'This fixes the duplication.');
  assert.equal(snapshot.coverage.source, 'project-git-reported');
  assert.equal(snapshot.metrics.tokens.unknown, 1);
});

test('tripwires, canonical checksum and source outcome validation fail closed', t => {
  const { project, storage } = fixture(t); storage.init();
  const fakeToken = 'ghp_' + 'X'.repeat(30);
  saveReport(project, runId, { summary: fakeToken });
  assert.throws(() => prepareExport(project, { taskId: 'sample', runId }), /Potential secret/);
  assert.equal(storage.validate().total, 0);
  assert.throws(() => createRecord('fixture', 'report', report(runId, { summary: 'Contact person@example.invalid' })), /Potential secret/);
  assert.throws(() => createRecord('fixture', 'report', report(runId, { outcome: {
    ...report().outcome, criteriaMet: 0 } })), /Inconsistent/);
  const entry = createRecord('fixture', 'report', report());
  const tampered = JSON.parse(entry.content); tampered.record.sessionId = 'hidden';
  assert.throws(() => parseRecord('fixture', entry.key, json(tampered)), /Invalid project artifact/);
  assert.throws(() => parseRecord('other-project', entry.key, entry.content), /Invalid project artifact/);
  assert.throws(() => parseRecord('fixture', 'reports/run-' + secondId + '.json', entry.content), /Invalid project artifact/);
});

test('PR validation enforces append-only history and a new report', t => {
  const { root, project, storage } = fixture(t);
  storage.init(); saveReport(project);
  storage.write(prepareExport(project, { taskId: 'sample', runId }));
  const base = commit(root, 'Initial task');
  assert.throws(() => storage.validate({ base, requireReport: true }), /new task report/);
  const next = createRecord('fixture', 'report', report(secondId));
  storage.write([next]);
  assert.equal(storage.validate({ base, requireReport: true }).newReports, 1);
  assert.throws(() => storage.validate({ base, requireReport: true, committed: true }), /Commit/);
  commit(root, 'Another task');
  assert.equal(storage.validate({ base, requireReport: true, committed: true }).newReports, 1);
  const first = createRecord('fixture', 'report', report());
  assert.throws(() => storage.write([createRecord('fixture', 'report', report(runId, { summary: 'Changed' }))]), /Immutable/);
  const file = join(root, '.ai-context', first.key);
  writeFileSync(file, createRecord('fixture', 'report', report(runId, { summary: 'Changed' })).content);
  assert.throws(() => storage.validate({ base }), /changed or deleted/);
  writeFileSync(file, first.content);
  rmSync(file);
  assert.throws(() => storage.validate({ base }), /changed or deleted/);
});

test('ignores, symlinks, arbitrary files and executable artifacts are rejected', t => {
  const { root, storage, temp } = fixture(t);
  writeFileSync(join(root, '.gitignore'), '.ai-context/\n');
  assert.throws(() => storage.init(), /ignored/);
  rmSync(join(root, '.gitignore')); storage.init();
  const file = join(root, '.ai-context', 'manifest.json');
  chmodSync(file, 0o700);
  assert.throws(() => storage.validate(), /file or size/);
  chmodSync(file, 0o600);
  writeFileSync(join(root, '.ai-context', 'raw.jsonl'), 'do not share');
  assert.throws(() => storage.validate(), /Unexpected/);
  rmSync(join(root, '.ai-context', 'raw.jsonl'));
  mkdirSync(join(temp, 'outside'));
  symlinkSync(join(temp, 'outside'), join(root, '.ai-context', 'reports'), 'dir');
  assert.throws(() => storage.validate(), /Symlink/);
});

test('CLI task workflow and a fresh clone can learn without the original local archive', t => {
  const { root, temp, config } = fixture(t);
  writeFileSync(join(root, 'AGENTS.md'), 'Existing rules\n');
  exec(root, 'init');
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /Existing rules/); assert.match(agents, /task-reporting/);
  exec(root, 'init'); assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), agents);
  assert.match(exec(root, 'skill', 'task-reporting'), /task export/);
  const base = commit(root, 'Enable shared storage');
  git(root, 'checkout', '-qb', 'task-branch');
  exec(root, 'report', 'start', '--mode=manual', '--task-id=sample');
  const finish = exec(root, 'report', 'finish', '--mode=manual', '--task-id=sample', '--summary=Fixed fixture request');
  const id = /runId: ([a-f0-9-]{36})/.exec(finish)[1];
  const preview = JSON.parse(exec(root, 'storage', 'preview', '--task-id=sample', '--run-id=' + id));
  assert.equal(preview.artifacts.length, 1);
  exec(root, 'storage', 'export', '--task-id=sample', '--run-id=' + id);
  assert.equal(JSON.parse(exec(root, 'storage', 'validate', '--base=' + base, '--require-report')).newReports, 1);
  commit(root, 'Implement and report task');
  git(root, 'checkout', 'main'); git(root, 'merge', '--no-edit', 'task-branch');
  const clone = join(temp, 'clone');
  git(temp, 'clone', '-q', '--no-hardlinks', root, clone);
  writeFileSync(join(clone, 'ai-context.config.json'), json(configFor(join(temp, 'clone-local'))));
  assert.equal(existsSync(join(temp, 'clone-local')), false);
  const result = JSON.parse(exec(clone, 'learning', 'prepare'));
  assert.equal(result.coverage.selectedRuns, 1);
  const snapshot = JSON.parse(readFileSync(result.path, 'utf8'));
  assert.equal(snapshot.runs[0].summary, 'Fixed fixture request');
  assert.equal(snapshot.runs[0].provenance, 'project-reported');
  assert.equal(existsSync(join(temp, 'clone-local', 'reports')), false);
  assert.equal(existsSync(join(temp, 'clone-local', 'learning', 'activation')), false);
  assert.equal(JSON.parse(exec(clone, 'storage', 'status')).total, 1);
});

test('learning artifact export is explicit and verifies original hash; approval is only audit metadata', t => {
  const { project, storage } = fixture(t); storage.init();
  const pid = 'a'.repeat(64), baseline = 'b'.repeat(40);
  const payload = { schemaVersion: 1, stage: 'decision', identity: { proposalId: pid, baselineCommit: baseline },
    data: { decision: 'APPROVED', recordedAt: '2026-01-01T00:00:00Z' } };
  const path = 'learning/activation/' + pid + '-' + baseline + '-decision.json';
  project.store.mkdir('learning/activation');
  project.store.writeOnce(path, json({ ...payload, eventId: digest(JSON.stringify(payload)) }));
  const entries = prepareExport(project, { artifact: path });
  assert.equal(entries[0].entry.kind, 'activation');
  assert.equal(entries[0].entry.record.decision, 'APPROVED');
  assert.equal(Object.hasOwn(entries[0].entry.record, 'data'), false);
  storage.write(entries);
  assert.equal(storage.validate().counts.activation, 1);
  assert.throws(() => prepareExport(project, { artifact: '../../.env' }), /Unsupported/);
  project.store.write(path, json({ ...payload, eventId: 'c'.repeat(64) }));
  assert.throws(() => prepareExport(project, { artifact: path }), /integrity/);
});

test('two independent PR branches merge unique report files without shared journal conflicts', t => {
  const { root, storage } = fixture(t);
  storage.init();
  const base = commit(root, 'Enable shared storage');
  git(root, 'checkout', '-qb', 'task-a');
  storage.write([createRecord('fixture', 'report', report())]);
  commit(root, 'Task A');
  git(root, 'checkout', '-qb', 'task-b', base);
  storage.write([createRecord('fixture', 'report', report(secondId, { issue: 'task-other' }))]);
  commit(root, 'Task B');
  git(root, 'checkout', 'main');
  git(root, 'merge', '--no-edit', 'task-a');
  const first = git(root, 'rev-parse', 'HEAD');
  git(root, 'merge', '--no-edit', 'task-b');
  const result = storage.validate({ base: first, requireReport: true, committed: true });
  assert.equal(result.newReports, 1);
  assert.equal(result.total, 2);
  assert.equal(storage.evidence().reports.length, 2);
});

test('export all learning stages as sanitized historical records, not gate state', t => {
  const { project, storage } = fixture(t); storage.init();
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  const base = '1'.repeat(40), candidate = '2'.repeat(40);
  const now = '2026-01-02T00:00:00.000Z';
  const ref = 'run:task-sample:' + runId;
  function local(dir, filename, key, payload) {
    const id = digest(JSON.stringify(payload));
    const path = dir + '/' + (filename ?? id) + '.json';
    project.store.mkdir(dir);
    project.store.writeOnce(path, json({ ...payload, [key]: id }));
    return path;
  }
  const proposal = local('learning/proposals', null, 'proposalId', { schemaVersion: 1,
    status: 'PROPOSED', snapshotId: a, kind: 'test', scope: 'single-incident',
    evidenceRefs: [ref], distinctIssues: 1, title: 'Prevent duplicated request', observation: 'Repeated call',
    hypothesis: 'A regression test will catch duplication', uncertainty: 'One observed incident',
    targetPath: 'tests/cache.test.mjs', proposedChange: 'Add a regression test', expectedEffect: 'Catch regression',
    risks: 'Test fixture drift', evaluations: [{ task: 'Repeat the call', criterion: 'One request', regression: 'Existing test passes' }] });
  const pid = JSON.parse(project.store.read(proposal)).proposalId;
  const review = local('learning/reviews', pid + '-' + base, 'reviewId', { schemaVersion: 1,
    proposalId: pid, snapshotId: a, baselineCommit: base, independent: true, reviewerRef: 'RAW_REVIEWER_ID',
    checks: ['evidence','generalization','instructions','scope','security','evaluation'].map(id =>
      ({ id, status: 'pass', evidenceRefs: [ref], notes: 'Synthetic review' })),
    conclusion: 'Scoped test', verdict: 'PASS_FOR_EVALUATION' });
  const reviewId = JSON.parse(project.store.read(review)).reviewId;
  const plan = local('learning/evaluations/plans', pid + '-' + base, 'planId', { schemaVersion: 1,
    proposalId: pid, reviewId, snapshotId: a, aiContextVersion: version, baselineCommit: base, candidateCommit: candidate,
    targetPath: 'tests/cache.test.mjs', model: 'fixture-model', settings: 'RAW_MODEL_SETTINGS', environment: 'RAW_ENVIRONMENT',
    createdAt: now, hardening: { metric: 'revisionCount', minDelta: 1, runtimeHash: a,
      treeHashes: { baseline: a, candidate: a }, contextFiles: ['AGENTS.md'], preparerRef: 'RAW_PREPARER', reviewerRef: 'RAW_REVIEWER' },
    tasks: [{ id: 'target-1', kind: 'target', prompt: 'RAW_TRIAL_PROMPT',
      criteria: [{ id: 'objective', description: 'One request' }], issues: { baseline: 1, candidate: 2 } }] });
  const planId = JSON.parse(project.store.read(plan)).planId;
  const trial = { issue: 1, runId, status: 'completed', totalTokens: 10, sessionId: 'RAW_SESSION',
    quality: { revisionCount: 1, humanInterventions: null, unresolvedFindings: 0 }, outputHash: a, changedFiles: 1,
    criteria: [{ id: 'objective', status: 'passed', source: 'test', evidence: 'Test passed' }] };
  const evaluation = local('learning/evaluations/results', pid + '-' + base, 'evaluationId', { schemaVersion: 1,
    proposalId: pid, reviewId, snapshotId: a, planId, aiContextVersion: version,
    baselineCommit: base, candidateCommit: candidate, independent: true, comparable: true, candidateMatches: true,
    evaluatorRef: 'RAW_EVALUATOR_REF', rows: [{ taskId: 'target-1', kind: 'target', baseline: trial,
      candidate: { ...trial, issue: 2, runId: secondId }, notes: 'Independent test observation' }],
    conclusion: 'Fixture passed', qualityPolicy: { metric: 'revisionCount', minDelta: 1 }, improved: 1, regression: false, incomplete: false, verdict: 'PASS_FOR_APPROVAL' });
  const activation = local('learning/activation', pid + '-' + base + '-activated', 'eventId', {
    schemaVersion: 1, identity: { proposalId: pid, baselineCommit: base }, stage: 'activated',
    data: { prEventId: 'RAW_RECEIPT', mergedAt: now } });
  const activationId = JSON.parse(project.store.read(activation)).eventId;
  const monitorPlan = local('learning/monitoring/plans', activationId, 'planId', { schemaVersion: 1,
    activationId, proposalId: pid, aiContextVersion: version, primaryMetric: 'success', mergeCommit: candidate,
    preparedAt: now, followupDays: 7, minIssues: 5, windows: { baseline: [now, now], post: [now, now] } });
  const monitorPlanId = JSON.parse(project.store.read(monitorPlan)).planId;
  const names = ['success','tokens','revisions','interventions','unresolved','ciFailure'];
  const cohort = { issues: 0, metrics: Object.fromEntries(names.map(name => [name, { known: 0, unknown: 0, mean: null }])),
    confirmedRegressionIssues: 0, regressionFeedbackIssues: 0, observedAcceptanceIssues: 0 };
  const monitor = local('learning/monitoring/results', null, 'resultId', { schemaVersion: 1,
    activationId, planId: monitorPlanId, asOf: now, rolledBack: false, windowComplete: false,
    status: 'INSUFFICIENT_DATA', recommendation: 'COLLECT_MORE_COMPARABLE_REPORTS', baseline: cohort, post: cohort,
    comparisons: Object.fromEntries(names.map(name => [name, { status: 'INSUFFICIENT_DATA', delta: null }])),
    selected: 'RAW_MONITOR_REPORTS' });
  for (const path of [proposal, review, plan, evaluation, activation, monitorPlan, monitor]) {
    const entries = prepareExport(project, { artifact: path });
    assert.equal(entries.length, 1);
    assert.doesNotMatch(entries[0].content, /RAW_/);
    storage.write(entries);
  }
  assert.equal(storage.validate().total, 7);
  assert.equal(storage.validate().counts['monitoring-plan'], 1);
});


test('portable recipe restores exact snapshot and proposal in fresh clone without importing gate state', t => {
  const f = fixture(t);
  f.storage.init();
  writeFileSync(join(f.root, 'AGENTS.md'), 'Run checks.\n');
  f.storage.write([createRecord('fixture','report',report())]);
  const source = commit(f.root,'Shared evidence');
  const prepared = JSON.parse(exec(f.root,'learning','prepare','--limit=20'));
  const snapshot = readSnapshot(f.project.store,prepared.snapshotId);
  const { artifact: proposal } = saveProposal(f.project.store,snapshot.snapshotId,{
    kind:'test',scope:'single-incident',evidenceRefs:[snapshot.runs[0].ref],title:'Test cache',
    observation:'Duplicate requests',hypothesis:'Regression test detects duplicate requests',
    uncertainty:'One sample',targetPath:'tests/cache.test.mjs',proposedChange:'Add focused test',
    expectedEffect:'Detect duplicate requests',risks:'Fixture scope',
    evaluations:[{task:'Repeat request',criterion:'One request',regression:'Valid response'}],
  });
  const recipe = prepareExport(f.project,{artifact:prepared.artifact})[0];
  assert.equal(recipe.entry.record.sourceCommit,source);
  assert.ok(recipe.content.length < 3000);
  assert.doesNotMatch(recipe.content,/Duplicate requests|RAW_|sessionId/);
  const proposalKey = 'learning/proposals/' + proposal.proposalId + '.json';
  f.storage.write([recipe,...prepareExport(f.project,{artifact:proposalKey})]);
  const sharedHead = commit(f.root,'Recipe and proposal');
  const review = saveReview(f.project.store,proposal.proposalId,{
    proposalId:proposal.proposalId,snapshotId:snapshot.snapshotId,baselineCommit:sharedHead,
    independent:true,reviewerRef:'original-reviewer',
    checks:checkIds.map(id=>({id,status:'pass',notes:'Checked fixture',evidenceRefs:[snapshot.runs[0].ref]})),
    conclusion:'Verified scope',
  },f.root);
  f.storage.write(prepareExport(f.project,{artifact:'learning/reviews/'+proposal.proposalId+'-'+sharedHead+'.json'}));
  // Late evidence must not alter the historical snapshot.
  f.storage.write([createRecord('fixture','report',report(secondId,{summary:'New task later'}))]);
  commit(f.root,'Review observation and new report');
  const clone=join(f.temp,'portable-clone');
  git(f.temp,'clone','-q','--no-hardlinks',f.root,clone);
  const config=configFor(join(f.temp,'portable-local'));
  writeFileSync(join(clone,'ai-context.config.json'),json(config));
  git(clone,'config','user.name','Fixture');git(clone,'config','user.email','fixture@example.invalid');
  const head=commit(clone,'Use separate local state');
  const project=openProject(clone);
  const status=JSON.parse(exec(clone,'learning','status','--proposal='+proposal.proposalId));
  assert.equal(status.localProposal,false);assert.equal(status.localSnapshot,false);
  assert.equal(status.observations[0].id,review.artifact.reviewId);
  const restored=JSON.parse(exec(clone,'learning','restore','--proposal='+proposal.proposalId));
  assert.equal(restored.authorizationImported,false);
  assert.deepEqual(readSnapshot(project.store,snapshot.snapshotId),snapshot);
  assert.deepEqual(readProposal(project.store,proposal.proposalId).proposal,proposal);
  assert.equal(project.store.exists('learning/reviews'),false);
  assert.equal(project.store.exists('learning/evaluations'),false);
  assert.equal(project.store.exists('learning/activation'),false);
  assert.equal(project.store.exists('reports'),false);
  const next=prepareReview(project.store,proposal.proposalId,clone);
  assert.equal(next.baselineCommit,head);assert.equal(next.existingReview,null);
  assert.deepEqual(restoreProposal(project,proposal.proposalId),restored);
  assert.equal(portableStatus(project,proposal.proposalId).localProposal,true);
  // An uncommitted edit to the shared recipe cannot change restored evidence.
  writeFileSync(join(clone,'.ai-context',recipe.key),'{}\n');
  assert.equal(restoreProposal(project,proposal.proposalId).snapshotId,snapshot.snapshotId);
  const localKey='learning/proposals/'+proposal.proposalId+'.json';
  project.store.write(localKey,'{}\n');
  assert.throws(()=>restoreProposal(project,proposal.proposalId),/Immutable local learning conflict/);
  assert.equal(project.store.read(localKey),'{}\n');
});

test('portable recipes reject missing references, wrong digest, and unavailable source ancestry', t => {
  const f=fixture(t); f.storage.init();
  f.storage.write([createRecord('fixture','report',report())]);commit(f.root,'Shared evidence');
  const prep=JSON.parse(exec(f.root,'learning','prepare'));
  const entry=prepareExport(f.project,{artifact:prep.artifact})[0];
  const {recipeId,...original}=entry.entry.record;
  const make=changes=>{const payload={...original,...changes};return createRecord('fixture','snapshot',{...payload,recipeId:digest(JSON.stringify(payload))});};
  const missing=make({runRefs:['run:task-sample:'+secondId]});
  assert.throws(()=>f.storage.write([missing]),/missing report or feedback/);
  assert.throws(()=>createRecord('fixture','snapshot',{...original,recipeId:'0'.repeat(64)}),/Invalid portable snapshot recipe/);
  const snapshot=readSnapshot(f.project.store,prep.snapshotId);
  const {artifact:p}=saveProposal(f.project.store,snapshot.snapshotId,{
    kind:'test',scope:'single-incident',evidenceRefs:[snapshot.runs[0].ref],title:'Test cache',
    observation:'Duplicate requests',hypothesis:'Test detects issue',uncertainty:'One sample',
    targetPath:'tests/cache.test.mjs',proposedChange:'Add test',expectedEffect:'Detect issue',
    risks:'Fixture scope',evaluations:[{task:'Repeat',criterion:'One request',regression:'Valid response'}],
  });
  const wrong=make({sourceCommit:'f'.repeat(40)});
  f.storage.write([wrong,...prepareExport(f.project,{artifact:'learning/proposals/'+p.proposalId+'.json'})]);
  commit(f.root,'Invalid source observation');
  assert.throws(()=>restoreProposal(f.project,p.proposalId,wrong.entry.record.recipeId),/Git ancestry/);
  const wrongLimit=make({limit:1,runRefs:[],feedbackRefs:[]});
  f.storage.write([wrongLimit]);commit(f.root,'Mismatched selection observation');
  assert.throws(()=>restoreProposal(f.project,p.proposalId,wrongLimit.entry.record.recipeId),/reconstruction mismatch/);
});
