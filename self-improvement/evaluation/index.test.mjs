import { committedInstructionsHash, instructionsHashVersion } from '../agents/index.mjs';
import { version } from '../version.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { startTrial, finishTrial } from './integrity.mjs';
import { executeReport } from '../reporting/index.mjs';
import { openProject } from '../config.mjs';
import { archiveRun, normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { prepare, saveProposal } from '../learning/index.mjs';
import { checkIds, saveReview } from '../review/index.mjs';
import { prepareEvaluation, recordEvaluation, readEvaluation, taskInput, verifyOutput } from './index.mjs';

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
  writeFileSync(join(controlDir, 'controls.json'), readFileSync(new URL('./controls.json', import.meta.url)));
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
      const total = setup.total ? setup.total(arm) : arm === 'baseline' ? 100 : 90;
      const usage = total === null ? null : { input_tokens: total - 10, cached_input_tokens: 0, output_tokens: 10,
        reasoning_output_tokens: 0, total_tokens: total };
      const report = {
        schemaVersion: 2, source: 'interactive-session', issue, runId, sessionId,
        startedAt: plan.createdAt, recordedAt: plan.createdAt, task: taskData, status: 'completed',
        outcome: normalizeOutcome(taskData, { criteria }), configuration: {
          aiContextVersion: version, baseCommit: plan[arm + 'Commit'], model: plan.model, instructionsHash: plan.instructionHashes[arm], instructionsHashVersion,
        }, usage, eventCount: usage ? 1 : 0,
      };
      const trialRoot = arm === 'baseline' ? f.cwd : f.variant;
      const context = { settings: plan.settings, environment: plan.environment };
      report.experiment = finishTrial(trialRoot, plan, arm, context, startTrial(trialRoot, plan, arm, context));
      setup.mutate?.(report, task, arm);
      const event = { type: 'token_usage_record', payload: { usage } };
      archiveRun(runState, issue, runId, JSON.stringify(report), usage ? JSON.stringify(event) + '\n' : '');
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

test('passing exact reviewed candidate is bound to fixed controls and actual paired reports', t => {
  const f = fixture(t);
  const { plan, input } = trials(f);
  assert.equal(preparePlan(f).plan.planId, plan.planId);
  assert.equal(plan.tasks.length, 3);
  assert.equal(f.git('rev-parse', 'HEAD'), f.baseline);
  const { artifact, path } = record(f, input);
  assert.equal(artifact.verdict, 'PASS_FOR_APPROVAL');
  assert.equal(artifact.improved, 1);
  assert.equal(artifact.rows[0].baseline.totalTokens, 100);
  assert.equal(record(f, input).path, path);
  assert.deepEqual(readEvaluation(f.state, f.proposal.proposalId, f.cwd), artifact);
  assert.equal(readFileSync(join(f.cwd, 'tests/regression.test.mjs'), 'utf8'), 'baseline\n');
  assert.throws(() => record(f, { ...input, conclusion: 'Different' }), /Immutable artifact conflict/);
  writeFileSync(path, JSON.stringify({ ...artifact, verdict: 'ACTIVE' }));
  assert.throws(() => readEvaluation(f.state, f.proposal.proposalId, f.cwd), /integrity/);
});

test('rejects nonpassing review, dirty repo, extra candidate paths and changed plan', t => {
  const rejected = fixture(t, 'fail');
  assert.throws(() => preparePlan(rejected), /not passed/);
  const f = fixture(t);
  writeFileSync(join(f.cwd, 'AGENTS.md'), 'Dirty\n');
  assert.throws(() => preparePlan(f), /clean repository/);
  f.git('restore', 'AGENTS.md');
  preparePlan(f);
  assert.throws(() => prepareEvaluation(f.state, f.proposal.proposalId, { ...f.options, model: 'other' }, f.cwd),
    /Immutable evaluation plan conflict/);
  writeFileSync(join(f.variant, 'outside.txt'), 'extra\n');
  f.childGit('add', '.');
  f.childGit('commit', '--amend', '-qm', 'extra change');
  assert.throws(() => prepareEvaluation(f.state, f.proposal.proposalId,
    { ...f.options, candidateCommit: f.childGit('rev-parse', 'HEAD') }, f.cwd), /only the reviewed target/);
});

test('equal quality, unknowns, no independence and regressions do not pass', t => {
  for (const [setup, override, verdict] of [
    [{ status: () => 'passed' }, {}, 'INCONCLUSIVE'],
    [{ status: () => 'unknown' }, {}, 'INCONCLUSIVE'],
    [{}, { independent: false }, 'INCONCLUSIVE'],
    [{}, { comparable: false }, 'INCONCLUSIVE'],
    [{}, { candidateMatches: false }, 'INCONCLUSIVE'],
    [{ status: (task, arm) => task.kind === 'control' && arm === 'candidate' ? 'failed' : 'passed' }, {}, 'FAILED'],
  ]) {
    const f = fixture(t);
    const { input } = trials(f, setup);
    assert.equal(record(f, { ...input, ...override }).artifact.verdict, verdict);
  }
});

test('missing, reused, stale or mismatched trial reports cannot yield a pass', t => {
  const f = fixture(t);
  const { input, runState, plan } = trials(f);
  assert.throws(() => record(f, { ...input, verdict: 'PASS_FOR_APPROVAL' }), /derived/);
  assert.throws(() => record(f, { ...input, pairs: input.pairs.slice(1) }), /Every planned/);
  const first = plan.tasks[0];
  const file = 'issue-' + first.issues.baseline + '-run-' + input.pairs[0].baselineRunId + '.json';
  const path = join(runState, 'reports', file);
  const original = readFileSync(path, 'utf8');
  for (const mutate of [
    r => { r.configuration.model = 'other'; },
    r => { r.configuration.baseCommit = plan.candidateCommit; },
    r => { r.configuration.instructionsHash = 'wrong'; },
    r => { r.startedAt = '2020-01-01T00:00:00Z'; },
    r => { r.usage.total_tokens = 999; },
    r => { r.eventCount = 0; },
    r => { r.task.acceptanceCriteria[0].description = 'Changed rubric'; },
  ]) {
    const report = JSON.parse(original);
    mutate(report);
    writeFileSync(path, JSON.stringify(report));
    assert.throws(() => record(f, input));
  }
  writeFileSync(path, original);
  const eventsPath = join(runState, 'events', file.replace('.json', '.jsonl'));
  const events = readFileSync(eventsPath, 'utf8');
  rmSync(eventsPath);
  assert.throws(() => record(f, input));
  writeFileSync(eventsPath, events);
  writeFileSync(join(runState, 'reports', 'issue-1-run-' + randomUUID() + '.json'), original);
  assert.throws(() => record(f, input), /Exactly one archived trial/);
  const reuse = fixture(t);
  const other = trials(reuse, { sessionId: randomUUID() });
  assert.throws(() => record(reuse, other.input), /distinct fresh runs/);
});

test('tampered plans and stale baseline commits cannot be evaluated', t => {
  const f = fixture(t);
  const { input } = trials(f);
  const { plan, path } = preparePlan(f);
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, JSON.stringify({ ...plan, tasks: [] }));
  assert.throws(() => record(f, input), /plan integrity/);
  writeFileSync(path, original);
  writeFileSync(join(f.cwd, 'AGENTS.md'), 'Different baseline\n');
  f.git('add', '.');
  f.git('commit', '-qm', 'change baseline');
  assert.throws(() => record(f, input));
});

