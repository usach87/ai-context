import { execFileSync } from 'node:child_process';
import { asStorage } from '../storage/index.mjs';
import { readBaselineConfig } from '../config.mjs';
import { posix } from 'node:path';
const { join, basename } = posix;
import { createInterface } from 'node:readline/promises';
import { hash, readProposal, writeImmutable } from '../learning/index.mjs';
import { githubVerifier } from './github.mjs';
import { readEvaluation } from '../evaluation/index.mjs';

const shaPattern = /^[a-f0-9]{40}$/;
const idPattern = /^[a-f0-9]{64}$/;
function sha(value) {
  if (typeof value !== 'string' || !shaPattern.test(value)) { throw Error('Invalid commit SHA'); }
  return value;
}

function positive(value) {
  if (!Number.isSafeInteger(value) || value < 1) { throw Error('Invalid PR or CI number'); }
  return value;
}

function date(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) { throw Error('Invalid event timestamp'); }
  return value;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function context(state, proposalId, cwd) {
  if (typeof proposalId !== 'string' || !idPattern.test(proposalId)) { throw Error('Invalid proposal ID'); }
  const evaluation = readEvaluation(state, proposalId, cwd);
  if (evaluation.verdict !== 'PASS_FOR_APPROVAL') { throw Error('Candidate did not pass evaluation'); }
  const { proposal } = readProposal(state, proposalId);
  // Workflow changes can execute with CI credentials. Keep gate machinery outside this pilot.
  if (proposal.kind === 'workflow' || /^scripts\/local-codex\//.test(proposal.targetPath)) {
    throw Error('Workflow and learning infrastructure changes require a separate manual process');
  }
  const { evaluationId, planId, reviewId, snapshotId, baselineCommit, candidateCommit } = evaluation;
  const policy = readBaselineConfig(cwd, baselineCommit).github;
  if (!policy) { throw Error('Configure GitHub activation policy in reviewed baseline'); }
  const identity = { proposalId, evaluationId, planId, reviewId, snapshotId, baselineCommit, candidateCommit,
    aiContextVersion: evaluation.aiContextVersion, githubPolicy: policy,
    targetPath: proposal.targetPath, candidateTree: git(cwd, 'rev-parse', candidateCommit + '^{tree}') };
  return { identity, proposal, evaluation };
}

function pathFor(state, identity, stage) {
  return join('learning', 'activation', identity.proposalId + '-' + identity.baselineCommit + '-' + stage +
    '.json');
}

function readEvent(state, identity, stage) {
  const path = pathFor(state, identity, stage);
  const stored = JSON.parse(asStorage(state).read(path));
  const { eventId, ...payload } = stored;
  if (hash(payload) !== eventId || payload.schemaVersion !== 1 || payload.stage !== stage ||
      JSON.stringify(payload.identity) !== JSON.stringify(identity)) { throw Error('Activation history mismatch'); }
  return stored;
}

function saveEvent(state, identity, stage, data) {
  const path = pathFor(state, identity, stage);
  const payload = { schemaVersion: 1, stage, identity, data };
  const event = { ...payload, eventId: hash(payload) };
  writeImmutable(state, 'learning/activation', basename(path), event);
  return event;
}

function existing(state, identity, stage) {
  return asStorage(state).exists(pathFor(state, identity, stage)) ? readEvent(state, identity, stage) : null;
}

function approved(state, identity) {
  const decision = readEvent(state, identity, 'decision');
  if (decision.data.decision !== 'APPROVED' || existing(state, identity, 'cancelled')) {
    throw Error('Candidate has not been approved by user or approval was cancelled');
  }
  return decision;
}

function requireBaseline(identity, execute) {
  if (githubVerifier(identity.githubPolicy).mainHead(execute) !== identity.baselineCommit) { throw Error('Remote base branch changed; re-review and evaluate'); }
}

function summarize(rows, arm) {
  const criteria = rows.flatMap(row => row[arm].criteria);
  const known = rows.map(row => row[arm].totalTokens).filter(value => value !== null);
  return {
    passed: criteria.filter(item => item.status === 'passed').length,
    failed: criteria.filter(item => item.status === 'failed').length,
    total: criteria.length, knownTokenRuns: known.length,
    tokens: known.length === rows.length ? known.reduce((sum, value) => sum + value, 0) : null,
  };
}

