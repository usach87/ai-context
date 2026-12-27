import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { asStorage } from '../storage/index.mjs';
import { archivePattern, parseTaskKey } from '../identity.mjs';
import { version } from '../version.mjs';
import { posix } from 'node:path';
const { join } = posix;
import { history } from '../activation/index.mjs';
import { hash, writeImmutable } from '../learning/index.mjs';
import { readFeedback } from '../feedback/index.mjs';
import { supersededFailures } from '../feedback/normalize/index.mjs';
import { normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { sumUsage } from '../reporting/index.mjs';
import { readBaselineConfig } from '../config.mjs';
import { sourcePolicy, readSource, sharedEvidence, reportedTokens, selectionEvidence, monitoringHistory } from './shared.mjs';

const day = 86400000;
const windowDays = 30;
const followupDays = 7;
const minIssues = 5;
const minCoverage = 0.8;
const digest = /^[a-f0-9]{64}$/;
const sha = /^[a-f0-9]{40}$/;
const metricNames = ['success', 'tokens', 'revisions', 'interventions', 'unresolved', 'ciFailure'];
const primaryMetrics = ['success', 'revisions', 'interventions', 'unresolved'];
const rates = ['success', 'ciFailure'];
const nullableCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function time(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) { throw Error('Invalid timestamp'); }
  return Date.parse(value);
}

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) { throw Error('Invalid cohort label'); }
  return value;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });
}

function gitText(cwd, ...args) {
  return git(cwd, ...args).toString('utf8').trim();
}

function ancestor(cwd, base, head) {
  try {
    git(cwd, 'merge-base', '--is-ancestor', base, head);
    return true;
  } catch (error) {
    if (error.status === 1) { return false; }
    throw error;
  }
}

function treeEntry(cwd, commit, target) {
  return gitText(cwd, 'ls-tree', commit, '--', target);
}

// Mirror the clean tracked-file portion of Task Report v2's working-tree fingerprint.
export function instructionHash(cwd, commit) {
  if (!sha.test(commit)) { throw Error('Invalid commit'); }
  const paths = git(cwd, 'ls-tree', '-r', '--name-only', '-z', commit).toString('utf8').split('\0')
    .filter(path => /(^|\/)AGENTS\.md$/.test(path) ||
      /(^|\/)(?:\.agents|\.codex)\/skills\/.*\/SKILL\.md$/.test(path)).sort();
  const result = createHash('sha256');
  for (const path of paths) {
    const content = git(cwd, 'show', commit + ':' + path);
    result.update(JSON.stringify([path, createHash('sha256').update(content).digest('hex')]));
  }
  return paths.length ? result.digest('hex') : null;
}

function activationContext(state, proposalId, cwd) {
  const { identity, events } = history(state, proposalId, cwd);
  const event = events.find(item => item.stage === 'activated');
  const decision = events.find(item => item.stage === 'decision');
  const pr = events.find(item => item.stage === 'pr');
  const ready = events.find(item => item.eventId === event?.data.readyId && item.stage.startsWith('ready-'));
  if (!event || decision?.data.decision !== 'APPROVED' || events.some(item => item.stage === 'cancelled') ||
      !pr || !ready || pr.data.decisionId !== decision.eventId || ready.data.prEventId !== pr.eventId ||
      event.data.prEventId !== pr.eventId || event.data.number !== pr.data.number) {
    throw Error('Verified activation chain required');
  }
  const { mergeCommit, mergedAt, observedMain } = event.data;
  if (![mergeCommit, observedMain].every(value => sha.test(value)) ||
      gitText(cwd, 'rev-parse', mergeCommit + '^{tree}') !== identity.candidateTree ||
      !ancestor(cwd, mergeCommit, observedMain) ||
      time(ready.data.checkedAt) > time(mergedAt) + 999 || time(ready.data.ci.completedAt) > time(mergedAt)) {
    throw Error('Activation merge or CI evidence mismatch');
  }
  const parents = gitText(cwd, 'rev-list', '--parents', '-n', '1', mergeCommit).split(' ');
  if (parents[1] !== identity.baselineCommit || ![2, 3].includes(parents.length) ||
      (parents.length === 3 && parents[2] !== identity.candidateCommit)) { throw Error('Activation parent mismatch'); }
  const rollback = events.find(item => item.stage === 'rolled-back');
  if (rollback) {
    const plan = events.find(item => item.eventId === rollback.data.planId && item.stage.startsWith('rollback-plan-'));
    const reverted = rollback.data.mergeCommit;
    // New rollback receipts require the exact pre-merge approval and readiness chain.
    if (rollback.data.decisionId || rollback.data.readyId) {
      const decision = events.find(item => item.eventId === rollback.data.decisionId && item.stage.startsWith('rollback-decision-'));
      const ready = events.find(item => item.eventId === rollback.data.readyId && item.stage.startsWith('rollback-ready-'));
      if (!decision || !ready || decision.data.planId !== plan?.eventId || decision.data.head !== rollback.data.head ||
          ready.data.decisionId !== decision.eventId || ready.data.head !== rollback.data.head ||
          ready.data.number !== rollback.data.number || JSON.stringify(ready.data.ci) !== JSON.stringify(rollback.data.ci) ||
          time(ready.data.checkedAt) > time(rollback.data.mergedAt) + 999) { throw Error('Rollback approval chain mismatch'); }
    }
    if (!plan || plan.data.activationId !== event.eventId || rollback.data.activationId !== event.eventId ||
        !sha.test(reverted) || !sha.test(rollback.data.observedMain) ||
        !ancestor(cwd, mergeCommit, reverted) || !ancestor(cwd, reverted, rollback.data.observedMain) ||
        treeEntry(cwd, reverted, identity.targetPath) !==
          treeEntry(cwd, identity.baselineCommit, identity.targetPath) ||
        time(rollback.data.mergedAt) <= time(mergedAt)) { throw Error('Rollback activation mismatch'); }
  }
  return { identity, event, rollback };
}