test('verified improvement does not depend on saving or observing tokens', t => {
  for (const candidate of [100, 180, null]) {
    const f = fixture(t);
    const { input } = trials(f, { total: arm => arm === 'baseline' ? 100 : candidate });
    const { artifact } = record(f, input);
    assert.equal(artifact.verdict, 'PASS_FOR_APPROVAL');
    assert.equal(artifact.rows[0].candidate.totalTokens, candidate);
  }
});


test('verified process improvement may pass when all quality criteria already pass', t => {
  const f = fixture(t);
  f.options.metric = 'revisionCount';
  f.options.minDelta = 2;
  const { input } = trials(f, { status: () => 'passed', mutate: (r, task, arm) => {
    r.outcome.revisionCount = task.kind === 'target' ? (arm === 'baseline' ? 3 : 1) : 1;
    r.outcome.unresolvedFindings = 0; r.outcome.humanInterventions = 0;
  } });
  const { artifact } = record(f, input);
  assert.equal(artifact.verdict, 'PASS_FOR_APPROVAL');
  assert.equal(artifact.improved, 2);
  assert.equal(artifact.qualityPolicy.metric, 'revisionCount');
  assert.deepEqual(readEvaluation(f.state, f.proposal.proposalId, f.cwd), artifact);
});

test('selected process metric requires known paired counts, frozen improvement threshold and no known regression', t => {
  for (const scenario of ['missing','below-threshold','control-regression','secondary-regression']) {
    const f = fixture(t);
    f.options.metric = 'revisionCount'; f.options.minDelta = 2;
    const { input } = trials(f, { status: () => 'passed', mutate: (r, task, arm) => {
      r.outcome.revisionCount = task.kind === 'target' ? (arm === 'baseline' ? 3 : 1) : 1;
      r.outcome.unresolvedFindings = 0;
      if (scenario === 'missing' && arm === 'candidate') r.outcome.revisionCount = null;
      if (scenario === 'below-threshold' && task.kind === 'target' && arm === 'candidate') r.outcome.revisionCount = 2;
      if (scenario === 'control-regression' && task.kind === 'control' && arm === 'candidate') r.outcome.revisionCount = 2;
      if (scenario === 'secondary-regression' && arm === 'candidate') r.outcome.unresolvedFindings = 1;
    } });
    assert.equal(record(f, input).artifact.verdict, scenario.endsWith('regression') ? 'FAILED' : 'INCONCLUSIVE');
  }
});

