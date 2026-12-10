import { execFileSync } from 'node:child_process';
import { asStorage } from '../storage/index.mjs';
import { readBaselineConfig } from '../config.mjs';
import { posix } from 'node:path';
const { join, basename } = posix;
import { createInterface } from 'node:readline/promises';
import { hash, readProposal, writeImmutable } from '../learning/index.mjs';
import { githubVerifier } from './github.mjs';
import { readEvaluation } from '../evaluation/index.mjs';
import { validateCandidate, protectTarget } from './candidate.mjs';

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
  const baselineConfig = readBaselineConfig(cwd, baselineCommit);
  protectTarget(proposal.targetPath, baselineConfig);
  const policy = baselineConfig.github;
  if (!policy) { throw Error('Configure GitHub activation policy in reviewed baseline'); }
  const identity = { proposalId, evaluationId, planId, reviewId, snapshotId, baselineCommit, candidateCommit,
    aiContextVersion: evaluation.aiContextVersion, githubPolicy: policy,
    targetPath: proposal.targetPath, candidateTree: git(cwd, 'rev-parse', candidateCommit + '^{tree}') };
  const candidate = validateCandidate(cwd, baselineCommit, candidateCommit, proposal.targetPath);
  return { identity, proposal, evaluation, candidate };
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
  const { identity, proposal, evaluation, candidate } = context(state, proposalId, cwd);
  requireBaseline(identity, execute);
  return {
    ...identity, candidate, title: proposal.title, observation: proposal.observation, expectedEffect: proposal.expectedEffect,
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
  const originalConfig = readBaselineConfig(cwd, identity.baselineCommit);
  const parents = value => git(cwd, 'rev-list', '--parents', '-n', '1', sha(value)).split(' ');
  const parts = parents(head);
  if (parts.length !== 2) { throw Error('Rollback candidate must have one parent'); }
  const code = originalConfig.storage.project?.enabled ? parts[1] : head;
  const codeParents = parents(code);
  if (codeParents.length !== 2) { throw Error('Rollback code must be one direct child'); }
  const base = sha(codeParents[1]);
  assertRollbackBase(cwd, identity, activation, base);
  return validateCandidate(cwd, base, head, identity.targetPath, { restoreFrom: identity.baselineCommit });
}

function assertRollbackBase(cwd, identity, activation, base) {
  try { git(cwd, 'merge-base', '--is-ancestor', activation.data.mergeCommit, base); }
  catch { throw Error('Rollback baseline does not contain activation'); }
  const config = readBaselineConfig(cwd, base);
  const original = readBaselineConfig(cwd, identity.baselineCommit);
  if (JSON.stringify(config.github) !== JSON.stringify(identity.githubPolicy) ||
      Boolean(config.storage.project?.enabled) !== Boolean(original.storage.project?.enabled) ||
      config.projectId !== original.projectId) { throw Error('Rollback project or CI policy changed; separate manual review required'); }
  if (git(cwd, 'ls-tree', base, '--', identity.targetPath) !==
      git(cwd, 'ls-tree', identity.candidateCommit, '--', identity.targetPath) ||
      git(cwd, 'log', '--full-history', '--format=%H', activation.data.mergeCommit + '..' + base, '--', identity.targetPath)) {
    throw Error('Target changed after activation; manual conflict review required');
  }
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
  if (existing(state, identity, 'rolled-back')) { throw Error('Activation already rolled back'); }
  const main = githubVerifier(identity.githubPolicy).mainHead(execute);
  assertRollbackBase(cwd, identity, activation, main);
  const stage = 'rollback-plan-' + main;
  const prior = existing(state, identity, stage);
  return prior ?? saveEvent(state, identity, stage, {
    activationId: activation.eventId, mergeCommit: activation.data.mergeCommit,
    main, target: identity.targetPath, preparedAt: new Date().toISOString(),
  });
}