export function preview(state, proposalId, cwd = process.cwd(), execute = execFileSync) {
  const { identity, proposal, evaluation } = context(state, proposalId, cwd);
  requireBaseline(identity, execute);
  return {
    ...identity, title: proposal.title, observation: proposal.observation, expectedEffect: proposal.expectedEffect,
    risks: proposal.risks, improved: evaluation.improved,
    metrics: { baseline: summarize(evaluation.rows, 'baseline'), candidate: summarize(evaluation.rows, 'candidate') },
    diff: git(cwd, 'diff', '--no-ext-diff', '--no-textconv', identity.baselineCommit,
      identity.candidateCommit, '--', identity.targetPath),
    decision: existing(state, identity, 'decision'),
  };
}

// The CLI calls this only after a human enters the full SHA at a local TTY.
export function recordDecision(state, proposalId, decision, confirmation, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  requireBaseline(identity, execute);
  if (!['APPROVED', 'REJECTED'].includes(decision) ||
      confirmation !== (decision === 'APPROVED' ? 'APPROVE ' : 'REJECT ') + identity.candidateCommit) {
    throw Error('Exact manual decision confirmation required');
  }
  const prior = existing(state, identity, 'decision');
  if (existing(state, identity, 'cancelled')) { throw Error('Approval was cancelled'); }
  if (prior && prior.data.decision !== decision) { throw Error('Immutable approval decision conflict'); }
  return prior ?? saveEvent(state, identity, 'decision', { decision, recordedAt: new Date().toISOString() });
}

export function cancelApproval(state, proposalId, confirmation, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  requireBaseline(identity, execute);
  if (confirmation !== 'CANCEL ' + identity.candidateCommit) {
    throw Error('Exact cancellation confirmation required');
  }
  const prior = existing(state, identity, 'cancelled');
  if (prior) { return prior; }
  const decision = approved(state, identity);
  const link = existing(state, identity, 'pr');
  if (link) {
    const pr = githubVerifier(identity.githubPolicy).pull(link.data.number, identity.candidateCommit, execute);
    if (pr.state !== 'closed' || pr.merged !== false) { throw Error('Close the unmerged PR manually first'); }
  }
  return saveEvent(state, identity, 'cancelled', {
    decisionId: decision.eventId, recordedAt: new Date().toISOString(),
  });
}

export function linkPr(state, proposalId, number, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const decision = approved(state, identity);
  requireBaseline(identity, execute);
  const pr = githubVerifier(identity.githubPolicy).pull(number, identity.candidateCommit, execute);
  if (pr.state !== 'open' || pr.merged !== false || pr.base.sha !== identity.baselineCommit ||
      Date.parse(date(pr.created_at)) < Math.floor(Date.parse(decision.data.recordedAt) / 1000) * 1000) {
    throw Error('PR must be open on approved baseline and created after approval');
  }
  return saveEvent(state, identity, 'pr', { decisionId: decision.eventId, number, url: pr.html_url });
}

function linked(state, identity) {
  const decision = approved(state, identity);
  const pr = readEvent(state, identity, 'pr');
  if (pr.data.decisionId !== decision.eventId) { throw Error('PR approval link mismatch'); }
  return pr;
}

export function readyToMerge(state, proposalId, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const link = linked(state, identity);
  requireBaseline(identity, execute);
  const pr = githubVerifier(identity.githubPolicy).pull(link.data.number, identity.candidateCommit, execute);
  if (pr.state !== 'open' || pr.merged !== false || pr.base.sha !== identity.baselineCommit) {
    throw Error('PR is not open against evaluated baseline');
  }
  const ci = githubVerifier(identity.githubPolicy).successfulCi(pr, identity.candidateCommit, identity.baselineCommit, execute);
  requireBaseline(identity, execute);
  if (Date.parse(ci.completedAt) > Date.now()) { throw Error('CI completion timestamp is in the future'); }
  const stage = 'ready-' + ci.runId + '-' + ci.attempt;
  const prior = existing(state, identity, stage);
  return prior ?? saveEvent(state, identity, stage, {
    prEventId: link.eventId, ci, checkedAt: new Date().toISOString(),
  });
}

