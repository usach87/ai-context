import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { asStorage } from '../storage/index.mjs';
import { archivePattern, parseTaskKey } from '../identity.mjs';
import { posix } from 'node:path';
const { join } = posix;
import { normalizeFeedback, supersededFailures } from '../feedback/normalize/index.mjs';
import { readFeedback } from '../feedback/index.mjs';
import { classifyAgentPath, legacyProtected } from '../agents/index.mjs';
import { trackingFor, interventionCount, eventKey } from '../interventions/index.mjs';

export const hash = value => createHash('sha256')
  .update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const kinds = ['instruction', 'skill', 'test', 'documentation', 'tooling', 'workflow'];
const maxRunBytes = 120000;

const compact = value => typeof value === 'string' ? value.slice(0, 350) : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const array = value => Array.isArray(value) ? value : [];
const limited = (entries, map, max = 8) => ({ count: entries.length, items: entries.slice(0, max).map(map) });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const runRef = report => `run:${report.issue}:${report.runId}`;

function readReports(state) {
  const store = asStorage(state);
  const dir = 'reports';
  const reports = [];
  let legacy = 0;
  for (const name of store.exists(dir) ? store.list(dir).sort() : []) {
    const match = name.match(archivePattern);
    if (!match) { continue; }
    const text = store.read(join(dir, name));
    const report = JSON.parse(text);
    if (!object(report) || report.issue !== parseTaskKey(match[1])) { throw Error('Invalid archive identity: ' + name); }
    if (report.schemaVersion === undefined || report.schemaVersion === 1) {
      legacy++;
      continue;
    }
    if (report.schemaVersion !== 2 || report.runId !== match[2] ||
        !Number.isFinite(Date.parse(report.recordedAt)) || !object(report.task) ||
        !object(report.outcome) || !object(report.configuration) ||
        !['passed', 'failed', 'unverified'].includes(report.outcome.verificationStatus) ||
        !Array.isArray(report.findings) || !Array.isArray(report.checks) || !Array.isArray(report.decisions)) {
      throw Error('Invalid Task Report v2: ' + name);
    }
    if (report.task.category?.startsWith('evaluation:')) { continue; }
    reports.push({ report, digest: hash(text) });
  }
  reports.sort((a, b) => Date.parse(b.report.recordedAt) - Date.parse(a.report.recordedAt) ||
    runRef(a.report).localeCompare(runRef(b.report)));
  return { reports, legacy };
}

function compactFeedback(event) {
  const base = { ref: `feedback:${event.id}`, type: compact(event.type), source: compact(event.source),
    status: compact(event.status), observedAt: compact(event.observedAt), recordedAt: compact(event.recordedAt) };
  if (event.type === 'intervention') { return { ...base, interventionTracking: event.data }; }
  if (event.source === 'github') {
    return { ...base, pr: { number: count(event.data?.pr?.number), headSha: compact(event.data?.pr?.headSha),
      ...(event.data?.pr?.reportChecksum ? { codeTreeHash: event.data.pr.codeTreeHash } : {}) },
      checks: limited(array(event.data?.checks), check => ({
        name: compact(check.name), result: compact(check.result),
      })),
      reviews: limited(array(event.data?.reviews), review => ({
        state: compact(review.state), commitSha: compact(review.commitSha),
      })),
    };
  }
  return { ...base, note: compact(event.data?.note), reference: compact(event.data?.reference) };
}

