import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { asStorage } from '../storage/index.mjs';
import { posix } from 'node:path';
const { basename, join } = posix;
import { hash, readProposal, writeImmutable } from '../learning/index.mjs';

const commitPattern = /^[a-f0-9]{40}$/;
const idPattern = /^[a-f0-9]{64}$/;
export const checkIds = Object.freeze([
  'evidence', 'generalization', 'instructions', 'scope', 'security', 'evaluation',
]);
const checkStatuses = ['pass', 'revise', 'fail', 'unknown'];

function text(value, field, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) { throw Error('Invalid ' + field); }
  return value;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

export function repositoryBaseline(cwd) {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  if (realpathSync(cwd) !== realpathSync(root)) { throw Error('Run review from repository root'); }
  const baseline = git(cwd, 'rev-parse', 'HEAD');
  if (!commitPattern.test(baseline)) { throw Error('Invalid repository baseline'); }
  if (git(cwd, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')) {
    throw Error('Review requires a clean repository; use a clean checkout, do not discard edits');
  }
  return baseline;
}

function reviewPath(state, proposalId, baselineCommit) {
  if (typeof proposalId !== 'string' || !idPattern.test(proposalId) ||
      typeof baselineCommit !== 'string' || !commitPattern.test(baselineCommit)) {
    throw Error('Invalid review identity');
  }
  return join('learning', 'reviews', proposalId + '-' + baselineCommit + '.json');
}

export function prepareReview(state, proposalId, cwd = process.cwd()) {
  const { proposal, snapshot } = readProposal(state, proposalId);
  const baselineCommit = repositoryBaseline(cwd);
  const path = reviewPath(state, proposalId, baselineCommit);
  return {
    proposalId, snapshotId: snapshot.snapshotId, baselineCommit,
    proposalPath: asStorage(state).path('learning/proposals/' + proposalId + '.json'),
    snapshotPath: asStorage(state).path('learning/snapshots/' + snapshot.snapshotId + '.json'),
    targetPath: proposal.targetPath, checkIds,
    existingReview: asStorage(state).exists(path) ? readReview(state, proposalId, baselineCommit) : null,
  };
}

function normalizeReview(proposal, snapshot, baselineCommit, input) {
  if (!input || input.proposalId !== proposal.proposalId || input.snapshotId !== proposal.snapshotId ||
      input.baselineCommit !== baselineCommit) {
    throw Error('Review does not match proposal, snapshot and current baseline');
  }
  if (Object.hasOwn(input, 'verdict') || Object.hasOwn(input, 'status')) {
    throw Error('Review verdict is derived, not supplied');
  }
  if (typeof input.independent !== 'boolean') { throw Error('Independent review attestation required'); }
  const reviewerRef = text(input.reviewerRef, 'reviewer context reference', 200);
  if (!Array.isArray(input.checks) || input.checks.length !== checkIds.length) {
    throw Error('All six review checks are required');
  }
  const byId = new Map(input.checks.map(check => [check?.id, check]));
  if (byId.size !== checkIds.length || checkIds.some(id => !byId.has(id))) {
    throw Error('Invalid or duplicate review checks');
  }
  const available = new Map();
  for (const run of snapshot.runs) {
    available.set(run.ref, run.ref);
    for (const feedback of run.feedback.items) { available.set(feedback.ref, run.ref); }
  }
  const checks = checkIds.map(id => {
    const check = byId.get(id);
    if (!checkStatuses.includes(check.status)) { throw Error('Invalid check status'); }
    const refs = check.evidenceRefs;
    if (!Array.isArray(refs) || refs.length > 50 || new Set(refs).size !== refs.length ||
        refs.some(ref => !available.has(ref))) {
      throw Error('Invalid review evidence references');
    }
    if (refs.some(ref => !refs.includes(available.get(ref)))) {
      throw Error('Review feedback requires its parent run reference');
    }
    if (id === 'evidence' && check.status === 'pass' &&
        proposal.evidenceRefs.some(ref => !refs.includes(ref))) {
      throw Error('Passing evidence review must cover all proposal references');
    }
    if (id === 'generalization' && check.status === 'pass' && refs.length === 0) {
      throw Error('Passing generalization review requires evidence');
    }
    return { id, status: check.status, evidenceRefs: refs.slice().sort(), notes: text(check.notes, 'check notes') };
  });
  const statuses = checks.map(check => check.status);
  const verdict = !input.independent ? 'INCONCLUSIVE' :
    statuses.includes('fail') ? 'REJECTED' :
      statuses.includes('revise') ? 'CHANGES_REQUIRED' :
        statuses.includes('unknown') ? 'INCONCLUSIVE' : 'PASS_FOR_EVALUATION';
  return {
    schemaVersion: 1, proposalId: proposal.proposalId, snapshotId: proposal.snapshotId, baselineCommit,
    independent: input.independent, reviewerRef, checks,
    conclusion: text(input.conclusion, 'review conclusion'), verdict,
  };
}

export function readReview(state, proposalId, baselineCommit) {
  const path = reviewPath(state, proposalId, baselineCommit);
  const stored = JSON.parse(asStorage(state).read(path));
  const { reviewId, verdict, schemaVersion, ...input } = stored;
  const { proposal, snapshot } = readProposal(state, proposalId);
  const normalized = normalizeReview(proposal, snapshot, baselineCommit, input);
  if (schemaVersion !== 1 || verdict !== normalized.verdict || reviewId !== hash(normalized)) {
    throw Error('Review integrity mismatch');
  }
  const artifact = { ...normalized, reviewId };
  // Reject noncanonical or additional fields, not just a tampered verdict.
  if (JSON.stringify(stored) !== JSON.stringify(artifact)) {
    throw Error('Invalid review artifact');
  }
  return artifact;
}

export function saveReview(state, proposalId, input, cwd = process.cwd()) {
  const { proposal, snapshot } = readProposal(state, proposalId);
  const baselineCommit = repositoryBaseline(cwd);
  const normalized = normalizeReview(proposal, snapshot, baselineCommit, input);
  const artifact = { ...normalized, reviewId: hash(normalized) };
  const path = reviewPath(state, proposalId, baselineCommit);
  writeImmutable(state, 'learning/reviews', basename(path), artifact);
  return { artifact, path: asStorage(state).path(path) };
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
      result = prepareReview(state, proposalId, root);
    } else if (action === 'record') {
      const file = option('review');
      if (!file) { throw Error('Use --review=/path/to/review.json'); }
      const { artifact, path } = saveReview(state, proposalId, JSON.parse(readFileSync(file, 'utf8')), root);
      result = { reviewId: artifact.reviewId, verdict: artifact.verdict, path };
    } else {
      throw Error('Use prepare --proposal=ID or record --proposal=ID --review=/path/to/review.json');
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write('ai-context:review: ' + (error instanceof SyntaxError ? 'Invalid JSON' : error.message) +
      '\n');
    process.exitCode = 1;
  }
}
