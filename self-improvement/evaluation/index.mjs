import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { asStorage } from '../storage/index.mjs';
import { readBaselineConfig } from '../config.mjs';
import { version } from '../version.mjs';
import { posix } from 'node:path';
const { basename, join } = posix;
import { hash, readProposal, writeImmutable } from '../learning/index.mjs';
import { readReview, repositoryBaseline } from '../review/index.mjs';
import { normalizeTask, normalizeOutcome } from '../reporting/report-v2.mjs';
import { sumUsage } from '../telemetry/codex.mjs';

const commitPattern = /^[a-f0-9]{40}$/;
const idPattern = /^[a-f0-9]{64}$/;
const runPattern = /^(?:[a-f0-9-]{36}|[a-f0-9]{64})$/;
const sessionPattern = /^[a-f0-9-]{36}$/;
const known = status => ['passed', 'failed'].includes(status);

function text(value, field, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) { throw Error('Invalid ' + field); }
  return value;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function candidateIdentity(cwd, baseline, candidate, target) {
  if (typeof candidate !== 'string' || !commitPattern.test(candidate) || candidate === baseline) {
    throw Error('Candidate must be a full distinct commit SHA');
  }
  const parents = git(cwd, 'rev-list', '--parents', '-n', '1', candidate).trim().split(' ');
  if (parents.length !== 2 || parents[0] !== candidate || parents[1] !== baseline) {
    throw Error('Candidate must be a single direct child of reviewed baseline');
  }
  const changed = git(cwd, 'diff', '--name-only', '--no-renames', '-z', baseline, candidate, '--')
    .split('\0').filter(Boolean);
  if (changed.length !== 1 || changed[0] !== target) { throw Error('Candidate may change only the reviewed target'); }
  const modeAt = commit => git(cwd, 'ls-tree', commit, '--', target).split(' ')[0];
  const before = modeAt(baseline);
  const after = modeAt(candidate);
  if (!['100644', '100755'].includes(after) || (before && before !== after) || (!before && after !== '100644')) {
    throw Error('Candidate must add or edit a regular file without changing mode');
  }
  // Protect the evaluator's own harness, even if a proposal targets it.
  if (/^scripts\/local-codex\/(?:learning-evaluation|interactive|usage)\//.test(target)) {
    throw Error('Evaluation harness changes require a separate evaluation design');
  }
  return candidate;
}

function location(state, proposalId, baseline, name) {
  if (typeof proposalId !== 'string' || !idPattern.test(proposalId) || !commitPattern.test(baseline)) {
    throw Error('Invalid evaluation identity');
  }
  return join('learning', 'evaluations', name, proposalId + '-' + baseline + '.json');
}

function reviewed(state, proposalId, cwd) {
  const baseline = repositoryBaseline(cwd);
  const { proposal } = readProposal(state, proposalId);
  const review = readReview(state, proposalId, baseline);
  if (review.verdict !== 'PASS_FOR_EVALUATION') { throw Error('Proposal has not passed independent review'); }
  return { baseline, proposal, review };
}

function tasksFor(cwd, baseline, proposal) {
  // Read only from the reviewed baseline, never from candidate.
  const config = readBaselineConfig(cwd, baseline);
  const path = config.evaluation?.controlsPath;
  if (!path) { throw Error('Configure baseline evaluation.controlsPath'); }
  if (proposal.targetPath === path) { throw Error('Evaluation controls are protected'); }
  const controls = JSON.parse(git(cwd, 'show', baseline + ':' + path));
  if (!Array.isArray(controls) || controls.length < 2 || controls.length > 10 || new Set(controls.map(item => item.id)).size !== controls.length ||
      controls.some(item => /^target-/.test(item.id))) { throw Error('Invalid baseline control catalog'); }
  const examples = proposal.evaluations.map((item, index) => ({
    id: 'target-' + (index + 1), prompt: item.task, criterion: item.criterion, regression: item.regression,
  }));
  return [...examples.map(item => ({ ...item, kind: 'target' })),
    ...controls.map(item => ({ ...item, kind: 'control' }))].map((item, index) => ({
    id: text(item.id, 'task ID', 100), kind: item.kind, prompt: text(item.prompt, 'task prompt', 1000),
    criteria: [
      { id: 'objective', description: text(item.criterion, 'criterion', 1000) },
      { id: 'regression', description: text(item.regression, 'regression', 1000) },
    ],
    issues: { baseline: index * 2 + 1, candidate: index * 2 + 2 },
  }));
}

