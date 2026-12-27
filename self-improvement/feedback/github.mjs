import { execFileSync } from 'node:child_process';
import { identity, positive, object, bounded, timestamp, shaPattern } from './validation.mjs';

function validateRepo(repo) { if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) { throw Error('Configure github.repository'); } }
function eventFor(link, type, source, status, observedAt, data) {
  return { schemaVersion: 1, ...link, type, source, status, observedAt, data };
}
function optionalLabel(value) {
  return value === undefined || value === null || value === '' ? null : bounded(value, 'GitHub metadata', 300);
}

// GitHub reports a job that never got a runner (billing, spending limit, no capacity) as a failure.
// It is recognised only by explicit evidence: no runner and an empty list of steps.
export const notStarted = job => ['failure', 'startup_failure', 'stale'].includes(job.conclusion) &&
  Array.isArray(job.steps) && job.steps.length === 0 && job.runner_id !== undefined &&
  !job.runner_id && !job.runner_name;

// Results which are neither a pass nor a failure of the code. They end the observation.
const interruptions = ['not_started', 'cancelled'];

function checkResult(check) {
  if (interruptions.includes(check.interruption)) { return check.interruption; }
  const status = check.status ?? null;
  const conclusion = check.conclusion ?? null;
  const state = check.state ?? null;
  if (state === 'SUCCESS' || (status === 'COMPLETED' && conclusion === 'SUCCESS')) { return 'passed'; }
  if (conclusion === 'CANCELLED') { return 'cancelled'; }
  if (['ERROR', 'FAILURE'].includes(state) ||
      ['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(conclusion)) {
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
      interruptions.find(result => checks.some(check => check.result === result)) ??
        (checks.length && checks.every(check => check.result === 'passed') ? 'passed' : 'unknown');
  // The completion time ties a repeated observation to the same check runs; see supersededFailures.
  const completions = checks.filter(check => interruptions.includes(check.result)).map(check => check.completedAt);
  const interruptedAt = interruptions.includes(ci) && completions.every(Boolean) ? completions.sort().at(-1) : null;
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
    eventFor(link, 'ci', 'github', ci, interruptedAt, { pr, checks }),
    eventFor(link, 'review', 'github', reviewDecision?.toLowerCase() ?? 'unknown', null, { pr, reviews }),
  ];
}

export function fetchPr(prNumber, repo, execute = execFileSync) {
  positive(prNumber, 'PR');
  validateRepo(repo);
  const fields = 'number,headRefOid,baseRefName,state,mergedAt,closedAt,reviewDecision,statusCheckRollup,reviews,url';
  const filter = '{number,headRefOid,baseRefName,state,mergedAt,closedAt,reviewDecision,url,' +
    'statusCheckRollup:[(.statusCheckRollup // [])[]|{name,context,workflowName,status,conclusion,state,detailsUrl,' +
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

// A check rollup does not say why a job failed. Read the exact job and its run attempt for every failed
// GitHub Actions check. Unreadable evidence is an error: a guessed failure would stay in history forever.
export function resolveInterruptions(snapshot, repo, execute = execFileSync) {
  validateRepo(repo);
  const api = path => {
    let output;
    try {
      output = execute('gh', ['api', '--hostname', 'github.com', `repos/${repo}/${path}`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024, timeout: 30000 });
    } catch {
      throw Error('GitHub job lookup failed; no feedback recorded');
    }
    try { return JSON.parse(output); } catch { throw Error('Invalid GitHub response'); }
  };
  const prefix = `https://github.com/${repo}/actions/runs/`.toLowerCase();
  const runs = new Map();
  // A cancelled run may also contain a job that really failed. Only a job which started after another job
  // had been cancelled (a gate running with always()) failed because of the cancellation.
  const failedByCancellation = (job, id, attempt) => {
    const key = id + ':' + attempt;
    if (!runs.has(key)) {
      const run = api(`actions/runs/${id}/attempts/${attempt}`);
      if (run.id !== id || run.run_attempt !== attempt) { throw Error('CI run evidence mismatch'); }
      const { jobs, total_count: total } = run.conclusion === 'cancelled' ?
        api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`) : { jobs: [], total_count: 0 };
      if (!Array.isArray(jobs) || jobs.length !== total) { throw Error('Incomplete CI run evidence'); }
      runs.set(key, jobs.filter(item => item.conclusion === 'cancelled').map(item => Date.parse(item.completed_at)));
    }
    return runs.get(key).some(cancelledAt => Date.parse(job.started_at) >= cancelledAt);
  };
  const statusCheckRollup = snapshot.statusCheckRollup.map(check => {
    const url = (check.detailsUrl ?? '').toLowerCase();
    const match = url.startsWith(prefix) && /^(\d+)\/job\/(\d+)(?:[?#].*)?$/.exec(url.slice(prefix.length));
    if (checkResult(check) !== 'failed' || !match) { return check; }
    const [runId, jobId] = match.slice(1).map(Number);
    const job = api('actions/jobs/' + jobId);
    if (job.id !== jobId || job.run_id !== runId || !Number.isSafeInteger(job.run_attempt)) {
      throw Error('CI job evidence mismatch');
    }
    if (notStarted(job)) { return { ...check, interruption: 'not_started' }; }
    return failedByCancellation(job, runId, job.run_attempt) ? { ...check, interruption: 'cancelled' } : check;
  });
  return { ...snapshot, statusCheckRollup };
}