function dir(state, name) {
  return join('learning', 'monitoring', name);
}

function readPlan(state, activationId) {
  if (!digest.test(activationId)) { throw Error('Invalid activation ID'); }
  const { planId, ...payload } = JSON.parse(asStorage(state).read(join(dir(state, 'plans'), activationId + '.json')));
  if (payload.schemaVersion !== 1 || payload.activationId !== activationId || hash(payload) !== planId) {
    throw Error('Monitoring plan integrity mismatch');
  }
  return { ...payload, planId };
}

export function prepareMonitoring(state, proposalId, input, cwd = process.cwd(), now = new Date().toISOString()) {
  const { identity, event, rollback } = activationContext(state, proposalId, cwd);
  const activationId = event.eventId;
  const config = readBaselineConfig(cwd, identity.baselineCommit);
  const source = sourcePolicy(config);
  const cohort = { category: label(input.category), complexity: label(input.complexity), model: label(input.model) };
  const primaryMetric = input.primaryMetric ?? 'success';
  if (cohort.category.startsWith('evaluation:') || !primaryMetrics.includes(primaryMetric)) {
    throw Error('Invalid category or primary metric');
  }
  const file = join(dir(state, 'plans'), activationId + '.json');
  if (asStorage(state).exists(file)) {
    const plan = readPlan(state, activationId);
    if (JSON.stringify(plan.cohort) !== JSON.stringify(cohort) || plan.primaryMetric !== primaryMetric ||
        JSON.stringify(plan.source ?? null) !== JSON.stringify(source)) {
      throw Error('Immutable monitoring plan conflict');
    }
    return plan;
  }
  const start = time(now);
  const merged = time(event.data.mergedAt);
  if (rollback || start < merged) { throw Error('Activation is rolled back or not yet effective'); }
  const baseline = identity.baselineCommit;
  const activated = event.data.mergeCommit;
  const sourceAtPrepare = source ? readSource(cwd, config, source, { activation: activated }).commit : null;
  const instructionHashes = { baseline: instructionHash(cwd, baseline), post: instructionHash(cwd, activated) };
  if (!instructionHashes.baseline || !instructionHashes.post) {
    throw Error('Missing tracked instruction fingerprint');
  }
  const payload = {
    schemaVersion: 1, aiContextVersion: version, activationId, proposalId, identity, cohort, primaryMetric,
    mergeCommit: activated, instructionHashes, preparedAt: now,
    windows: { baseline: [new Date(merged - windowDays * day).toISOString(), event.data.mergedAt],
      post: [now, new Date(start + windowDays * day).toISOString()] },
    followupDays, minIssues, minCoverage, rateThreshold: 0.1, relativeThreshold: 0.1,
    ...(source ? { source, sourceAtPrepare } : {}),
  };
  const plan = { ...payload, planId: hash(payload) };
  writeImmutable(state, dir(state, 'plans'), activationId + '.json', plan);
  return plan;
}