function compactReport(report, digest, feedback) {
  const task = report.task;
  const outcome = report.outcome;
  const configuration = report.configuration;
  // Derive intervention metrics only from evidence included in this bounded snapshot.
  const selectedFeedback = feedback.slice(0, 12);
  const tracked = trackingFor(report, selectedFeedback);
  return {
    ref: runRef(report), issue: report.issue, runId: report.runId, reportSha256: digest, recordedAt: report.recordedAt,
    summary: compact(report.summary), executionStatus: compact(report.status),
    category: compact(task.category), complexity: compact(task.complexity),
    configuration: { baseCommit: compact(configuration.baseCommit), model: compact(configuration.model),
      instructionsHash: compact(configuration.instructionsHash),
      ...(configuration.instructionsHashVersion ? { instructionsHashVersion: configuration.instructionsHashVersion } : {}),
      aiContextVersion: compact(configuration.aiContextVersion) },
    verificationStatus: outcome.verificationStatus,
    criteria: limited(array(task.acceptanceCriteria), item => ({
      id: compact(item.id), description: compact(item.description),
    })),
    results: limited(array(outcome.criteria), item => ({
      id: compact(item.id), status: compact(item.status),
      source: compact(item.source), evidence: compact(item.evidence),
    })),
    revisionCount: count(outcome.revisionCount), humanInterventions: count(interventionCount(report, selectedFeedback)),
    ...(tracked ? { interventionTracking: tracked } : {}),
    unresolvedFindings: count(outcome.unresolvedFindings), totalTokens: count(report.usage?.total_tokens),
    ...(report.telemetry ? { telemetry: report.telemetry } : {}),
    ...(report.codeEvidence ? { codeEvidence: report.codeEvidence } : {}),
    delegations: limited(array(report.delegations), item => ({ role: compact(item.role), scope: compact(item.scope), result: compact(item.result) })),
    findings: limited(report.findings, item => ({ id: compact(item.id), role: compact(item.role),
      summary: compact(item.summary) })),
    decisions: limited(report.decisions, item => ({ findingId: compact(item.findingId), status: compact(item.status),
      reason: compact(item.reason) })),
    checks: limited(report.checks, item => ({ name: compact(item.name), result: compact(item.result) })),
    feedback: limited(feedback, compactFeedback, 12),
  };
}

function numericStats(runs, field) {
  const known = runs.map(run => run[field]).filter(value => value !== null);
  return { known: known.length, unknown: runs.length - known.length,
    sum: known.length ? known.reduce((sum, n) => sum + n, 0) : null };
}

export function buildSnapshot(state, limit = 20, shared = null) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) { throw Error('Limit must be between 1 and 50'); }
  const { reports, legacy } = shared ?? readReports(state);
  const feedback = normalizeFeedback(shared?.feedback ?? readFeedback(state));
  if (!shared?.preserveOrder) { reports.sort((a, b) => Date.parse(b.report.recordedAt) - Date.parse(a.report.recordedAt) ||
    runRef(a.report).localeCompare(runRef(b.report))); }
  const allRefs = new Set(reports.map(({ report }) => runRef(report)));
  const runEvents = new Map();
  for (const event of feedback) {
    const ref = runRef(event);
    if (!allRefs.has(ref)) { continue; }
    const items = runEvents.get(ref) ?? [];
    items.push(event);
    runEvents.set(ref, items);
  }
  const superseded = supersededFailures(feedback);
  const runs = [];
  let runBytes = 0;
  for (const { report, digest, provenance } of reports.slice(0, limit)) {
    const events = (runEvents.get(runRef(report)) ?? []).slice().reverse();
    const run = { ...compactReport(report, digest, events), ...(provenance ? { provenance } : {}) };
    const bytes = Buffer.byteLength(JSON.stringify(run));
    if (runBytes + bytes > maxRunBytes) { break; }
    runs.push(run);
    runBytes += bytes;
  }
  const selected = new Set(runs.map(run => run.ref));
  const payload = {
    schemaVersion: 1,
    coverage: {
      ...(shared ? { source: 'project-git-reported' } : {}), archivedV2: reports.length, ignoredLegacyV1: legacy, selectedRuns: runs.length,
      excludedRuns: reports.length - runs.length, distinctIssues: new Set(runs.map(run => run.issue)).size,
      orphanFeedback: feedback.filter(event => !allRefs.has(runRef(event))).length,
      outOfWindowFeedback: feedback.filter(event => allRefs.has(runRef(event)) && !selected.has(runRef(event))).length,
      omittedFeedback: runs.reduce((n, run) => n + run.feedback.count - run.feedback.items.length, 0),
      maxTextLength: 350, runBytes, maxRunBytes,
      byteBudgetExcludedRuns: Math.min(limit, reports.length) - runs.length,
    },
    metrics: {
      verification: Object.fromEntries(['passed', 'failed', 'unverified']
        .map(status => [status, runs.filter(run => run.verificationStatus === status).length])),
      tokens: numericStats(runs, 'totalTokens'),
      revisions: numericStats(runs, 'revisionCount'),
      humanInterventions: numericStats(runs, 'humanInterventions'),
      ...(runs.some(run => run.interventionTracking) ? { distinctObservedInterventions: new Set(runs.flatMap(run =>
        (run.interventionTracking?.events ?? []).map(event => eventKey(run.issue, event.eventId)))).size } : {}),
      unresolvedFindings: numericStats(runs, 'unresolvedFindings'),
      observedCiFailures: runs.filter(run => (runEvents.get(run.ref) ?? [])
        .some(event => event.type === 'ci' && event.status === 'failed' && !superseded.has(event.id))).length,
      observedUserAcceptance: runs.filter(run => (runEvents.get(run.ref) ?? [])
        .some(event => event.type === 'user-feedback' && event.source === 'user' &&
          event.status === 'accepted')).length,
    },
    runs,
  };
  return { ...payload, snapshotId: hash(payload) };
}