function instructionsHash(cwd, commit) {
  const paths = git(cwd, 'ls-tree', '-r', '--name-only', '-z', commit).split('\0')
    .filter(path => /(^|\/)AGENTS\.md$/.test(path) ||
      /(^|\/)(?:\.agents|\.codex)\/skills\/.*\/SKILL\.md$/.test(path)).sort();
  if (!paths.length) { throw Error('No tracked instructions at evaluation commit'); }
  const digest = createHash('sha256');
  for (const path of paths) {
    const bytes = execFileSync('git', ['show', commit + ':' + path], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    digest.update(JSON.stringify([path, createHash('sha256').update(bytes).digest('hex')]));
  }
  return digest.digest('hex');
}

function planPayload(state, proposalId, input, cwd, createdAt, planVersion = version) {
  const { baseline, proposal, review } = reviewed(state, proposalId, cwd);
  const candidate = candidateIdentity(cwd, baseline, input.candidateCommit, proposal.targetPath);
  const tasks = tasksFor(cwd, baseline, proposal);
  return {
    schemaVersion: 1, aiContextVersion: planVersion, proposalId, snapshotId: proposal.snapshotId, reviewId: review.reviewId,
    baselineCommit: baseline, candidateCommit: candidate, targetPath: proposal.targetPath,
    instructionHashes: { baseline: instructionsHash(cwd, baseline), candidate: instructionsHash(cwd, candidate) },
    model: text(input.model, 'model', 100), settings: text(input.settings, 'model settings'),
    environment: text(input.environment, 'environment'), createdAt, tasks, tasksHash: hash(tasks),
  };
}

function readPlan(state, proposalId, cwd) {
  const baseline = repositoryBaseline(cwd);
  const path = location(state, proposalId, baseline, 'plans');
  const stored = JSON.parse(asStorage(state).read(path));
  const { planId, createdAt } = stored;
  text(stored.aiContextVersion, 'plan package version', 100);
  if (!Number.isFinite(Date.parse(createdAt))) { throw Error('Invalid plan timestamp'); }
  const payload = planPayload(state, proposalId, stored, cwd, createdAt, stored.aiContextVersion);
  const artifact = { ...payload, planId: hash(payload) };
  if (planId !== artifact.planId || JSON.stringify(stored) !== JSON.stringify(artifact)) {
    throw Error('Evaluation plan integrity mismatch');
  }
  return artifact;
}

export function prepareEvaluation(state, proposalId, input, cwd = process.cwd()) {
  const baseline = repositoryBaseline(cwd);
  const path = location(state, proposalId, baseline, 'plans');
  const existing = asStorage(state).exists(path) ? readPlan(state, proposalId, cwd) : null;
  const payload = planPayload(state, proposalId, input, cwd, existing?.createdAt ?? new Date().toISOString());
  const plan = { ...payload, planId: hash(payload) };
  if (existing && existing.planId !== plan.planId) { throw Error('Immutable evaluation plan conflict'); }
  writeImmutable(state, 'learning/evaluations/plans', basename(path), plan);
  return { plan, path: asStorage(state).path(path), runState: runStateFor(state, plan.planId).path() };
}

function runStateFor(state, planId) {
  return asStorage(state).scope('learning/evaluations/runs/' + planId);
}

export function taskInput(plan, task) {
  return { category: 'evaluation:' + plan.planId + ':' + task.id,
    complexity: null, acceptanceCriteria: task.criteria };
}

function loadRun(state, plan, task, arm, runId) {
  if (typeof runId !== 'string' || !runPattern.test(runId)) { throw Error('Invalid evaluation run ID'); }
  const issue = task.issues[arm];
  const trialState = runStateFor(state, plan.planId);
  if (trialState.exists('issue-' + issue + '-active.json')) {
    throw Error('Evaluation trial is still active');
  }
  const dir = 'reports';
  const prefix = 'issue-' + issue + '-run-';
  const archives = trialState.list(dir).filter(name => name.startsWith(prefix) && name.endsWith('.json'));
  if (archives.length !== 1 || archives[0] !== prefix + runId + '.json') {
    throw Error('Exactly one archived trial per planned arm is required');
  }
  const path = join(dir, archives[0]);
  const raw = trialState.read(path);
  const report = JSON.parse(raw);
  if (report.schemaVersion !== 2 || report.issue !== issue || report.runId !== runId ||
      report.source !== 'interactive-session' || !sessionPattern.test(report.sessionId ?? '') ||
      report.configuration?.aiContextVersion !== plan.aiContextVersion ||
      report.configuration?.baseCommit !== plan[arm + 'Commit'] || report.configuration?.model !== plan.model ||
      report.configuration?.instructionsHash !== plan.instructionHashes[arm] ||
      !Number.isFinite(Date.parse(report.startedAt)) || Date.parse(report.startedAt) < Date.parse(plan.createdAt) ||
      !Number.isFinite(Date.parse(report.recordedAt)) || Date.parse(report.recordedAt) < Date.parse(report.startedAt)) {
    throw Error('Evaluation run identity, model, commit or time mismatch');
  }
  const expected = taskInput(plan, task);
  const frozen = normalizeTask(report.task);
  if (JSON.stringify(frozen) !== JSON.stringify(expected)) { throw Error('Evaluation task criteria mismatch'); }
  const outcome = normalizeOutcome(frozen, report.outcome);
  if (JSON.stringify(outcome) !== JSON.stringify(report.outcome)) { throw Error('Invalid evaluation outcome'); }
  if (outcome.criteria.some(item => item.evidence !== null && item.evidence.length > 1000)) {
    throw Error('Evaluation evidence exceeds sanitized excerpt limit');
  }
  const eventsFile = join('events', prefix + runId + '.jsonl');
  const eventsText = trialState.read(eventsFile);
  if (eventsText && !eventsText.endsWith('\n')) { throw Error('Incomplete evaluation token archive'); }
  const events = eventsText.split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (events.length !== report.eventCount || events.some(event => event.type !== 'token_usage_record')) {
    throw Error('Evaluation token archive mismatch');
  }
  const usage = events.length ? sumUsage(events) : null;
  if (JSON.stringify(usage) !== JSON.stringify(report.usage)) { throw Error('Evaluation usage mismatch'); }
  const total = usage?.total_tokens;
  return {
    issue, runId, reportHash: hash(raw), eventsHash: hash(eventsText),
    sessionId: report.sessionId, model: report.configuration.model,
    instructionsHash: report.configuration.instructionsHash ?? null,
    status: report.status, criteria: outcome.criteria,
    totalTokens: Number.isSafeInteger(total) && total >= 0 ? total : null,
  };
}

function compare(rows, comparable) {
  let improved = 0;
  let regression = false;
  let incomplete = !comparable;
  for (const row of rows) {
    const { baseline, candidate } = row;
    if (baseline.status !== 'completed' || candidate.status !== 'completed') { incomplete = true; }
    for (const [index, before] of baseline.criteria.entries()) {
      const after = candidate.criteria[index];
      if (!known(before.status) || !known(after.status)) { incomplete = true; }
      if (after.status === 'failed') { regression = true; }
      if (row.kind === 'control' || before.id === 'regression') {
        if (before.status !== 'passed') { incomplete = true; }
      } else if (before.status === 'failed' && after.status === 'passed') {
        improved++;
      }
    }
  }
  return { improved, regression, incomplete,
    verdict: regression ? 'FAILED' : incomplete || improved === 0 ? 'INCONCLUSIVE' : 'PASS_FOR_APPROVAL' };
}

function computeEvaluation(state, proposalId, input, cwd) {
  const plan = readPlan(state, proposalId, cwd);
  if (!input || input.planId !== plan.planId || Object.hasOwn(input, 'verdict') || Object.hasOwn(input, 'status')) {
    throw Error('Evaluation must reference its frozen plan; verdict is derived');
  }
  if (typeof input.independent !== 'boolean' || typeof input.comparable !== 'boolean' ||
      typeof input.candidateMatches !== 'boolean') {
    throw Error('Evaluator independence, comparability and candidate scope attestations required');
  }
  const evaluatorRef = text(input.evaluatorRef, 'independent evaluator reference', 200);
  if (!Array.isArray(input.pairs) || input.pairs.length !== plan.tasks.length) {
    throw Error('Every planned control task requires one paired trial');
  }
  const byId = new Map(input.pairs.map(row => [row?.taskId, row]));
  if (byId.size !== plan.tasks.length || plan.tasks.some(task => !byId.has(task.id))) {
    throw Error('Duplicate or missing paired task');
  }
  const sessions = new Set([evaluatorRef]);
  const ids = new Set();
  const rows = plan.tasks.map(task => {
    const pair = byId.get(task.id);
    const baseline = loadRun(state, plan, task, 'baseline', pair.baselineRunId);
    const candidate = loadRun(state, plan, task, 'candidate', pair.candidateRunId);
    for (const run of [baseline, candidate]) {
      if (sessions.has(run.sessionId) || ids.has(run.runId)) { throw Error('Evaluation requires distinct fresh runs'); }
      sessions.add(run.sessionId);
      ids.add(run.runId);
    }
    return { taskId: task.id, kind: task.kind, baseline, candidate, notes: text(pair.notes, 'independent QA notes') };
  });
  const result = compare(rows, input.independent && input.comparable && input.candidateMatches);
  const payload = {
    schemaVersion: 1, aiContextVersion: plan.aiContextVersion, planId: plan.planId, proposalId, reviewId: plan.reviewId, snapshotId: plan.snapshotId,
    baselineCommit: plan.baselineCommit, candidateCommit: plan.candidateCommit,
    independent: input.independent, comparable: input.comparable, candidateMatches: input.candidateMatches,
    evaluatorRef,
    rows, conclusion: text(input.conclusion, 'evaluation conclusion', 1000), ...result,
  };
  return { ...payload, evaluationId: hash(payload) };
}

export function recordEvaluation(state, proposalId, input, cwd = process.cwd()) {
  const plan = readPlan(state, proposalId, cwd);
  if (plan.aiContextVersion !== version) { throw Error('Restore package version used by evaluation plan'); }
  const artifact = computeEvaluation(state, proposalId, input, cwd);
  const path = location(state, proposalId, artifact.baselineCommit, 'results');
  writeImmutable(state, 'learning/evaluations/results', basename(path), artifact);
  return { artifact, path: asStorage(state).path(path) };
}

export function readEvaluation(state, proposalId, cwd = process.cwd()) {
  const baseline = repositoryBaseline(cwd);
  const path = location(state, proposalId, baseline, 'results');
  const stored = JSON.parse(asStorage(state).read(path));
  const { planId, independent, comparable, candidateMatches, evaluatorRef, conclusion } = stored;
  const pairs = stored.rows.map(row => ({ taskId: row.taskId, notes: row.notes,
    baselineRunId: row.baseline.runId, candidateRunId: row.candidate.runId }));
  const artifact = computeEvaluation(state, proposalId, {
    planId, independent, comparable, candidateMatches, evaluatorRef, conclusion, pairs,
  }, cwd);
  if (JSON.stringify(stored) !== JSON.stringify(artifact)) { throw Error('Evaluation integrity mismatch'); }
  return artifact;
}

function option(name) {
  return process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
}

export function runCli({ root, config, store: state }) {
  try {
    const proposalId = option('proposal');
    const action = process.argv[2];
    let result;
    if (action === 'prepare') {
      result = prepareEvaluation(state, proposalId, {
        candidateCommit: option('candidate'), model: option('model'),
        settings: option('settings'), environment: option('environment'),
      }, root);
    } else if (action === 'record') {
      const file = option('result');
      if (!file) { throw Error('Use --result=/path/to/result.json'); }
      const { artifact, path } = recordEvaluation(state, proposalId, JSON.parse(readFileSync(file, 'utf8')), root);
      result = { evaluationId: artifact.evaluationId, verdict: artifact.verdict, path };
    } else if (action === 'inspect') {
      result = readEvaluation(state, proposalId, root);
    } else {
      throw Error('Use prepare --proposal=ID --candidate=SHA --model=NAME --settings=TEXT --environment=TEXT ' +
        'or record --proposal=ID --result=FILE, or inspect --proposal=ID');
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const message = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
    process.stderr.write('ai-context:evaluation: ' + message + '\n');
    process.exitCode = 1;
  }
}