function readReports(state) {
  const store = asStorage(state);
  const path = 'reports';
  const results = [];
  let legacy = 0;
  for (const name of store.exists(path) ? store.list(path).sort() : []) {
    const match = name.match(archivePattern);
    if (!match) { continue; }
    const text = store.read(join(path, name));
    const report = JSON.parse(text);
    if (report.issue !== parseTaskKey(match[1])) { throw Error('Archive identity mismatch'); }
    if (report.schemaVersion === 1 || report.schemaVersion === undefined) { legacy++; continue; }
    if (report.schemaVersion !== 2 || report.runId !== match[2]) { throw Error('Archive version or run ID mismatch'); }
    results.push({ report, reportSha256: hash(text) });
  }
  return { results, legacy };
}

function exposure(plan, report, arm, cwd) {
  const commit = report.configuration?.baseCommit;
  if (!sha.test(commit ?? '') || report.configuration.instructionsHash !== plan.instructionHashes[arm]) {
    return false;
  }
  const { baselineCommit, targetPath } = plan.identity;
  const version = arm === 'baseline' ? baselineCommit : plan.mergeCommit;
  try {
    if (!(arm === 'baseline' ? ancestor(cwd, commit, version) : ancestor(cwd, version, commit))) { return false; }
    if (treeEntry(cwd, commit, targetPath) !== treeEntry(cwd, version, targetPath) ||
        instructionHash(cwd, commit) !== plan.instructionHashes[arm]) { return false; }
    // A changed-then-restored target is not continuous exposure.
    if (arm === 'post' && gitText(cwd, 'log', '--full-history', '--format=%H',
      version + '..' + commit, '--', targetPath)) { return false; }
    return true;
  } catch {
    return false;
  }
}

function tokenEvidence(state, report) {
  const store = asStorage(state);
  const path = join('events', 'issue-' + report.issue + '-run-' + report.runId + '.jsonl');
  if (!store.exists(path)) { return { tokens: null, eventsHash: null }; }
  const raw = store.read(path);
  if (raw && !raw.endsWith('\n')) { throw Error('Incomplete token archive'); }
  const events = raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
  if (events.length !== report.eventCount || events.some(event => event.type !== 'token_usage_record')) {
    throw Error('Token archive mismatch');
  }
  const usage = events.length ? sumUsage(events) : null;
  if (JSON.stringify(usage) !== JSON.stringify(report.usage)) { throw Error('Report usage mismatch'); }
  return { tokens: nullableCount(usage?.total_tokens), eventsHash: hash(raw) };
}

function metricRow(report, events, tokens, shared = false) {
  const task = normalizeTask(report.task);
  const outcome = normalizeOutcome(task, report.outcome);
  if (JSON.stringify(outcome) !== JSON.stringify(report.outcome)) { throw Error('Report outcome mismatch'); }
  // Shared success requires reported test/CI/user evidence, not only agent self-assessment.
  // Explicit negative user feedback is a quality signal; merge itself is not acceptance.
  const objective = item => ['test','ci','user'].includes(item.source);
  const rejected = events.some(item => item.type === 'user-feedback' && item.source === 'user' &&
    ['rejected','needs-changes'].includes(item.status));
  const success = shared ?
    rejected || outcome.criteria.some(item => item.status === 'failed' && objective(item)) ? 0 :
      outcome.verificationStatus === 'passed' && report.status === 'completed' && outcome.criteria.every(objective) ? 1 : null :
    outcome.verificationStatus === 'passed' && report.status === 'completed' ? 1 :
      outcome.verificationStatus === 'failed' ? 0 : null;
  const ci = events.filter(event => event.type === 'ci' && event.source === 'github');
  const superseded = supersededFailures(ci);
  const ciFailure = ci.some(event => event.status === 'failed' && !superseded.has(event.id)) ? 1 :
    ci.some(event => event.status === 'passed') ? 0 : null;
  return { success, tokens,
    revisions: outcome.revisionCount, interventions: outcome.humanInterventions,
    unresolved: outcome.unresolvedFindings, ciFailure,
    confirmedRegression: events.some(event => event.type === 'regression' && event.status === 'confirmed'),
    observedRegressionFeedback: events.some(event => event.type === 'regression'),
    accepted: events.some(event => event.type === 'user-feedback' && event.source === 'user' &&
      event.status === 'accepted') };
}

