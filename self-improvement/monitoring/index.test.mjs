import { committedInstructionsHash, instructionsHashVersion } from '../agents/index.mjs';
import { version } from '../version.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { startTrial, finishTrial } from '../evaluation/integrity.mjs';
import { archiveRun, captureConfiguration, normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { prepare, saveProposal, hash } from '../learning/index.mjs';
import { checkIds, saveReview } from '../review/index.mjs';
import { prepareEvaluation, recordEvaluation, taskInput } from '../evaluation/index.mjs';
import { recordDecision, linkPr, readyToMerge, recordActivation, prepareRollback,
  recordRollback, approveRollback, readyRollback } from '../activation/index.mjs';

import { prepareMonitoring, measureMonitoring } from './index.mjs';

function fixture(t, reviewStatus = 'pass') {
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
    storage: { local: { path: state } },
    evaluation: { controlsPath: 'evaluation-controls/controls.json' },
    github: { repository: 'example-org/example-project', baseBranch: 'main',
      workflow: '.github/workflows/ci.yml', requiredJobs: ['Lint', 'Tests', 'Security'] },
  }));
  const controls = readFileSync(new URL('../evaluation/controls.json', import.meta.url));
  writeFileSync(join(controlDir, 'controls.json'), controls);
  mkdirSync(join(cwd, 'tests'));
  writeFileSync(join(cwd, 'tests/regression.test.mjs'), 'baseline\n');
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
  writeFileSync(join(variant, 'tests/regression.test.mjs'), 'candidate\n');
  const childGit = (...args) => execFileSync('git', args, { cwd: variant, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  childGit('add', '.');
  childGit('commit', '-qm', 'candidate');
  const candidateCommit = childGit('rev-parse', 'HEAD');
  const options = { candidateCommit, model: 'test-model', settings: 'same settings', environment: 'isolated fixtures', preparerRef: randomUUID() };
  return { state, cwd, git, childGit, variant, baseline, proposal, options };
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
          aiContextVersion: version, baseCommit: plan[arm + 'Commit'], model: plan.model, instructionsHash: plan.instructionHashes[arm], instructionsHashVersion,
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

function evaluated(t) {
  const f = fixture(t);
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



const day = 86400000;
const cohort = { category: 'backend', complexity: 'medium', model: 'test-model', primaryMetric: 'success' };
const iso = value => new Date(value).toISOString();

function activated(t) {
  const f = evaluated(t);
  decide(f);
  call(f, linkPr, 42);
  call(f, readyToMerge);
  merged(f);
  const event = call(f, recordActivation);
  const merge = Date.parse(event.data.mergedAt);
  const now = iso(merge + 1000);
  const plan = prepareMonitoring(f.state, f.proposal.proposalId, cohort, f.cwd, now);
  return { ...f, event, merge, now, plan };
}

function addReport(f, arm, n, options = {}) {
  const base = arm === 'baseline' ? f.baseline : f.options.candidateCommit;
  const start = f.merge + (arm === 'baseline' ? -10 : 1) * day;
  const issue = options.issue ?? (arm === 'baseline' ? 100 : 200) + n;
  const runId = randomUUID();
  const task = normalizeTask({ category: 'backend', complexity: 'medium',
    acceptanceCriteria: [{ id: 'check', description: 'Regression check passes' }] });
  const criteria = [{ id: 'check', status: options.status ?? 'passed', source: 'test', evidence: 'Checked' }];
  const outcome = normalizeOutcome(task, { criteria, revisionCount: 1, humanInterventions: 0, unresolvedFindings: 0 });
  const report = { schemaVersion: 2, source: 'interactive-session', issue, runId,
    startedAt: iso(start + (options.offset ?? 0)), recordedAt: iso(start + (options.offset ?? 0) + 3600000),
    status: 'completed', task, outcome, configuration: { aiContextVersion: version, model: cohort.model, baseCommit: base,
      instructionsHash: committedInstructionsHash(f.cwd, base), instructionsHashVersion }, findings: [], checks: [], decisions: [],
    usage: { input_tokens: arm === 'baseline' ? 90 : 70, cached_input_tokens: 0, output_tokens: 10,
      reasoning_output_tokens: 0, total_tokens: arm === 'baseline' ? 100 : 80 }, eventCount: 1 };
  options.mutate?.(report);
  const events = JSON.stringify({ type: 'token_usage_record', payload: { usage: report.usage } }) + '\n';
  archiveRun(f.state, issue, runId, JSON.stringify(report), options.missingEvents ? null : events);
  return report;
}

function measure(f, days = 12) {
  return measureMonitoring(f.state, f.proposal.proposalId, f.cwd, iso(f.merge + days * day));
}

test('verified activation only; frozen plan and Git fingerprints match Task Report', t => {
  const notActivated = evaluated(t);
  assert.throws(() => prepareMonitoring(notActivated.state, notActivated.proposal.proposalId,
    cohort, notActivated.cwd), /Verified activation/);
  const f = activated(t);
  assert.equal(f.plan.instructionHashes.baseline, captureConfiguration(f.cwd).instructionsHash);
  assert.equal(f.plan.instructionHashes.post, captureConfiguration(f.variant).instructionsHash);
  assert.equal(prepareMonitoring(f.state, f.proposal.proposalId, cohort, f.cwd, f.now).planId, f.plan.planId);
  assert.throws(() => prepareMonitoring(f.state, f.proposal.proposalId,
    { ...cohort, primaryMetric: 'revisions' }, f.cwd, f.now), /Immutable monitoring plan/);
  assert.throws(() => prepareMonitoring(f.state, f.proposal.proposalId,
    { ...cohort, primaryMetric: 'tokens' }, f.cwd, f.now), /Invalid category or primary metric/);
  assert.equal(measure(f).status, 'INSUFFICIENT_DATA');
});

test('lower tokens are diagnostic only; unchanged quality stays stable', t => {
  const f = activated(t);
  for (let n = 0; n < 5; n++) {
    addReport(f, 'baseline', n);
    addReport(f, 'post', n);
  }
  assert.equal(measure(f, 2).status, 'INSUFFICIENT_DATA');
  const result = measure(f);
  assert.equal(result.status, 'STABLE');
  assert.equal(result.comparisons.tokens.status, 'IMPROVED');
  assert.equal(result.baseline.metrics.tokens.mean, 100);
  assert.equal(result.post.metrics.tokens.mean, 80);
  assert.equal(result.post.metrics.ciFailure.known, 0);
  assert.equal(result.post.metrics.ciFailure.mean, null);
  assert.equal(result.windowComplete, false);
  assert.equal(measure(f).resultId, result.resultId);
});

test('worse acceptance overrides token improvement; exclude stale, dirty, repeated and overlapping runs', t => {
  const f = activated(t);
  for (let n = 0; n < 5; n++) {
    addReport(f, 'baseline', n);
    addReport(f, 'post', n, { status: n === 0 ? 'failed' : 'passed' });
  }
  addReport(f, 'post', 0, { offset: 10000 });
  addReport(f, 'post', 8, { mutate: r => { r.configuration.instructionsHash = 'a'.repeat(64); } });
  addReport(f, 'post', 7, { mutate: r => { delete r.configuration.instructionsHashVersion; } });
  addReport(f, 'post', 9, { mutate: r => { r.configuration.baseCommit = f.baseline; } });
  addReport(f, 'baseline', 10, { issue: 500 });
  addReport(f, 'post', 10, { issue: 500 });
  const result = measure(f);
  assert.equal(result.status, 'DEGRADED');
  assert.equal(result.recommendation, 'REVIEW_AND_CONSIDER_MANUAL_ROLLBACK');
  assert.equal(result.excluded.duplicateIssue, 1);
  assert.equal(result.excluded.overlappingIssue, 1);
  assert.equal(result.excluded.exposure, 3);
  assert.equal(result.post.issues, 5);
  assert.equal(result.post.metrics.success.mean, 0.8);
});

test('later edits and a changed-then-restored target do not count as exposed', t => {
  const f = activated(t);
  writeFileSync(join(f.variant, 'tests/regression.test.mjs'), 'superseded\n');
  f.childGit('add', '.');
  f.childGit('commit', '-qm', 'supersede');
  const superseded = f.childGit('rev-parse', 'HEAD');
  writeFileSync(join(f.variant, 'tests/regression.test.mjs'), 'candidate\n');
  f.childGit('add', '.');
  f.childGit('commit', '-qm', 'restore');
  const restored = f.childGit('rev-parse', 'HEAD');
  for (const [i, commit] of [superseded, restored].entries()) {
    addReport(f, 'post', i, { mutate: r => { r.configuration.baseCommit = commit; } });
  }
  assert.equal(measure(f).excluded.exposure, 2);
});

test('feedback horizon excludes late observations; CI failure overrides improvement', t => {
  const f = activated(t);
  const journal = [];
  for (let n = 0; n < 5; n++) {
    for (const arm of ['baseline', 'post']) {
      const r = addReport(f, arm, n);
      const event = { schemaVersion: 1, issue: r.issue, runId: r.runId,
        type: 'ci', source: 'github', status: arm === 'post' && n === 0 ? 'failed' : 'passed',
        observedAt: null, data: {} };
      journal.push({ ...event, id: hash(event), recordedAt: iso(Date.parse(r.recordedAt) + day) });
      if (arm === 'post') {
        const late = { ...event, type: 'regression', source: 'agent', status: 'confirmed' };
        journal.push({ ...late, id: hash(late), recordedAt: iso(Date.parse(r.recordedAt) + 8 * day) });
      }
    }
  }
  writeFileSync(join(f.state, 'feedback.jsonl'), journal.map(event => JSON.stringify(event)).join('\n') + '\n');
  const result = measure(f);
  assert.equal(result.post.metrics.ciFailure.mean, 0.2);
  assert.equal(result.post.confirmedRegressionIssues, 0);
  assert.equal(result.status, 'DEGRADED');
});

test('rollback closes the observation window and prevents a new rollback recommendation', t => {
  const f = activated(t);
  call(f, prepareRollback);
  writeFileSync(join(f.variant, 'tests/regression.test.mjs'), 'baseline\n');
  f.childGit('add', '.');
  f.childGit('commit', '-qm', 'manual revert');
  const head = f.childGit('rev-parse', 'HEAD');
  call(f, approveRollback, head, 'APPROVE ROLLBACK ' + head);
  f.remote.pr = { ...f.remote.pr, number: 43, head: { ...f.remote.pr.head, sha: head },
    base: { ...f.remote.pr.base, sha: f.options.candidateCommit }, state: 'open', merged: false,
    html_url: 'https://github.com/' + repository + '/pull/43', merge_commit_sha: head,
    created_at: iso(f.merge + 1000), merged_at: iso(f.merge + 2000) };
  f.remote.run = { ...f.remote.run, head_sha: head, pull_requests: [{ number: 43,
    base: { ref: 'main', sha: f.options.candidateCommit, repo: { id: 8 } },
    head: { sha: head, repo: { id: 8 } } }] };
  call(f, readyRollback, 43, head);
  f.remote.pr.state = 'closed'; f.remote.pr.merged = true;
  f.remote.main = head;
  call(f, recordRollback, 43, head);
  addReport(f, 'post', 1);
  const result = measure(f);
  assert.equal(result.rolledBack, true);
  assert.equal(result.post.issues, 0);
  assert.equal(result.recommendation, 'ACTIVATION_ALREADY_ROLLED_BACK');
});

test('missing or corrupt token evidence is unknown without blocking quality monitoring', t => {
  const f = activated(t);
  for (let n = 0; n < 5; n++) {
    addReport(f, 'baseline', n);
    addReport(f, 'post', n, { missingEvents: n === 0 });
  }
  const result = measure(f);
  assert.equal(result.post.metrics.tokens.unknown, 1);
  assert.equal(result.status, 'STABLE');
  assert.equal(result.comparisons.tokens.status, 'INSUFFICIENT_DATA');
  const r = addReport(f, 'post', 9);
  const eventPath = join(f.state, 'events', 'issue-' + r.issue + '-run-' + r.runId + '.jsonl');
  writeFileSync(eventPath, '{}\n');
  assert.equal(measure(f).post.metrics.tokens.unknown, 2);
  assert.equal(measure(f).status, 'STABLE');
});

test('confirmed regression blocks positive verdict even when later resolved', t => {
  const f = activated(t);
  let r;
  for (let n = 0; n < 5; n++) {
    addReport(f, 'baseline', n);
    r = addReport(f, 'post', n);
  }
  const events = ['confirmed', 'resolved'].map((status, i) => {
    const event = { schemaVersion: 1, issue: r.issue, runId: r.runId,
      type: 'regression', source: 'agent', status, observedAt: null, data: {} };
    return { ...event, id: hash(event), recordedAt: iso(Date.parse(r.recordedAt) + (i + 1) * day) };
  });
  writeFileSync(join(f.state, 'feedback.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const result = measure(f);
  assert.equal(result.comparisons.tokens.status, 'IMPROVED');
  assert.equal(result.post.confirmedRegressionIssues, 1);
  assert.equal(result.status, 'INSUFFICIENT_DATA');
  assert.equal(result.recommendation, 'REVIEW_CONFIRMED_REGRESSIONS');
});

test('better verified outcomes remain an improvement despite higher or missing token usage', t => {
  const f = activated(t);
  for (let n = 0; n < 5; n++) {
    addReport(f, 'baseline', n, { status: n === 0 ? 'failed' : 'passed' });
    addReport(f, 'post', n, { mutate: r => { r.usage.input_tokens = 190; r.usage.total_tokens = 200; } });
  }
  const result = measure(f);
  assert.equal(result.comparisons.tokens.status, 'DEGRADED');
  assert.equal(result.status, 'IMPROVED');
});

test('checks that did not run are unknown, and an exact re-observation replaces an old false failure', t => {
  const f = activated(t);
  let r;
  for (let n = 0; n < 5; n++) { addReport(f, 'baseline', n); r = addReport(f, 'post', n); }
  const at = Date.parse(r.recordedAt) + day;
  const ci = (status, observedAt, recordedAt) => {
    const event = { schemaVersion: 1, issue: r.issue, runId: r.runId, type: 'ci', source: 'github', status, observedAt,
      data: { pr: { number: 7, headSha: 'a'.repeat(40) }, checks: [{ name: 'test', result: status }] } };
    return { ...event, id: hash(event), recordedAt };
  };
  const old = ci('failed', null, iso(at)), exact = ci('not_started', iso(at - 1000), iso(at + 1000));
  const observe = events => {
    writeFileSync(join(f.state, 'feedback.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    return measure(f).post.metrics.ciFailure;
  };
  assert.deepEqual(observe([old]), { known: 1, unknown: 4, mean: 1 });
  assert.deepEqual(observe([old, exact]), { known: 0, unknown: 5, mean: null });
});
