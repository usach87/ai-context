import { execFileSync } from 'node:child_process';
import { identity, positive, object, bounded, timestamp, shaPattern } from './validation.mjs';

function validateRepo(repo) { if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) { throw Error('Configure github.repository'); } }
function eventFor(link, type, source, status, observedAt, data) {
  return { schemaVersion: 1, ...link, type, source, status, observedAt, data };
}
function optionalLabel(value) {
  return value === undefined || value === null || value === '' ? null : bounded(value, 'GitHub metadata', 300);
}

function checkResult(check) {
  const status = check.status ?? null;
  const conclusion = check.conclusion ?? null;
  const state = check.state ?? null;
  if (state === 'SUCCESS' || (status === 'COMPLETED' && conclusion === 'SUCCESS')) { return 'passed'; }
  if (['ERROR', 'FAILURE'].includes(state) ||
      ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(conclusion)) {
    return 'failed';
  }
  if (state === 'PENDING' || state === 'EXPECTED' || (status && status !== 'COMPLETED')) { return 'pending'; }
  if (conclusion === 'SKIPPED' || conclusion === 'NEUTRAL') { return 'skipped'; }
  return 'unknown';
}

export function githubEvents(issue, runId, prNumber, expectedHead, snapshot, repo) {
  const link = identity(issue, runId);
  validateRepo(repo);
  positive(prNumber, 'PR');
  if (!shaPattern.test(expectedHead ?? '')) { throw Error('Expected full PR head SHA is required'); }
  object(snapshot, 'PR snapshot');
  if (snapshot.number !== prNumber || snapshot.headRefOid !== expectedHead ||
      snapshot.url !== `https://github.com/${repo}/pull/${prNumber}`) {
    throw Error('PR repository, number or head SHA mismatch; no feedback recorded');
  }
  if (!['OPEN', 'CLOSED', 'MERGED'].includes(snapshot.state)) { throw Error('Unknown PR state'); }
  if (!Array.isArray(snapshot.statusCheckRollup) || !Array.isArray(snapshot.reviews)) {
    throw Error('Incomplete GitHub snapshot');
  }
  const pr = { repository: repo, number: prNumber, headSha: expectedHead,
    url: `https://github.com/${repo}/pull/${prNumber}` };
  const checks = snapshot.statusCheckRollup.map(check => {
    object(check, 'check');
    return {
      name: bounded(check.name ?? check.context, 'check name', 300),
      workflow: optionalLabel(check.workflowName),
      status: optionalLabel(check.status),
      conclusion: optionalLabel(check.conclusion),
      state: optionalLabel(check.state),
      startedAt: timestamp(check.startedAt),
      completedAt: timestamp(check.completedAt),
      result: checkResult(check),
    };
  }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const ci = checks.some(check => check.result === 'failed') ? 'failed' :
    checks.some(check => check.result === 'pending') ? 'pending' :
      checks.length && checks.every(check => check.result === 'passed') ? 'passed' : 'unknown';
  const reviews = snapshot.reviews.map(review => {
    object(review, 'review');
    if (!['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'].includes(review.state)) {
      throw Error('Unknown GitHub review state');
    }
    return {
      id: bounded(review.id, 'review ID', 200),
      state: review.state,
      submittedAt: timestamp(review.submittedAt),
      commitSha: shaPattern.test(review.commit?.oid ?? '') ? review.commit.oid : null,
    };
  }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const reviewDecision = snapshot.reviewDecision || null;
  if (reviewDecision && !['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(reviewDecision)) {
    throw Error('Unknown GitHub review decision');
  }
  const mergedAt = timestamp(snapshot.mergedAt);
  const closedAt = timestamp(snapshot.closedAt);
  return [
    eventFor(link, 'pr-state', 'github', snapshot.state.toLowerCase(), mergedAt ?? closedAt, { pr }),
    eventFor(link, 'ci', 'github', ci, null, { pr, checks }),
    eventFor(link, 'review', 'github', reviewDecision?.toLowerCase() ?? 'unknown', null, { pr, reviews }),
  ];
}

export function fetchPr(prNumber, repo, execute = execFileSync) {
  positive(prNumber, 'PR');
  validateRepo(repo);
  const fields = 'number,headRefOid,baseRefName,state,mergedAt,closedAt,reviewDecision,statusCheckRollup,reviews,url';
  const filter = '{number,headRefOid,baseRefName,state,mergedAt,closedAt,reviewDecision,url,' +
    'statusCheckRollup:[(.statusCheckRollup // [])[]|{name,context,workflowName,status,conclusion,state,' +
    'startedAt,completedAt}],' +
    'reviews:[(.reviews // [])[]|{id,state,submittedAt,commit:{oid:.commit.oid}}]}';
  let output;
  try {
    output = execute('gh', ['pr', 'view', String(prNumber), '--repo', repo, '--json', fields, '--jq', filter],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024, timeout: 30000 });
  } catch {
    throw Error('GitHub lookup failed; check gh authentication and repository access');
  }
  try {
    return JSON.parse(output);
  } catch {
    throw Error('Invalid GitHub response');
  }
}