test('QA binds reports and outputs; same participant and unverified evidence cannot approve', t => {
  const f = fixture(t);
  const { plan, input } = trials(f);
  assert.throws(() => record(f, { ...input, evaluatorRef: plan.hardening.preparerRef }), /Independent QA/);
  assert.throws(() => record(f, { ...input, evaluatorRef: 'anonymous' }), /Independent QA/);
  const wrong = structuredClone(input);
  wrong.pairs[0].qa.candidateOutputHash = '0'.repeat(64);
  assert.throws(() => record(f, wrong), /bind exact report and output/);
  const unverified = structuredClone(input);
  unverified.pairs[0].qa.verified = false;
  assert.equal(record(f, unverified).artifact.verdict, 'INCONCLUSIVE');
});

test('trial finish binds unchanged HEAD and declared context, rejects protected output and staging', t => {
  const f = fixture(t);
  const { plan } = preparePlan(f);
  const context = { settings: plan.settings, environment: plan.environment };
  const start = startTrial(f.variant, plan, 'candidate', context);
  assert.throws(() => finishTrial(f.variant, plan, 'candidate', { ...context, settings: 'changed' }, start), /context declarations/);
  writeFileSync(join(f.variant, 'result.txt'), 'actual trial output');
  const result = finishTrial(f.variant, plan, 'candidate', context, start);
  assert.equal(result.changedFiles, 1);
  writeFileSync(join(f.variant, 'result.txt'), 'different result');
  assert.notEqual(finishTrial(f.variant, plan, 'candidate', context, start).outputHash, result.outputHash);
  f.childGit('add', 'result.txt');
  assert.throws(() => finishTrial(f.variant, plan, 'candidate', context, start), /unstaged/);
  f.childGit('reset', 'HEAD', 'result.txt');
  writeFileSync(join(f.variant, 'AGENTS.md'), 'changed instructions');
  assert.throws(() => finishTrial(f.variant, plan, 'candidate', context, start), /protected/);
  f.childGit('restore', 'AGENTS.md');
  for (const path of ['CLAUDE.md', 'AGENTS.override.md', '.claude/settings.json', '.claude/agents/qa.md',
    'packages/app/.codex/config.toml', '.agents/skills/build/scripts/run.mjs']) {
    mkdirSync(dirname(join(f.variant, path)), { recursive: true });
    writeFileSync(join(f.variant, path), 'changed during trial');
    assert.throws(() => finishTrial(f.variant, plan, 'candidate', context, start), /protected/, path);
    rmSync(join(f.variant, path));
  }
  assert.equal(finishTrial(f.variant, plan, 'candidate', context, start).changedFiles, 1);
  f.childGit('add', 'result.txt'); f.childGit('commit', '-qm', 'unexpected trial commit');
  assert.throws(() => finishTrial(f.variant, plan, 'candidate', context, start), /HEAD/);
});