function mergedTree(cwd, pr, baseline, head, main) {
  if (pr.state !== 'closed' || pr.merged !== true || pr.merged_by?.type !== 'User') {
    throw Error('PR has not been merged by a GitHub user');
  }
  const merged = sha(pr.merge_commit_sha);
  const parents = git(cwd, 'rev-list', '--parents', '-n', '1', merged).split(' ');
  const valid = merged === head ?
    parents.length === 2 && parents[1] === baseline :
    (parents.length === 2 && parents[1] === baseline) ||
    (parents.length === 3 && parents[1] === baseline && parents[2] === head);
  if (!valid || git(cwd, 'rev-parse', merged + '^{tree}') !== git(cwd, 'rev-parse', head + '^{tree}')) {
    throw Error('Merged tree or parent does not match approved candidate and baseline');
  }
  try {
    git(cwd, 'merge-base', '--is-ancestor', merged, main);
  } catch {
    throw Error('Merged commit not verified in remote base branch; fetch Git history locally');
  }
  return merged;
}

export function recordActivation(state, proposalId, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const link = linked(state, identity);
  const prior = existing(state, identity, 'activated');
  if (prior) { return prior; }
  const pr = githubVerifier(identity.githubPolicy).pull(link.data.number, identity.candidateCommit, execute);
  const ci = githubVerifier(identity.githubPolicy).successfulCi(pr, identity.candidateCommit, identity.baselineCommit, execute);
  const readiness = readEvent(state, identity, 'ready-' + ci.runId + '-' + ci.attempt);
  const mergedAt = date(pr.merged_at);
  if (readiness.data.prEventId !== link.eventId ||
      JSON.stringify(readiness.data.ci) !== JSON.stringify(ci) ||
      Date.parse(ci.completedAt) > Date.parse(mergedAt) ||
      Date.parse(readiness.data.checkedAt) > Date.parse(mergedAt) + 999) {
    throw Error('No matching successful pre-merge verification');
  }
  const main = githubVerifier(identity.githubPolicy).mainHead(execute);
  const mergeCommit = mergedTree(cwd, pr, identity.baselineCommit, identity.candidateCommit, main);
  return saveEvent(state, identity, 'activated', { prEventId: link.eventId, readyId: readiness.eventId,
    number: link.data.number, mergeCommit, mergedAt, observedMain: main });
}

function rollbackIdentity(cwd, identity, activation, head) {
  const parts = git(cwd, 'rev-list', '--parents', '-n', '1', sha(head)).split(' ');
  if (parts.length !== 2) { throw Error('Rollback must be one direct-child commit'); }
  const parent = sha(parts[1]);
  try {
    git(cwd, 'merge-base', '--is-ancestor', activation.data.mergeCommit, parent);
  } catch {
    throw Error('Rollback baseline does not contain activation');
  }
  const paths = git(cwd, 'diff', '--name-only', '--no-renames', parent, head, '--').split('\n');
  if (paths.length !== 1 || paths[0] !== identity.targetPath ||
      git(cwd, 'ls-tree', parent, '--', identity.targetPath) !==
        git(cwd, 'ls-tree', identity.candidateCommit, '--', identity.targetPath) ||
      git(cwd, 'ls-tree', head, '--', identity.targetPath) !==
        git(cwd, 'ls-tree', identity.baselineCommit, '--', identity.targetPath)) {
    throw Error('Rollback must restore only the original target without overwriting later changes');
  }
  return parent;
}

export function history(state, proposalId, cwd = process.cwd()) {
  const { identity } = context(state, proposalId, cwd);
  const dir = 'learning/activation';
  const prefix = identity.proposalId + '-' + identity.baselineCommit + '-';
  const names = asStorage(state).exists(dir) ?
    asStorage(state).list(dir).filter(name => name.startsWith(prefix) && name.endsWith('.json')) : [];
  const events = names.sort().map(name => readEvent(state, identity, name.slice(prefix.length, -5)));
  return { identity, events };
}