function summarize(rows) {
  const metrics = Object.fromEntries(metricNames.map(name => {
    const known = rows.map(row => row.metrics[name]).filter(value => value !== null);
    return [name, { known: known.length, unknown: rows.length - known.length,
      mean: known.length ? known.reduce((sum, n) => sum + n, 0) / known.length : null }];
  }));
  return { issues: rows.length, metrics,
    confirmedRegressionIssues: rows.filter(row => row.metrics.confirmedRegression).length,
    regressionFeedbackIssues: rows.filter(row => row.metrics.observedRegressionFeedback).length,
    observedAcceptanceIssues: rows.filter(row => row.metrics.accepted).length };
}

function comparison(plan, baseline, post, name) {
  const a = baseline.metrics[name];
  const b = post.metrics[name];
  if (a.known < plan.minIssues || b.known < plan.minIssues ||
      a.known / baseline.issues < plan.minCoverage || b.known / post.issues < plan.minCoverage) {
    return { status: 'INSUFFICIENT_DATA', delta: null };
  }
  const delta = b.mean - a.mean;
  const threshold = rates.includes(name) ? plan.rateThreshold :
    a.mean === 0 ? 0 : a.mean * plan.relativeThreshold;
  const meaningful = delta !== 0 && Math.abs(delta) >= threshold - 1e-12;
  const better = name === 'success' ? delta > 0 : delta < 0;
  return { status: meaningful ? (better ? 'IMPROVED' : 'DEGRADED') : 'STABLE', delta };
}