export function writeImmutable(state, dir, name, value) {
  const store = asStorage(state);
  store.mkdir(dir);
  const key = join(dir, name);
  store.writeOnce(key, JSON.stringify(value, null, 2) + '\n');
  return store.path(key);
}

export function prepare(state, limit, shared = null) {
  const snapshot = buildSnapshot(state, limit, shared);
  const path = writeImmutable(state, 'learning/snapshots', snapshot.snapshotId + '.json', snapshot);
  return { snapshot, path };
}

export function readSnapshot(state, snapshotId) {
  if (!digestPattern.test(snapshotId ?? '')) { throw Error('Invalid snapshot ID'); }
  const { snapshotId: stored, ...payload } = JSON.parse(
    asStorage(state).read('learning/snapshots/' + snapshotId + '.json'));
  if (stored !== snapshotId || hash(payload) !== snapshotId || payload.schemaVersion !== 1 ||
      !Array.isArray(payload.runs)) { throw Error('Snapshot integrity mismatch'); }
  return { ...payload, snapshotId };
}

function requiredText(value, name, max = 1000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) { throw Error('Invalid ' + name); }
  return value;
}

function validateTarget(path, kind, stored, agents) {
  requiredText(path, 'targetPath', 250);
  if (!/^[a-zA-Z0-9._/-]+$/.test(path) || path.startsWith('/') ||
      path.split('/').some(part => !part || part === '.' || part === '..')) { throw Error('Unsafe targetPath'); }
  if (/(^|\/)(?:node_modules|\.git|\.ai-context|self-improvement)(?:\/|$)/.test(path) ||
      /^ai-context(?:\.|-)/.test(path) || /(^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(path) ||
      /(^|\/)bin\/ai-context\.mjs$/.test(path) ||
      (/^\.github\//.test(path) && !/^\.github\/workflows\//.test(path))) { throw Error('Protected learning infrastructure target'); }
  const agentPath = classifyAgentPath(path, agents);
  // Existing records stay readable; evaluation and activation still reject protected targets.
  if (stored ? legacyProtected(path) : agentPath?.protected) { throw Error('Protected agent configuration target; use separate manual review'); }
  let targetKind;
  if (agentPath && (!stored || kind === agentPath.type)) { targetKind = agentPath.type; }
  // The list of declared agents may have changed since the record was created.
  else if (stored && ['instruction', 'skill'].includes(kind)) { targetKind = kind; }
  else if (path.startsWith('.github/workflows/')) { targetKind = 'workflow'; }
  else if (path.split('/').includes('tests') || /(?:\.test|_test)\.[a-z]+$/.test(path)) { targetKind = 'test'; }
  else if (path.endsWith('.md')) { targetKind = 'documentation'; }
  else if (/\.(?:mjs|js|ts|sh|py)$/.test(path)) { targetKind = 'tooling'; }
  if (targetKind !== kind) { throw Error('Proposal kind does not match target path'); }
  return path;
}

export function normalizeProposal(snapshot, input, { stored = false, agents } = {}) {
  if (!object(input) || (input.status !== undefined && input.status !== 'PROPOSED')) {
    throw Error('Only PROPOSED artifacts are allowed');
  }
  const { kind, scope } = input;
  if (!kinds.includes(kind) || !['recurring', 'single-incident'].includes(scope)) {
    throw Error('Invalid proposal kind/scope');
  }
  const refs = input.evidenceRefs;
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 20 || new Set(refs).size !== refs.length) {
    throw Error('Invalid or duplicate evidence references');
  }
  const refToRun = new Map();
  for (const run of snapshot.runs) {
    refToRun.set(run.ref, run);
    for (const feedback of run.feedback.items) { refToRun.set(feedback.ref, run); }
  }
  if (refs.some(ref => !refToRun.has(ref)) || !refs.some(ref => ref.startsWith('run:'))) {
    throw Error('Evidence references must point to the snapshot, including at least one run');
  }
  const referencedRuns = new Set(refs.filter(ref => ref.startsWith('run:')));
  if (refs.some(ref => ref.startsWith('feedback:') && !referencedRuns.has(refToRun.get(ref).ref))) {
    throw Error('Include the parent run reference for each feedback item');
  }
  const distinctIssues = new Set([...referencedRuns].map(ref => refToRun.get(ref).issue)).size;
  if (scope === 'recurring' && (distinctIssues < 2 || snapshot.coverage.distinctIssues < 5)) {
    throw Error('Recurring proposals require two cited issues and a corpus of at least five distinct issues');
  }
  if (scope === 'single-incident' && (distinctIssues !== 1 || !['test', 'tooling', 'documentation'].includes(kind))) {
    throw Error('Single incidents may only propose a scoped test, tooling or documentation improvement');
  }
  const targetPath = validateTarget(input.targetPath, kind, stored, agents);
  if (!Array.isArray(input.evaluations) || input.evaluations.length < 1 || input.evaluations.length > 5) {
    throw Error('Provide one to five evaluation ideas');
  }
  return {
    schemaVersion: 1, status: 'PROPOSED', snapshotId: snapshot.snapshotId, kind, scope,
    evidenceRefs: refs.slice().sort(), distinctIssues, title: requiredText(input.title, 'title', 200),
    observation: requiredText(input.observation, 'observation'),
    hypothesis: requiredText(input.hypothesis, 'hypothesis'),
    uncertainty: requiredText(input.uncertainty, 'uncertainty'), targetPath,
    proposedChange: requiredText(input.proposedChange, 'proposedChange'),
    expectedEffect: requiredText(input.expectedEffect, 'expectedEffect'),
    risks: requiredText(input.risks, 'risks'),
    evaluations: input.evaluations.map(item => ({
      task: requiredText(item?.task, 'evaluation task', 500),
      criterion: requiredText(item?.criterion, 'evaluation criterion', 500),
      regression: requiredText(item?.regression, 'regression check', 500),
    })),
  };
}

export function saveProposal(state, snapshotId, input, agents) {
  const proposal = normalizeProposal(readSnapshot(state, snapshotId), input, { agents });
  const proposalId = hash(proposal);
  const artifact = { ...proposal, proposalId };
  const path = writeImmutable(state, 'learning/proposals', proposalId + '.json', artifact);
  return { artifact, path };
}

export function readProposal(state, proposalId) {
  if (typeof proposalId !== 'string' || !digestPattern.test(proposalId)) { throw Error('Invalid proposal ID'); }
  const path = 'learning/proposals/' + proposalId + '.json';
  const { proposalId: stored, ...payload } = JSON.parse(asStorage(state).read(path));
  if (stored !== proposalId || hash(payload) !== proposalId) { throw Error('Proposal integrity mismatch'); }
  const snapshot = readSnapshot(state, payload.snapshotId);
  const normalized = normalizeProposal(snapshot, payload, { stored: true });
  if (JSON.stringify(normalized) !== JSON.stringify(payload)) { throw Error('Invalid proposal artifact'); }
  return { proposal: { ...normalized, proposalId }, snapshot };
}

function option(name) {
  return process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

export async function runCli({ root, config, store: state }) {
  try {
    const action = process.argv[2];
    if (action === 'prepare') {
      const limit = option('limit') ? Number(option('limit')) : 20;
      const project = { root, config, store: state };
      let shared = null, sourceCommit;
      if (config.storage.project?.enabled) {
        const { readCommittedRecords } = await import('../triggers/base.mjs');
        const { execFileSync } = await import('node:child_process');
        const { committedEvidence } = await import('./portable.mjs');
        sourceCommit = execFileSync('git', ['rev-parse','HEAD'], { cwd: root, encoding: 'utf8' }).trim();
        // Retain the existing clean shared-evidence precondition, then bind the exact commit.
        new (await import('../storage/project-storage.mjs')).ProjectStorage(project).evidence();
        // Read only committed records, never overlay unreviewed working-tree artifacts.
        shared = committedEvidence(readCommittedRecords(root, config.projectId, sourceCommit).records);
      }
      const { snapshot, path } = prepare(state, limit, shared);
      const recipe = shared ? (await import('./portable.mjs')).saveRecipe(project, snapshot, sourceCommit, 'head', limit) : {};
      const result = { snapshotId: snapshot.snapshotId, path, coverage: snapshot.coverage, ...recipe };
      process.stdout.write(JSON.stringify(result) + '\n');
    } else if (['status','restore'].includes(action)) {
      const { portableStatus, restoreProposal } = await import('./portable.mjs');
      const project = { root, config, store: state };
      const result = action === 'status' ? portableStatus(project, option('proposal')) :
        restoreProposal(project, option('proposal'), option('recipe'));
      process.stdout.write(JSON.stringify(result) + '\n');
    } else if (['adopt', 'adoption-result', 'adoptions'].includes(action)) {
      const { saveAdoption, saveAdoptionResult, listAdoptions } = await import('./adoption/index.mjs');
      const project = { root, config, store: state };
      const file = name => {
        if (!option(name)) { throw Error('Use --' + name + '=/path/to/' + name + '.json'); }
        return JSON.parse(readFileSync(option(name), 'utf8'));
      };
      let result;
      if (action === 'adoptions') { result = listAdoptions(project); }
      else if (action === 'adopt') { result = saveAdoption(project, option('proposal'), file('adoption')); }
      else { result = saveAdoptionResult(project, option('adoption'), file('result')); }
      process.stdout.write(JSON.stringify(result) + '\n');
    } else if (action === 'propose') {
      const path = option('proposal');
      if (!path) { throw Error('Use --proposal=/path/to/proposal.json'); }
      const result = saveProposal(state, option('snapshot'), JSON.parse(readFileSync(path, 'utf8')), config.agents);
      process.stdout.write(JSON.stringify({ proposalId: result.artifact.proposalId, path: result.path }) + '\n');
    } else {
      throw Error('Use prepare [--limit=20] or propose --snapshot=ID --proposal=/path/to/proposal.json, status|restore --proposal=ID [--recipe=ID], ' +
        'adopt --proposal=ID --adoption=FILE, adoption-result --adoption=ID --result=FILE or adoptions');
    }
  } catch (error) {
    process.stderr.write('ai-context:learning: ' + (error instanceof SyntaxError ? 'Invalid JSON' : error.message) + '\n');
    process.exitCode = 1;
  }
}