function rollbackContext(state, proposalId, head, cwd) {
  const { identity } = context(state, proposalId, cwd);
  const activation = readEvent(state, identity, 'activated');
  if (existing(state, identity, 'rolled-back')) { throw Error('Activation already rolled back'); }
  const candidate = rollbackIdentity(cwd, identity, activation, head);
  const plan = readEvent(state, identity, 'rollback-plan-' + candidate.baseline);
  if (plan.data.activationId !== activation.eventId || plan.data.main !== candidate.baseline) {
    throw Error('Rollback candidate does not match prepared baseline');
  }
  return { identity, activation, candidate, plan };
}
function requireRollbackBase(identity, candidate, execute) {
  if (githubVerifier(identity.githubPolicy).mainHead(execute) !== candidate.baseline) {
    throw Error('Remote rollback base changed; prepare a new rollback');
  }
}
export function previewRollback(state, proposalId, head, cwd = process.cwd(), execute = execFileSync) {
  const { identity, activation, candidate, plan } = rollbackContext(state, proposalId, head, cwd);
  requireRollbackBase(identity, candidate, execute);
  return { proposalId, activationId: activation.eventId, planId: plan.eventId, candidate,
    diff: git(cwd, 'diff', '--no-ext-diff', '--no-textconv', candidate.baseline, head, '--', identity.targetPath),
    decision: existing(state, identity, 'rollback-decision-' + candidate.baseline) };
}
// Invoked by the human-only TTY command. Not an authenticated identity.
export function approveRollback(state, proposalId, head, confirmation, cwd = process.cwd(), execute = execFileSync) {
  const { identity, activation, candidate, plan } = rollbackContext(state, proposalId, head, cwd);
  requireRollbackBase(identity, candidate, execute);
  if (confirmation !== 'APPROVE ROLLBACK ' + head) { throw Error('Exact manual rollback confirmation required'); }
  const stage = 'rollback-decision-' + candidate.baseline;
  const prior = existing(state, identity, stage);
  if (prior && prior.data.head !== head) { throw Error('Immutable rollback approval conflict'); }
  return prior ?? saveEvent(state, identity, stage, { activationId: activation.eventId, planId: plan.eventId,
    head, recordedAt: new Date().toISOString() });
}
function approvedRollback(state, ctx) {
  const { identity, activation, plan, candidate } = ctx;
  const decision = readEvent(state, identity, 'rollback-decision-' + candidate.baseline);
  if (decision.data.head !== candidate.head || decision.data.planId !== plan.eventId ||
      decision.data.activationId !== activation.eventId) { throw Error('Rollback approval does not match exact candidate'); }
  return decision;
}
export function readyRollback(state, proposalId, number, head, cwd = process.cwd(), execute = execFileSync) {
  const ctx = rollbackContext(state, proposalId, head, cwd);
  const { identity, candidate } = ctx;
  const decision = approvedRollback(state, ctx);
  requireRollbackBase(identity, candidate, execute);
  const verifier = githubVerifier(identity.githubPolicy);
  const pr = verifier.pull(number, head, execute);
  if (pr.state !== 'open' || pr.merged !== false || pr.base.sha !== candidate.baseline ||
      Date.parse(date(pr.created_at)) < Math.floor(Date.parse(decision.data.recordedAt) / 1000) * 1000) {
    throw Error('Rollback PR must be open on approved baseline and created after approval');
  }
  const ci = verifier.successfulCi(pr, head, candidate.baseline, execute);
  requireRollbackBase(identity, candidate, execute);
  if (Date.parse(ci.completedAt) > Date.now()) { throw Error('CI completion timestamp is in the future'); }
  const stage = 'rollback-ready-' + candidate.baseline + '-' + ci.runId + '-' + ci.attempt;
  const prior = existing(state, identity, stage);
  if (prior && (prior.data.number !== number || prior.data.head !== head ||
      JSON.stringify(prior.data.ci) !== JSON.stringify(ci))) { throw Error('Rollback readiness conflict'); }
  return prior ?? saveEvent(state, identity, stage, { decisionId: decision.eventId, number, head, ci,
    checkedAt: new Date().toISOString() });
}

export function recordRollback(state, proposalId, number, head, cwd = process.cwd(), execute = execFileSync) {
  const { identity } = context(state, proposalId, cwd);
  const prior = existing(state, identity, 'rolled-back');
  if (prior) {
    if (prior.data.number !== number || prior.data.head !== head) { throw Error('Immutable rollback conflict'); }
    return prior;
  }
  const ctx = rollbackContext(state, proposalId, head, cwd);
  const { activation, candidate, plan } = ctx;
  const decision = approvedRollback(state, ctx);
  const verifier = githubVerifier(identity.githubPolicy);
  const pr = verifier.pull(number, sha(head), execute);
  if (pr.base.sha !== candidate.baseline ||
      Date.parse(date(pr.created_at)) < Math.floor(Date.parse(decision.data.recordedAt) / 1000) * 1000) {
    throw Error('Rollback PR does not match approved rollback baseline');
  }
  const ci = verifier.successfulCi(pr, head, candidate.baseline, execute);
  const readiness = readEvent(state, identity, 'rollback-ready-' + candidate.baseline + '-' + ci.runId + '-' + ci.attempt);
  const mergedAt = date(pr.merged_at);
  if (readiness.data.decisionId !== decision.eventId || readiness.data.number !== number ||
      readiness.data.head !== head || JSON.stringify(readiness.data.ci) !== JSON.stringify(ci) ||
      Date.parse(ci.completedAt) > Date.parse(mergedAt) ||
      Date.parse(readiness.data.checkedAt) > Date.parse(mergedAt) + 999 ||
      Date.parse(mergedAt) <= Date.parse(activation.data.mergedAt)) {
    throw Error('No matching successful pre-merge rollback verification');
  }
  const main = verifier.mainHead(execute);
  const mergeCommit = mergedTree(cwd, pr, candidate.baseline, head, main);
  return saveEvent(state, identity, 'rolled-back', { activationId: activation.eventId, planId: plan.eventId,
    decisionId: decision.eventId, readyId: readiness.eventId, number, head, mergeCommit, mergedAt, ci, observedMain: main });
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
    else if (action === 'preview-rollback') { result = previewRollback(state, proposalId, option('head'), root); }
    else if (action === 'approve-rollback') {
      if (!process.stdin.isTTY || !process.stdout.isTTY) { throw Error('Manual rollback decision requires a local TTY'); }
      const head = option('head');
      const details = previewRollback(state, proposalId, head, root);
      process.stdout.write(JSON.stringify(details, null, 2) + '\n');
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try { result = approveRollback(state, proposalId, head, await terminal.question('Type APPROVE ROLLBACK ' + head + ': '), root); }
      finally { terminal.close(); }
    } else if (action === 'ready-rollback') { result = readyRollback(state, proposalId, Number(option('pr')), option('head'), root); }
    else if (action === 'rollback') {
      result = recordRollback(state, proposalId, Number(option('pr')), option('head'), root);
    }
    else {
      throw Error('Use preview|approve|reject|cancel|link|ready|activate|history|prepare-rollback|preview-rollback|approve-rollback|ready-rollback|rollback' +
        ' --proposal=ID');
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const message = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
    process.stderr.write('ai-context:activation: ' + message + '\n');
    process.exitCode = 1;
  }
}