test('plans without a fingerprint version stay readable and reject reports of another version', t => {
  const f = fixture(t);
  const { plan, input } = trials(f);
  const path = join(f.state, 'learning/evaluations/plans', f.proposal.proposalId + '-' + f.baseline + '.json');
  const { planId, instructionsHashVersion: removed, ...payload } = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(removed, 2);
  payload.instructionHashes = Object.fromEntries(['baseline', 'candidate'].map(arm =>
    [arm, committedInstructionsHash(f.cwd, plan[arm + 'Commit'], 1)]));
  const legacy = { ...payload, planId: createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
  assert.notEqual(legacy.planId, planId);
  writeFileSync(path, JSON.stringify(legacy));
  assert.throws(() => record(f, input), /frozen plan/);
  // A plan whose fingerprint does not match its declared version is refused.
  writeFileSync(path, JSON.stringify({ ...legacy, instructionHashes: plan.instructionHashes }));
  assert.throws(() => record(f, { ...input, planId: legacy.planId }), /integrity mismatch/);
  const mixed = fixture(t);
  const other = trials(mixed, { mutate: r => { delete r.configuration.instructionsHashVersion; } });
  assert.throws(() => record(mixed, other.input), /identity, model, commit/);
});

test('agent-only claim is not sufficient criterion evidence', t => {
  const f = fixture(t);
  const { input } = trials(f, { mutate: r => { r.outcome.criteria[0].source = 'agent'; } });
  assert.equal(record(f, input).artifact.verdict, 'INCONCLUSIVE');
});


test('report start/finish records trial integrity with a synthetic session trace and real Git output', t => {
  const f = fixture(t);
  const { plan } = preparePlan(f);
  const project = openProject(f.variant);
  const sessions = mkdtempSync(join(tmpdir(), 'eval-trace-'));
  t.after(() => rmSync(sessions, { recursive: true, force: true }));
  project.config.telemetry = { enabled: false, codex: { sessionsPath: sessions } };
  const previous = process.env.CODEX_SESSION_ID, sessionId = randomUUID();
  process.env.CODEX_SESSION_ID = sessionId;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_SESSION_ID; else process.env.CODEX_SESSION_ID = previous; });
  const trace = join(sessions, 'rollout-' + sessionId + '.jsonl');
  writeFileSync(trace, JSON.stringify({ type: 'session_meta', payload: { id: sessionId } }) + '\n');
  const task = plan.tasks[0], issue = task.issues.candidate;
  const context = { settings: plan.settings, environment: plan.environment };
  assert.throws(() => executeReport(project, { action: 'start', issue, plan: plan.planId, task: taskInput(plan, task) }), /context declarations/);
  executeReport(project, { action: 'start', issue, plan: plan.planId, task: taskInput(plan, task), trialContext: context });
  appendFileSync(trace, JSON.stringify({ type: 'turn_context', payload: { model: plan.model } }) + '\n');
  writeFileSync(join(f.variant, 'trial.txt'), 'preserved output');
  const options = { action: 'finish', issue, plan: plan.planId, trialContext: context, summary: 'Synthetic trial fixture',
    details: { outcome: { criteria: task.criteria.map(({id}) => ({ id, status: 'passed', source: 'test', evidence: 'Fixture passed' })) } } };
  writeFileSync(join(f.variant, 'AGENTS.md'), 'invalid change');
  assert.throws(() => executeReport(project, options), /protected/);
  f.childGit('restore', 'AGENTS.md');
  const report = executeReport(project, options);
  assert.equal(report.experiment.changedFiles, 1);
  assert.equal(report.experiment.endCommit, plan.candidateCommit);
  assert.equal(report.configuration.model, plan.model);
  assert.equal(report.usage, null);
  assert.equal(report.telemetry.status, 'disabled');
});


test('QA verifies retained output against archived trial, rejecting later edits', t => {
  const f = fixture(t);
  const { plan, input } = trials(f);
  const task = plan.tasks[0];
  const observed = verifyOutput(f.state, f.proposal.proposalId, task.id, 'candidate', f.variant, f.cwd);
  assert.equal(observed.matches, true);
  assert.equal(observed.outputHash, input.pairs[0].qa.candidateOutputHash);
  assert.equal(observed.reportHash, input.pairs[0].qa.candidateReportHash);
  writeFileSync(join(f.variant, 'late-output.txt'), 'changed after finish');
  assert.throws(() => verifyOutput(f.state, f.proposal.proposalId, task.id, 'candidate', f.variant, f.cwd), /no longer matches/);
});