export function prepareRollback(state, proposalId, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const activation = readEvent(state, identity, 'activated');
  const main = githubVerifier(identity.githubPolicy).mainHead(execute);
  try {
    git(cwd, 'merge-base', '--is-ancestor', activation.data.mergeCommit, main);
  } catch {
    throw Error('Activation not present in current base branch');
  }
  if (git(cwd, 'ls-tree', main, '--', identity.targetPath) !==
      git(cwd, 'ls-tree', identity.candidateCommit, '--', identity.targetPath)) {
    throw Error('Target changed after activation; manual conflict review required');
  }
  const stage = 'rollback-plan-' + main;
  const prior = existing(state, identity, stage);
  return prior ?? saveEvent(state, identity, stage, {
    activationId: activation.eventId, mergeCommit: activation.data.mergeCommit,
    main, target: identity.targetPath, preparedAt: new Date().toISOString(),
  });
}

export function recordRollback(state, proposalId, number, head, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const activation = readEvent(state, identity, 'activated');
  const prior = existing(state, identity, 'rolled-back');
  if (prior) {
    if (prior.data.number !== number || prior.data.head !== head) { throw Error('Immutable rollback conflict'); }
    return prior;
  }
  const pr = githubVerifier(identity.githubPolicy).pull(number, sha(head), execute);
  const main = githubVerifier(identity.githubPolicy).mainHead(execute);
  const parent = rollbackIdentity(cwd, identity, activation, head);
  const plan = readEvent(state, identity, 'rollback-plan-' + parent);
  if (plan.data.activationId !== activation.eventId || plan.data.main !== parent ||
      Date.parse(date(pr.created_at)) < Math.floor(Date.parse(plan.data.preparedAt) / 1000) * 1000) {
    throw Error('Rollback PR does not match prepared rollback baseline');
  }
  const mergeCommit = mergedTree(cwd, pr, parent, head, main);
  const ci = githubVerifier(identity.githubPolicy).successfulCi(pr, head, parent, execute);
  const mergedAt = date(pr.merged_at);
  if (Date.parse(ci.completedAt) > Date.parse(mergedAt) ||
      Date.parse(mergedAt) <= Date.parse(activation.data.mergedAt)) {
    throw Error('Invalid rollback merge or CI timing');
  }
  return saveEvent(state, identity, 'rolled-back', { activationId: activation.eventId, planId: plan.eventId,
    number, head, mergeCommit, mergedAt, ci, observedMain: main });
}

function option(name) {
  return process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
}

export async function runCli({ root, store: state }) {
  try {
    const proposalId = option('proposal');
    const action = process.argv[2];
    let result;
    if (action === 'preview') { result = preview(state, proposalId, root); }
    else if (['approve', 'reject', 'cancel'].includes(action)) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) { throw Error('Manual decision requires a local TTY'); }
      const details = preview(state, proposalId, root);
      process.stdout.write(JSON.stringify(details, null, 2) + '\n');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const prompt = 'Type ' + action.toUpperCase() + ' ' + details.candidateCommit + ': ';
        const confirmation = await terminal.question(prompt);
        result = action === 'cancel' ? cancelApproval(state, proposalId, confirmation, root) :
          recordDecision(state, proposalId, action === 'approve' ? 'APPROVED' : 'REJECTED', confirmation, root);
      } finally { terminal.close(); }
    } else if (action === 'link') { result = linkPr(state, proposalId, Number(option('pr')), root); }
    else if (action === 'ready') { result = readyToMerge(state, proposalId, root); }
    else if (action === 'activate') { result = recordActivation(state, proposalId, root); }
    else if (action === 'history') { result = history(state, proposalId, root); }
    else if (action === 'prepare-rollback') { result = prepareRollback(state, proposalId, root); }
    else if (action === 'rollback') {
      result = recordRollback(state, proposalId, Number(option('pr')), option('head'), root);
    }
    else {
      throw Error('Use preview|approve|reject|cancel|link|ready|activate|history|prepare-rollback|rollback' +
        ' --proposal=ID');
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const message = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
    process.stderr.write('ai-context:activation: ' + message + '\n');
    process.exitCode = 1;
  }
}
