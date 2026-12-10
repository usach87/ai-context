import { version } from '../version.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { startTrial, finishTrial } from '../evaluation/integrity.mjs';
import { openProject } from '../config.mjs';
import { ProjectStorage, prepareExport } from '../storage/project-storage.mjs';
import { prepareMonitoring, measureMonitoring, instructionHash } from '../monitoring/index.mjs';
import { monitoringHistory } from '../monitoring/shared.mjs';
import { digest, json } from '../storage/project-records.mjs';
import { LifecycleManager } from '../lifecycle/manager.mjs';
import { validateCandidate } from './candidate.mjs';
import { createRecord } from '../storage/project-records.mjs';
import { archiveRun, normalizeTask, normalizeOutcome } from '../reporting/report-v2.mjs';
import { prepare, saveProposal } from '../learning/index.mjs';
import { checkIds, saveReview } from '../review/index.mjs';
import { prepareEvaluation, recordEvaluation, taskInput } from '../evaluation/index.mjs';
import { preview, recordDecision, linkPr, readyToMerge, recordActivation, prepareRollback,
  recordRollback, previewRollback, approveRollback, readyRollback, cancelApproval, history } from './index.mjs';

function fixture(t, reviewStatus = 'pass', shared = false) {
  const state = mkdtempSync(join(tmpdir(), 'example-eval-state-'));
  const cwd = mkdtempSync(join(tmpdir(), 'example-eval-repo-'));
  t.after(() => {
    rmSync(state, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(cwd, 'AGENTS.md'), 'Do not bypass tests.\n');
  const controlDir = join(cwd, 'evaluation-controls');
  mkdirSync(controlDir, { recursive: true });
  writeFileSync(join(cwd, 'ai-context.config.json'), JSON.stringify({
    projectId: 'fixture-project', modules: { selfImprovement: true },
    storage: { local: { path: state }, ...(shared ? { project: { enabled: true, acknowledgeGitHistory: true } } : {}) },
    evaluation: { controlsPath: 'evaluation-controls/controls.json' },
    github: { repository: 'example-org/example-project', baseBranch: 'main',
      workflow: '.github/workflows/ci.yml', requiredJobs: ['Lint', 'Tests', 'Security'] },
  }));
  const controls = readFileSync(new URL('../evaluation/controls.json', import.meta.url));
  writeFileSync(join(controlDir, 'controls.json'), controls);
  mkdirSync(join(cwd, 'tests'));
  writeFileSync(join(cwd, 'tests/regression.test.mjs'), 'baseline\n');
  if (shared) { new ProjectStorage(openProject(cwd)).init(); }
  git('add', '.');
  git('commit', '-qm', 'baseline');
  const baseline = git('rev-parse', 'HEAD');
  const runId = 'a'.repeat(64);
  const ref = 'run:1:' + runId;
  const task = normalizeTask({});
  archiveRun(state, 1, runId, JSON.stringify({
    schemaVersion: 2, issue: 1, runId, recordedAt: '2026-01-01T00:00:00Z',
    task, outcome: normalizeOutcome(task), configuration: {}, findings: [], checks: [], decisions: [],
  }), null);
  const { snapshot } = prepare(state);
  const { artifact: proposal } = saveProposal(state, snapshot.snapshotId, {
    kind: 'test', scope: 'single-incident', title: 'Add regression test', evidenceRefs: [ref],
    observation: 'A regression was observed', hypothesis: 'A test could help', uncertainty: 'One incident',
    targetPath: 'tests/regression.test.mjs', proposedChange: 'Test case', expectedEffect: 'Detect it',
    risks: 'Fixture bias', evaluations: [{ task: 'Replay', criterion: 'Detect failure', regression: 'Valid case' }],
  });
  saveReview(state, proposal.proposalId, {
    proposalId: proposal.proposalId, snapshotId: snapshot.snapshotId, baselineCommit: baseline,
    reviewerRef: 'reviewer', independent: true,
    checks: checkIds.map(id => ({ id, status: reviewStatus, notes: 'Fixture evidence',
      evidenceRefs: ['evidence', 'generalization'].includes(id) ? [ref] : [] })),
    conclusion: 'Review complete',
  }, cwd);
  // Candidate commit is made in its own detached worktree, preserving original checkout.
  const variant = mkdtempSync(join(tmpdir(), 'example-eval-candidate-'));
  t.after(() => rmSync(variant, { recursive: true, force: true }));
  git('worktree', 'add', '--detach', variant, baseline);
  const childGit = (...args) => execFileSync('git', args, { cwd: variant, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (shared) { childGit('checkout', '-qb', 'learning-candidate'); }
  const preparation = shared ? beginPreparation(variant, 'prepare-candidate') : null;
  writeFileSync(join(variant, 'tests/regression.test.mjs'), 'candidate\n');
  childGit('add', '.');
  childGit('commit', '-qm', 'candidate');
  const code = childGit('rev-parse', 'HEAD');
  const report = shared ? finishPreparation(preparation, baseline, childGit) : null;
  const candidateCommit = childGit('rev-parse', 'HEAD');
  const options = { candidateCommit, model: 'test-model', settings: 'same settings', environment: 'isolated fixtures', preparerRef: randomUUID() };
  return { state, cwd, git, childGit, variant, baseline, proposal, options, code, report, shared };
}

function beginPreparation(cwd, id) {
  const manager = new LifecycleManager(openProject(cwd));
  const { runId } = manager.start({ issue: 'task-' + id, mode: 'manual', task: {
    category: 'learning-preparation', complexity: 'small',
    acceptanceCriteria: [{ id: 'scope', description: 'Fixture target validated' }],
  } });
  return { manager, runId };
}
function finishPreparation({ manager, runId }, base, git) {
  manager.finish(runId, { summary: 'Prepared reviewed fixture', details: { outcome: {
    criteria: [{ id: 'scope', status: 'passed', source: 'test', evidence: 'Fixture check passed' }],
  } } });
  const preview = manager.preview(runId);
  manager.export(runId, preview.previewId);
  manager.validate(runId, base);
  git('add', '.ai-context'); git('commit', '-qm', 'Preparation report');
  return preview.artifacts.find(item => item.kind === 'report');
}

function preparePlan(f) {
  return prepareEvaluation(f.state, f.proposal.proposalId, f.options, f.cwd);
}

function trials(f, setup = {}) {
  const { plan, runState } = preparePlan(f);
  const pairs = plan.tasks.map(task => {
    const pair = { taskId: task.id, notes: 'Independent fixture comparison' };
    const hashes = {};
    for (const arm of ['baseline', 'candidate']) {
      const issue = task.issues[arm];
      const runId = randomUUID();
      const sessionId = setup.sessionId ?? randomUUID();
      const taskData = taskInput(plan, task);
      const criteria = taskData.acceptanceCriteria.map(({ id }) => ({
        id, status: setup.status?.(task, arm, id) ??
          (task.kind === 'target' && arm === 'baseline' && id === 'objective' ? 'failed' : 'passed'),
        source: 'test', evidence: 'Fixture check result',
      }));
      const total = arm === 'baseline' ? 100 : 90;
      const usage = { input_tokens: total - 10, cached_input_tokens: 0, output_tokens: 10,
        reasoning_output_tokens: 0, total_tokens: total };
      const report = {
        schemaVersion: 2, source: 'interactive-session', issue, runId, sessionId,
        startedAt: plan.createdAt, recordedAt: plan.createdAt, task: taskData, status: 'completed',
        outcome: normalizeOutcome(taskData, { criteria }), configuration: {
          aiContextVersion: version, baseCommit: plan[arm + 'Commit'], model: plan.model, instructionsHash: plan.instructionHashes[arm],
        }, usage, eventCount: 1,
      };
      const trialRoot = arm === 'baseline' ? f.cwd : f.variant;
      const context = { settings: plan.settings, environment: plan.environment };
      report.experiment = finishTrial(trialRoot, plan, arm, context, startTrial(trialRoot, plan, arm, context));
      setup.mutate?.(report, task, arm);
      const event = { type: 'token_usage_record', payload: { usage } };
      archiveRun(runState, issue, runId, JSON.stringify(report), JSON.stringify(event) + '\n');
      pair[arm + 'RunId'] = runId;
      hashes[arm] = { report: createHash('sha256').update(JSON.stringify(report)).digest('hex'), output: report.experiment.outputHash };
    }
    pair.qa = { baselineReportHash: hashes.baseline.report, candidateReportHash: hashes.candidate.report,
      baselineOutputHash: hashes.baseline.output, candidateOutputHash: hashes.candidate.output, verified: true };
    return pair;
  });
  return { plan, runState, input: { planId: plan.planId, independent: true, comparable: true,
    candidateMatches: true, evaluatorRef: randomUUID(), pairs, conclusion: 'Observed paired comparison' } };
}

function record(f, input) {
  return recordEvaluation(f.state, f.proposal.proposalId, input, f.cwd);
}

const jobs = [
  'Lint', 'Tests', 'Security',
];
const repository = 'example-org/example-project';

function ghFixture(f) {
  const head = f.options.candidateCommit;
  const now = new Date(Date.now() + 2000).toISOString();
  const remote = {
    main: f.baseline,
    pr: { number: 42, head: { sha: head, repo: { full_name: repository, id: 8 } },
      base: { sha: f.baseline, ref: 'main', repo: { full_name: repository, id: 8 } },
      html_url: 'https://github.com/' + repository + '/pull/42', draft: false,
      state: 'open', merged: false, created_at: now },
    run: { id: 20, run_attempt: 1, run_number: 1, path: '.github/workflows/ci.yml', event: 'pull_request',
      head_sha: head, pull_requests: [{ number: 42, base: { ref: 'main', sha: f.baseline, repo: { id: 8 } },
        head: { sha: head, repo: { id: 8 } } }], status: 'completed', conclusion: 'success',
      updated_at: new Date().toISOString() },
    jobs: jobs.map(name => ({ name, status: 'completed', conclusion: 'success' })),
  };
  remote.execute = (bin, args) => {
    assert.equal(bin, 'gh');
    const path = args.at(-1);
    assert.ok(path.startsWith('repos/' + repository + '/'));
    assert.equal(args.includes('--method'), false);
    if (path.endsWith('/git/ref/heads/main')) {
      return JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: remote.main } });
    }
    if (path.includes('/pulls/')) { return JSON.stringify(remote.pr); }
    if (path.includes('/actions/runs?')) {
      return JSON.stringify({ total_count: 1, workflow_runs: [remote.run] });
    }
    if (path.includes('/jobs?')) { return JSON.stringify({ total_count: remote.jobs.length, jobs: remote.jobs }); }
    throw Error('Unexpected API request');
  };
  return remote;
}

function evaluated(t, shared = false) {
  const f = fixture(t, 'pass', shared);
  const { input } = trials(f);
  assert.equal(record(f, input).artifact.verdict, 'PASS_FOR_APPROVAL');
  return { ...f, remote: ghFixture(f) };
}

function decide(f, decision = 'APPROVED') {
  const phrase = (decision === 'APPROVED' ? 'APPROVE ' : 'REJECT ') + f.options.candidateCommit;
  return recordDecision(f.state, f.proposal.proposalId, decision, phrase, f.cwd, f.remote.execute);
}

function call(f, action, ...args) {
  return action(f.state, f.proposal.proposalId, ...args, f.cwd, f.remote.execute);
}

function merged(f) {
  f.remote.pr.state = 'closed';
  f.remote.pr.merged = true;
  f.remote.pr.merged_by = { type: 'User' };
  f.remote.pr.merge_commit_sha = f.options.candidateCommit;
  f.remote.pr.merged_at = new Date(Date.now() + 5000).toISOString();
  f.remote.main = f.options.candidateCommit;
}

test('manual decision, linked exact PR, complete CI and verified merge; no local changes', t => {
  const f = evaluated(t);
  const details = call(f, preview);
  assert.equal(details.candidateCommit, f.options.candidateCommit);
  assert.match(details.diff, /candidate/);
  assert.throws(() => call(f, linkPr, 42));
  assert.throws(() => call(f, recordDecision, 'APPROVED', 'APPROVE'), /Exact manual/);
  const decision = decide(f);
  assert.equal(decision.data.decision, 'APPROVED');
  assert.equal(decide(f).eventId, decision.eventId);
  assert.throws(() => decide(f, 'REJECTED'), /Immutable/);
  call(f, linkPr, 42);
  const ready = call(f, readyToMerge);
  assert.equal(ready.data.ci.runId, 20);
  assert.throws(() => call(f, recordActivation), /timestamp|merged/);
  merged(f);
  const activation = call(f, recordActivation);
  assert.equal(activation.stage, 'activated');
  assert.equal(activation.data.mergeCommit, f.options.candidateCommit);
  assert.equal(call(f, recordActivation).eventId, activation.eventId);
  assert.equal(f.git('rev-parse', 'HEAD'), f.baseline);
  assert.equal(readFileSync(join(f.cwd, 'tests/regression.test.mjs'), 'utf8'), 'baseline\n');
});

test('rejects denied approval, changed main, wrong PR head, incomplete CI and missing premerge receipt', t => {
  const denied = evaluated(t);
  decide(denied, 'REJECTED');
  assert.throws(() => call(denied, linkPr, 42), /not been approved/);
  const f = evaluated(t);
  decide(f);
  f.remote.main = f.options.candidateCommit;
  assert.throws(() => call(f, linkPr, 42), /Remote base branch changed/);
  f.remote.main = f.baseline;
  const head = f.remote.pr.head.sha;
  f.remote.pr.head.sha = f.baseline;
  assert.throws(() => call(f, linkPr, 42), /head mismatch/);
  f.remote.pr.head.sha = head;
  call(f, linkPr, 42);
  f.remote.jobs.pop();
  assert.throws(() => call(f, readyToMerge), /Required CI/);
  f.remote.jobs = jobs.map(name => ({ name, status: 'completed', conclusion: 'success' }));
  f.remote.run.pull_requests[0].base.sha = head;
  assert.throws(() => call(f, readyToMerge), /exact PR head and baseline/);
  f.remote.run.pull_requests[0].base.sha = f.baseline;
  f.remote.run.conclusion = 'failure';
  assert.throws(() => call(f, readyToMerge), /not successful/);
  f.remote.run.conclusion = 'success';
  merged(f);
  assert.throws(() => call(f, recordActivation));
});

function rollbackPR(f, base, head) {
  f.remote.pr = { ...f.remote.pr, number: 43, head: { ...f.remote.pr.head, sha: head },
    base: { ...f.remote.pr.base, sha: base }, html_url: 'https://github.com/' + repository + '/pull/43',
    state: 'open', merged: false, merged_at: null, merge_commit_sha: null,
    created_at: new Date(Date.now() + 2000).toISOString() };
  f.remote.run = { ...f.remote.run, id: 21, head_sha: head, updated_at: new Date().toISOString(),
    pull_requests: [{ number: 43, base: { ref: 'main', sha: base, repo: { id: 8 } },
      head: { sha: head, repo: { id: 8 } } }] };
}
function mergeRollback(f, merge) {
  f.remote.pr.state = 'closed'; f.remote.pr.merged = true;
  f.remote.pr.merge_commit_sha = merge;
  f.remote.pr.merged_at = new Date(Date.now() + 15000).toISOString();
  f.remote.main = merge;
}

test('verified rollback restores only originally evaluated target', t => {
  const f = evaluated(t);
  decide(f);
  call(f, linkPr, 42);
  call(f, readyToMerge);
  merged(f);
  const activation = call(f, recordActivation);
  const prep = call(f, prepareRollback);
  assert.equal(prep.data.activationId, activation.eventId);
  writeFileSync(join(f.variant, 'tests/regression.test.mjs'), 'baseline\n');
  f.childGit('add', '.');
  f.childGit('commit', '-qm', 'manual revert');
  const rollbackHead = f.childGit('rev-parse', 'HEAD');
  assert.throws(() => call(f, approveRollback, rollbackHead, 'APPROVE'), /Exact manual/);
  call(f, approveRollback, rollbackHead, 'APPROVE ROLLBACK ' + rollbackHead);
  rollbackPR(f, f.options.candidateCommit, rollbackHead);
  call(f, readyRollback, 43, rollbackHead);
  mergeRollback(f, rollbackHead);
  const rollback = call(f, recordRollback, 43, rollbackHead);
  assert.equal(rollback.stage, 'rolled-back');
  assert.equal(rollback.data.activationId, activation.eventId);
  assert.throws(() => call(f, prepareRollback), /Target changed|already rolled back/);
});

test('cancel is explicit and permanent; open PR must be manually closed', t => {
  const f = evaluated(t);
  decide(f);
  call(f, linkPr, 42);
  const phrase = 'CANCEL ' + f.options.candidateCommit;
  assert.throws(() => call(f, cancelApproval, phrase), /Close the unmerged PR/);
  f.remote.pr.state = 'closed';
  const cancelled = call(f, cancelApproval, phrase);
  assert.equal(cancelled.stage, 'cancelled');
  assert.equal(call(f, cancelApproval, phrase).eventId, cancelled.eventId);
  assert.throws(() => call(f, readyToMerge), /cancelled/);
  assert.throws(() => decide(f), /cancelled/);
  assert.equal(history(f.state, f.proposal.proposalId, f.cwd).events.length, 3);
});


test('shared candidate completes evaluation, exact-head CI, merge, monitoring receipts and rollback without history loss', t => {
  const f = evaluated(t, true);
  const head = f.options.candidateCommit;
  const candidate = validateCandidate(f.cwd, f.baseline, head, f.proposal.targetPath);
  assert.equal(candidate.code, f.code);
  assert.equal(candidate.reports.length, 1);
  assert.throws(() => validateCandidate(f.cwd, f.baseline, f.code, f.proposal.targetPath), /direct (child|parent)/);
  assert.equal(new ProjectStorage(openProject(f.variant)).validate({ base: f.baseline, head,
    committed: true, requireBoundReport: true }).newReports, 1);
  assert.equal(call(f, preview).candidate.reports[0].checksum, f.report.checksum);
  assert.throws(() => call(f, recordDecision, 'APPROVED', 'APPROVE ' + f.code), /Exact manual/);
  decide(f); call(f, linkPr, 42); call(f, readyToMerge);
  // Actual squash commit on a separate worktree, not a simulated fast-forward.
  f.childGit('checkout', '--detach', f.baseline);
  f.childGit('merge', '--squash', head); f.childGit('commit', '-qm', 'Approved squash');
  const merge = f.childGit('rev-parse', 'HEAD');
  merged(f); f.remote.main = merge; f.remote.pr.merge_commit_sha = merge;
  const activation = call(f, recordActivation);
  assert.equal(activation.data.mergeCommit, merge);
  const prep = call(f, prepareRollback);
  assert.equal(prep.data.main, merge);
  f.childGit('checkout', '-qb', 'learning-rollback');
  const report = beginPreparation(f.variant, 'prepare-rollback');
  writeFileSync(join(f.variant, f.proposal.targetPath), 'baseline\n');
  f.childGit('add', f.proposal.targetPath); f.childGit('commit', '-qm', 'Restore original target');
  finishPreparation(report, merge, f.childGit);
  const rollbackHead = f.childGit('rev-parse', 'HEAD');
  assert.equal(new ProjectStorage(openProject(f.variant)).validate({ base: merge, head: rollbackHead,
    committed: true, requireBoundReport: true }).newReports, 1);
  assert.equal(call(f, previewRollback, rollbackHead).candidate.baseline, merge);
  rollbackPR(f, merge, rollbackHead);
  assert.throws(() => call(f, readyRollback, 43, rollbackHead));
  call(f, approveRollback, rollbackHead, 'APPROVE ROLLBACK ' + rollbackHead);
  f.remote.jobs[0].conclusion = 'failure';
  assert.throws(() => call(f, readyRollback, 43, rollbackHead), /Required CI/);
  f.remote.jobs[0].conclusion = 'success';
  call(f, readyRollback, 43, rollbackHead);
  // Actual merge commit retains both commits and the approved full tree.
  f.childGit('checkout', '--detach', merge);
  f.childGit('merge', '--no-ff', '-m', 'Approved rollback', rollbackHead);
  const rollbackMerge = f.childGit('rev-parse', 'HEAD');
  mergeRollback(f, rollbackMerge);
  const reverted = call(f, recordRollback, 43, rollbackHead);
  assert.equal(reverted.data.mergeCommit, rollbackMerge);
  assert.ok(reverted.data.decisionId && reverted.data.readyId);
  const records = new ProjectStorage(openProject(f.variant)).read().records;
  assert.equal([...records.values()].filter(x => x.kind === 'report').length, 2);
  assert.equal(records.get(f.report.path.slice('.ai-context/'.length)).checksum, f.report.checksum);
  assert.equal(readFileSync(join(f.variant, f.proposal.targetPath), 'utf8'), 'baseline\n');
});

test('shared validator rejects extra content, stale evidence, historical modifications and protected paths', t => {
  const f = fixture(t, 'pass', true);
  const target = f.proposal.targetPath, head = f.options.candidateCommit;
  const validate = sha => validateCandidate(f.cwd, f.baseline, sha, target);
  for (const protectedPath of ['scripts/validation/guard.mjs', '.github/workflows/ci.yml',
    'evaluation-controls/controls.json', 'package.json', '.codex/config.toml']) {
    assert.throws(() => validateCandidate(f.cwd, f.baseline, head, protectedPath), /Protected/);
  }
  // Make an alternative evidence commit with an unrelated content change.
  writeFileSync(join(f.variant, 'outside.txt'), 'extra');
  f.childGit('add', '.'); f.childGit('commit', '--amend', '-qm', 'Invalid mixed evidence');
  assert.throws(() => validate(f.childGit('rev-parse', 'HEAD')), /Evidence commit/);
  f.childGit('checkout', '--detach', head);
  const record = f.report.record;
  const invalid = createRecord('fixture-project', 'report', { ...record,
    codeEvidence: { ...record.codeEvidence, treeHash: '0'.repeat(64) } });
  writeFileSync(join(f.variant, '.ai-context', invalid.key), invalid.content);
  f.childGit('add', '.'); f.childGit('commit', '--amend', '-qm', 'Wrong bound report');
  assert.throws(() => validate(f.childGit('rev-parse', 'HEAD')), /match candidate code/);
  f.childGit('checkout', '--detach', head);
  writeFileSync(join(f.variant, '.ai-context/manifest.json'), '{}\n');
  f.childGit('add', '.'); f.childGit('commit', '--amend', '-qm', 'Changed manifest');
  assert.throws(() => validate(f.childGit('rev-parse', 'HEAD')), /Evidence commit/);
});


test('shared monitoring measures only merged evidence, binds activation, exports history and keeps rollback manual', t => {
  const f = evaluated(t, true);
  decide(f); call(f, linkPr, 42); call(f, readyToMerge);
  f.childGit('checkout', '--detach', f.baseline);
  f.childGit('merge', '--squash', f.options.candidateCommit);
  f.childGit('commit', '-qm', 'Approved squash');
  const merge = f.childGit('rev-parse','HEAD');
  merged(f); f.remote.main=merge; f.remote.pr.merge_commit_sha=merge;
  const activation=call(f,recordActivation);
  const day=86400000, at=Date.parse(activation.data.mergedAt), iso=x=>new Date(x).toISOString();
  const project=openProject(f.variant), storage=new ProjectStorage(project);
  const baselineProject=openProject(f.cwd);
  const sourceRef='refs/remotes/origin/main';
  const moveRef=()=>f.git('update-ref',sourceRef,f.childGit('rev-parse','HEAD'));
  const input={category:'backend',complexity:'medium',model:'test-model',primaryMetric:'success'};
  const now=iso(at+1000);
  // No stale/missing base or imported observation may authorize measurement.
  assert.throws(()=>prepareMonitoring(f.state,f.proposal.proposalId,input,f.cwd,now),/base ref unavailable/);
  moveRef();
  const plan=prepareMonitoring(f.state,f.proposal.proposalId,input,f.cwd,now);
  assert.equal(plan.source.baseRef,sourceRef);assert.equal(plan.sourceAtPrepare,merge);
  const planKey='learning/monitoring/plans/'+activation.eventId+'.json';
  const activationKey='learning/activation/'+f.proposal.proposalId+'-'+f.baseline+'-activated.json';
  assert.throws(()=>storage.write(prepareExport(baselineProject,{artifact:planKey})),/matching activation observation/);
  storage.write(prepareExport(baselineProject,{artifact:activationKey}));
  storage.write(prepareExport(baselineProject,{artifact:planKey}));
  const measure=(days=12)=>measureMonitoring(f.state,f.proposal.proposalId,f.cwd,iso(at+days*day));
  const task=normalizeTask({category:'backend',complexity:'medium',acceptanceCriteria:[{id:'check',description:'Fixture check'}]});
  const entries=[];
  for(const arm of ['baseline','post']) {
    const base=arm==='baseline'?f.baseline:merge;
    for(let i=0;i<5;i++){
      const start=at+(arm==='baseline'?-10:1)*day;
      const status=arm==='baseline'&&i===0?'failed':'passed';
      const report={schemaVersion:2,issue:'task-'+arm+'-'+i,runId:randomUUID(),source:'interactive-session',
        startedAt:iso(start),recordedAt:iso(start+3600000),summary:'Synthetic monitoring fixture',status:'completed',task,
        configuration:{baseCommit:base,instructionsHash:instructionHash(f.cwd,base),model:input.model,aiContextVersion:version},
        usage:null,usageByRole:{root:null,subagents:null},telemetry:{status:'unavailable',reason:'trace-missing'},
        outcome:normalizeOutcome(task,{criteria:[{id:'check',status,source:'test',evidence:'Fixture observation'}],
          revisionCount:1,humanInterventions:0,unresolvedFindings:0}),
        delegations:[],findings:[],checks:[],decisions:[],
        codeEvidence:{commit:base,treeHash:'b'.repeat(64)}};
      // Deliberate absence from the originating local report archive.
      entries.push(createRecord('fixture-project','report',report));
    }
  }
  storage.write(entries);
  assert.equal(measure().post.issues,0,'uncommitted evidence ignored');
  f.childGit('add','.ai-context');f.childGit('commit','-qm','Shared task observations');
  assert.equal(measure().post.issues,0,'unmerged evidence ignored');
  moveRef();
  assert.equal(measure(2).status,'INSUFFICIENT_DATA','followup required');
  const improved=measure();
  assert.equal(improved.status,'IMPROVED');
  assert.equal(improved.baseline.issues,5);assert.equal(improved.post.issues,5);
  assert.equal(improved.evidence.tokenProvenance,'project-reported');
  assert.equal(improved.post.metrics.tokens.unknown,5);
  assert.equal(improved.selected.post[0].eventsHash,null);
  assert.equal(improved.evidence.commit,f.childGit('rev-parse','HEAD'));
  assert.equal(measure().resultId,improved.resultId);
  const improvedKey='learning/monitoring/results/'+improved.resultId+'.json';
  storage.write(prepareExport(baselineProject,{artifact:improvedKey}));
  const r=entries.find(item=>item.entry.record.issue==='task-post-0').entry;
  // Late recorded explicit observation within actual follow-up is eligible.
  const feedback={schemaVersion:1,issue:r.record.issue,runId:r.record.runId,type:'user-feedback',source:'user',
    status:'needs-changes',observedAt:iso(at+2*day),recordedAt:iso(at+10*day),data:{note:'Fixture needs revision',reference:'Explicit observation'}};
  const event=createRecord('fixture-project','feedback',{...feedback,id:digest(JSON.stringify(feedback))});
  storage.write([event]);
  // Unbound GitHub feedback is not counted as an exact-head CI observation.
  const unbound={...feedback,type:'ci',source:'github',status:'failed',observedAt:null,recordedAt:iso(at+3*day),
    data:{pr:{number:42,headSha:merge},checks:[{name:'test',result:'failed'}]}};
  storage.write([createRecord('fixture-project','feedback',{...unbound,id:digest(JSON.stringify(unbound))})]);
  const payload={schemaVersion:1,issue:r.record.issue,runId:r.record.runId,type:'ci',source:'github',status:'failed',
    observedAt:null,data:{pr:{number:42,headSha:merge,repository,codeTreeHash:r.record.codeEvidence.treeHash,reportChecksum:r.checksum},
      checks:[{name:'test',result:'failed'}]}};
  storage.write([createRecord('fixture-project','feedback',{...payload,id:digest(JSON.stringify(payload)),recordedAt:iso(at+3*day)})]);
  f.childGit('add','.ai-context');f.childGit('commit','-qm','Late feedback');moveRef();
  const observed=measure();
  assert.equal(observed.status,'STABLE');
  assert.equal(observed.post.metrics.success.mean,0.8);
  assert.equal(observed.post.metrics.ciFailure.known,1);
  assert.equal(observed.excluded.unboundGithubFeedback,1);
  assert.equal(observed.selected.post.find(x=>x.runId===r.record.runId).feedbackIds.length,2);
  storage.write(prepareExport(baselineProject,{artifact:'learning/monitoring/results/'+observed.resultId+'.json'}));
  const second=entries.find(item=>item.entry.record.issue==='task-post-1').entry;
  const regression={...feedback,issue:second.record.issue,runId:second.record.runId,type:'regression',source:'user',
    status:'confirmed',data:{note:'Confirmed fixture regression',reference:'Explicit observation'}};
  storage.write([createRecord('fixture-project','feedback',{...regression,id:digest(JSON.stringify(regression))})]);
  f.childGit('add','.ai-context');f.childGit('commit','-qm','Confirmed regression observation');moveRef();
  const confirmed=measure();
  assert.equal(confirmed.status,'INSUFFICIENT_DATA');
  assert.equal(confirmed.recommendation,'REVIEW_CONFIRMED_REGRESSIONS');
  assert.equal(confirmed.post.confirmedRegressionIssues,1);
  storage.write(prepareExport(baselineProject,{artifact:'learning/monitoring/results/'+confirmed.resultId+'.json'}));
  const negative={...feedback,issue:second.record.issue,runId:second.record.runId,status:'rejected'};
  storage.write([createRecord('fixture-project','feedback',{...negative,id:digest(JSON.stringify(negative))})]);
  f.childGit('add','.ai-context');f.childGit('commit','-qm','Negative user feedback');moveRef();
  const degraded=measure();
  assert.equal(degraded.status,'DEGRADED');
  assert.equal(degraded.recommendation,'REVIEW_AND_CONSIDER_MANUAL_ROLLBACK');
  assert.equal(degraded.post.metrics.success.mean,0.6);
  assert.equal(degraded.rolledBack,false);
  assert.equal(f.remote.main,merge,'monitor never changes remote main');
  storage.write(prepareExport(baselineProject,{artifact:'learning/monitoring/results/'+degraded.resultId+'.json'}));
  f.childGit('add','.ai-context');f.childGit('commit','-qm','Monitor results');moveRef();
  const clone=mkdtempSync(join(tmpdir(),'shared-monitor-clone-'));
  const cloneState=mkdtempSync(join(tmpdir(),'shared-monitor-state-'));
  t.after(()=>{rmSync(clone,{recursive:true,force:true});rmSync(cloneState,{recursive:true,force:true});});
  execFileSync('git',['clone','-q','--no-hardlinks','--no-checkout',f.cwd,clone]);
  const cloneGit=(...args)=>execFileSync('git',args,{cwd:clone,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  // Detached observation commits are fetched through the explicit fixture branch.
  f.git('branch','monitor-observations',f.childGit('rev-parse','HEAD'));
  cloneGit('fetch','origin','monitor-observations');
  cloneGit('checkout','--detach','FETCH_HEAD');
  cloneGit('update-ref',sourceRef,cloneGit('rev-parse','HEAD'));
  const config={...project.config,storage:{...project.config.storage,local:{path:cloneState}}};
  writeFileSync(join(clone,'ai-context.config.json'),json(config));
  const cloneProject=openProject(clone);
  const history=monitoringHistory(cloneProject,f.proposal.proposalId);
  assert.equal(history.total,4);assert.equal(history.authorizationImported,false);
  assert.equal(cloneProject.store.exists('learning/activation'),false);
  assert.throws(()=>measureMonitoring(cloneProject.store,f.proposal.proposalId,clone),/ENOENT|clean|Verified|proposal/i);
  // Missing activation in the selected base must not silently fall back to local reports.
  f.git('update-ref',sourceRef,f.baseline);
  assert.throws(()=>measure(),/does not contain verified activation/);
});