export function measureMonitoring(state, proposalId, cwd = process.cwd(), now = new Date().toISOString()) {
  const { identity, event, rollback } = activationContext(state, proposalId, cwd);
  const plan = readPlan(state, event.eventId);
  const asOf = time(now);
  if (asOf < time(plan.preparedAt)) { throw Error('Analysis precedes plan'); }
  const endPost = Math.min(time(plan.windows.post[1]), rollback ? time(rollback.data.mergedAt) : Infinity);
  const shared = plan.source ? sharedEvidence(cwd, readBaselineConfig(cwd, identity.baselineCommit),
    plan.source, { activation: event.data.mergeCommit, rollback: rollback?.data.mergeCommit, preparedCommit: plan.sourceAtPrepare }) : null;
  const { results, legacy } = shared ?? readReports(state);
  const feedback = shared?.feedback ?? readFeedback(state);
  const groups = { baseline: [], post: [] };
  const excluded = { legacy, category: 0, configuration: 0, window: 0, immature: 0,
    exposure: 0, duplicateIssue: 0, overlappingIssue: 0, ...(shared?.excluded ?? {}) };
  for (const { report, reportSha256 } of results) {
    if (report.source !== 'interactive-session' || report.task?.category !== plan.cohort.category ||
        report.task?.complexity !== plan.cohort.complexity) { excluded.category++; continue; }
    if (report.configuration?.aiContextVersion !== plan.aiContextVersion ||
        report.configuration?.model !== plan.cohort.model) { excluded.configuration++; continue; }
    if (!report.startedAt || !report.recordedAt) { excluded.window++; continue; }
    const start = time(report.startedAt);
    const end = time(report.recordedAt);
    if (end < start) { throw Error('Report chronology mismatch'); }
    if (end > asOf) { excluded.window++; continue; }
    const arm = ['baseline', 'post'].find(name => start >= time(plan.windows[name][0]) &&
      start < (name === 'post' ? endPost : time(plan.windows[name][1])) &&
      end < (name === 'post' ? endPost : time(plan.windows[name][1])));
    if (!arm) { excluded.window++; continue; }
    const cutoff = end + plan.followupDays * day;
    const matches = exposure(plan, report, arm, cwd);
    if (!matches) { excluded.exposure++; }
    // Keep in-window runs even when unverified/immature, to avoid choosing a favorable retry.
    groups[arm].push({ report, reportSha256, start, cutoff, matches });
  }
  const baselineIssues = new Set(groups.baseline.map(row => row.report.issue));
  const postIssues = new Set(groups.post.map(row => row.report.issue));
  const overlap = new Set([...baselineIssues].filter(issue => postIssues.has(issue)));
  excluded.overlappingIssue = overlap.size;
  const selected = {};
  for (const arm of ['baseline', 'post']) {
    const seen = new Set();
    selected[arm] = [];
    groups[arm].sort((a, b) => a.start - b.start || a.report.runId.localeCompare(b.report.runId));
    for (const row of groups[arm]) {
      const { report, reportSha256, cutoff } = row;
      if (overlap.has(report.issue)) { continue; }
      if (seen.has(report.issue)) { excluded.duplicateIssue++; continue; }
      seen.add(report.issue);
      if (!row.matches) { continue; }
      if (cutoff > asOf) { excluded.immature++; continue; }
      const events = feedback.filter(item => item.issue === report.issue && item.runId === report.runId &&
        time(item.recordedAt) >= time(report.recordedAt) && time(item.recordedAt) <= asOf &&
        (shared ? time(item.observedAt ?? item.recordedAt) >= row.start &&
          time(item.observedAt ?? item.recordedAt) <= cutoff &&
          time(item.observedAt ?? item.recordedAt) <= time(item.recordedAt) :
          time(item.recordedAt) <= cutoff && (!item.observedAt || (time(item.observedAt) >= row.start && time(item.observedAt) <= cutoff))));
      let tokenObservation;
      try { tokenObservation = shared ? reportedTokens(report) : tokenEvidence(state, report); }
      catch { tokenObservation = { tokens: null, eventsHash: null }; }
      const { tokens, eventsHash } = tokenObservation;
      selected[arm].push({ issue: report.issue, runId: report.runId, reportSha256, eventsHash,
        feedbackIds: events.map(item => item.id).sort(), metrics: metricRow(report, events, tokens, Boolean(shared)) });
    }
  }
  const baseline = summarize(selected.baseline);
  const post = summarize(selected.post);
  const comparisons = Object.fromEntries(metricNames.map(name => [name, comparison(plan, baseline, post, name)]));
  const guarded = ['success', 'ciFailure', 'unresolved', ...(shared ? ['revisions','interventions'] : [])].some(name => comparisons[name].status === 'DEGRADED');
  // Old token-centric plans may still be inspected, but token changes are diagnostics only.
  const primary = comparisons[plan.primaryMetric === 'tokens' ? 'success' : plan.primaryMetric].status;
  const status = guarded || primary === 'DEGRADED' ? 'DEGRADED' :
    comparisons.success.status === 'INSUFFICIENT_DATA' ||
      post.confirmedRegressionIssues > 0 ? 'INSUFFICIENT_DATA' : primary;
  const recommendation = rollback ? 'ACTIVATION_ALREADY_ROLLED_BACK' :
    status === 'DEGRADED' ? 'REVIEW_AND_CONSIDER_MANUAL_ROLLBACK' :
    post.confirmedRegressionIssues ? 'REVIEW_CONFIRMED_REGRESSIONS' :
      status === 'INSUFFICIENT_DATA' ? 'COLLECT_MORE_COMPARABLE_REPORTS' : 'CONTINUE_MONITORING';
  const payload = { schemaVersion: 1, planId: plan.planId, activationId: event.eventId,
    asOf: now, rolledBack: Boolean(rollback), rollbackEventId: rollback?.eventId ?? null,
    postWindowEnd: new Date(endPost).toISOString(), windowComplete: asOf >= endPost + plan.followupDays * day,
    status, recommendation, baseline, post, comparisons, excluded, selected,
    ...(shared ? { evidence: selectionEvidence(plan.source, shared.commit, selected) } : {}) };
  const result = { ...payload, resultId: hash(payload) };
  writeImmutable(state, dir(state, 'results'), result.resultId + '.json', result);
  return result;
}

function option(name) {
  return process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
}

export function runCli({ root, config, store: state }) {
  try {
    const proposalId = option('proposal');
    let result;
    if (process.argv[2] === 'prepare') {
      result = prepareMonitoring(state, proposalId, { category: option('category'), complexity: option('complexity'),
        model: option('model'), primaryMetric: option('metric') }, root);
    } else if (process.argv[2] === 'history') {
      result = monitoringHistory({ root, config, store: state }, proposalId,
        option('limit') === undefined ? 20 : Number(option('limit')));
    } else if (process.argv[2] === 'measure') {
      result = measureMonitoring(state, proposalId, root);
    } else {
      throw Error('Use prepare|measure --proposal=ID or history [--proposal=ID --limit=20]');
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('ai-context:monitoring: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
