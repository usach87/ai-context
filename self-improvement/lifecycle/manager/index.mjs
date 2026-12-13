import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { captureCodeEvidence } from '../../feedback/code-evidence.mjs';
import { taskKey } from '../../identity.mjs';
import { version } from '../../version.mjs';
import { mergeEvents, normalizeIntervention, normalizeTracking } from '../../interventions/index.mjs';
import { isReportMode, resolveReportMode, sessionForMode } from '../../telemetry/provider/index.mjs';
import { normalizeTask, normalizeOutcome, readArchivedRun } from '../../reporting/report-v2/index.mjs';
import { executeReport, completePreparedRun, validateDetails } from '../../reporting/index.mjs';
import { ProjectStorage, prepareExport } from '../../storage/project-storage.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = () => new Date().toISOString();
const states = ['STARTING', 'RUNNING', 'FINALIZED', 'PREVIEWED', 'EXPORTED', 'VALIDATED', 'ABANDONING', 'ABANDONED'];
const allowed = {
  STARTING: ['RUNNING', 'ABANDONING'],
  RUNNING: ['FINALIZED', 'ABANDONING'],
  FINALIZED: ['PREVIEWED'],
  PREVIEWED: ['PREVIEWED', 'EXPORTED'],
  EXPORTED: ['PREVIEWED', 'EXPORTED', 'VALIDATED'],
  VALIDATED: ['PREVIEWED', 'EXPORTED', 'VALIDATED'],
  ABANDONING: ['ABANDONED'],
  ABANDONED: [],
};
const json = value => JSON.stringify(value, null, 2) + '\n';
const ownerRoles = new Set(['owner', 'user']);

// Advisory only: finish never fails on these, and they are not stored in the report.
export function interventionWarnings(details) {
  const outcome = details.outcome ?? {};
  const tracking = outcome.interventionTracking;
  const warnings = [];
  if (tracking === undefined && outcome.humanInterventions == null) {
    warnings.push({ code: 'intervention-tracking-missing',
      message: 'No intervention tracking was supplied. Record corrective user events with task intervention ' +
        'and pass outcome.interventionTracking (partial unless the whole run was observed).' });
  }
  const findings = (details.findings ?? []).filter(item => ownerRoles.has(item.role.trim().toLowerCase()));
  if (findings.length && !(tracking?.events?.length) && !(outcome.humanInterventions > 0)) {
    warnings.push({ code: 'owner-finding-without-intervention', findingIds: findings.map(item => item.id),
      message: 'Findings raised by the owner or user have no intervention event. If they correct agent work ' +
        '(defect, rejected implementation, incorrect result), record task intervention before finish; ' +
        'plan approval, option choice, new scope and a change of the owner\'s own earlier preference ' +
        'without an agent error are not interventions.' });
  }
  return warnings;
}
const git = (root, args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

function checkout(root) {
  const worktree = realpathSync(root);
  let gitRoot;
  try { gitRoot = git(root, ['rev-parse', '--show-toplevel']); }
  catch { return { worktree, branch: null, detached: null }; }
  if (realpathSync(gitRoot) !== worktree) { throw Error('Lifecycle requires the Git repository root'); }
  try { return { worktree, branch: git(root, ['symbolic-ref', '--quiet', 'HEAD']), detached: null }; }
  catch { return { worktree, branch: null, detached: git(root, ['rev-parse', 'HEAD']) }; }
}

const selection = issue => typeof issue === 'number' ? { issue: String(issue) } : { taskId: issue.slice(5) };

export class LifecycleManager {
  constructor(project) {
    this.project = project;
    this.store = project.store;
    this.root = project.root;
    this.config = project.config;
    if (!this.config.modules.selfImprovement) { throw Error('Self-improvement is disabled'); }
  }
  get identity() { return checkout(this.root); }
  key(id) {
    if (!uuid.test(id ?? '')) { throw Error('Expected explicit lifecycle --run-id=UUID'); }
    return 'lifecycle/runs/' + id + '.json';
  }
  pendingKey(id) { return 'lifecycle/finish/' + id + '.json'; }
  markerKey(issue) { return 'issue-' + taskKey(issue) + '-active.json'; }
  marker(issue) {
    const key = this.markerKey(issue);
    return this.store.exists(key) ? JSON.parse(this.store.read(key)) : null;
  }
  read(id) {
    const run = JSON.parse(this.store.read(this.key(id)));
    if (!run || run.schemaVersion !== 1 || run.runId !== id || run.projectId !== this.config.projectId ||
        !states.includes(run.state) || !isReportMode(run.mode) ||
        typeof run.shared !== 'boolean' || typeof run.aiContextVersion !== 'string' ||
        typeof run.checkout?.worktree !== 'string' ||
        (run.mode === 'manual' ? run.sessionId !== null : !uuid.test(run.sessionId ?? '')) ||
        !Number.isFinite(Date.parse(run.updatedAt)) || !Number.isFinite(Date.parse(run.createdAt))) {
      throw Error('Invalid lifecycle state');
    }
    if (JSON.stringify(normalizeTask(run.task)) !== JSON.stringify(run.task)) { throw Error('Invalid frozen task definition'); }
    taskKey(run.issue);
    if (run.interventions !== undefined && JSON.stringify(mergeEvents(run.interventions)) !== JSON.stringify(run.interventions)) {
      throw Error('Invalid local intervention journal');
    }
    return run;
  }
  all() {
    const dir = 'lifecycle/runs';
    if (!this.store.exists(dir)) { return []; }
    return this.store.list(dir).filter(name => uuid.test(name.slice(0, -5)) && name.endsWith('.json'))
      .map(name => this.read(name.slice(0, -5)));
  }
  assertCheckout(run) {
    if (JSON.stringify(run.checkout) !== JSON.stringify(this.identity)) {
      throw Error('Run belongs to another worktree or branch; return to its original checkout');
    }
    if (run.aiContextVersion !== version) { throw Error('Restore the package version used by this run'); }
    if (run.shared !== Boolean(this.config.storage.project?.enabled)) {
      throw Error('Project Storage policy changed during run; restore the original setting');
    }
  }
  assertSession(run) {
    if (sessionForMode(run.mode) !== run.sessionId) {
      throw Error('Run belongs to another telemetry session; do not attribute new-session tokens to it');
    }
  }
  transition(run, state, extra = {}) {
    if (!allowed[run.state].includes(state)) { throw Error('Invalid lifecycle transition: ' + run.state + ' -> ' + state); }
    const next = { ...run, ...extra, state, updatedAt: now() };
    this.store.write(this.key(run.runId), json(next));
    return next;
  }
  lock(fn) { return this.store.withLock('reporting.lock', fn); }
  summary(run) {
    return { runId: run.runId, issue: run.issue, state: run.state, mode: run.mode, shared: run.shared,
      startedAt: run.startedAt ?? null, updatedAt: run.updatedAt,
      executionStatus: run.executionStatus ?? null, verificationStatus: run.verificationStatus ?? null,
      previewId: run.previewId ?? null, validationBase: run.validationBase ?? null,
      ...(run.telemetry ? { telemetry: run.telemetry } : {}),
      ...(run.abandonedReason ? { abandonedReason: run.abandonedReason } : {}) };
  }
  start({ issue, mode = 'auto', task = {} }) {
    return this.lock(() => {
      taskKey(issue);
      mode = resolveReportMode(mode);
      const sessionId = sessionForMode(mode);
      const normalized = normalizeTask(task);
      if (normalized.category?.startsWith('evaluation:')) { throw Error('Evaluation trials use the separate evaluation workflow'); }
      const shared = Boolean(this.config.storage.project?.enabled);
      if (shared) {
        if (!this.identity.branch) { throw Error('Shared task requires a named Git branch; create it before task start'); }
        new ProjectStorage(this.project).validate();
      }
      if (this.marker(issue) || this.all().some(run => run.issue === issue &&
          ['STARTING', 'RUNNING', 'ABANDONING'].includes(run.state))) {
        throw Error('Task already active; use task status and resume its exact run ID');
      }
      if (sessionId && this.all().some(run => run.sessionId === sessionId &&
          ['STARTING', 'RUNNING', 'ABANDONING'].includes(run.state))) {
        throw Error('Another managed task is active in this telemetry session');
      }
      this.store.mkdir('lifecycle/runs');
      this.store.mkdir('lifecycle/finish');
      const run = { schemaVersion: 1, projectId: this.config.projectId, runId: randomUUID(), issue,
        mode, sessionId, shared, checkout: this.identity, aiContextVersion: version,
        state: 'STARTING', task: normalized, createdAt: now(), updatedAt: now() };
      this.store.writeOnce(this.key(run.runId), json(run));
      try { return this.summary(this.startPrepared(run)); }
      catch (error) { throw Error('Task start not established (runId: ' + run.runId + '): ' + error.message); }
    });
  }
  startPrepared(run) {
    this.assertSession(run);
    let marker = this.marker(run.issue);
    if (!marker) {
      marker = executeReport(this.project, { action: 'start', issue: run.issue,
        mode: run.mode, task: run.task, expectedRunId: run.runId });
    }
    if (!marker.managed || marker.runId !== run.runId || marker.issue !== run.issue ||
        marker.sessionId !== run.sessionId || marker.source !== (run.mode === 'manual' ? 'manual' : 'interactive-session') ||
        marker.configuration?.aiContextVersion !== version ||
        JSON.stringify(marker.task) !== JSON.stringify(run.task)) {
      throw Error('Active report marker belongs to a different run');
    }
    return this.transition(run, 'RUNNING', { startedAt: marker.startedAt, configuration: marker.configuration, telemetry: marker.telemetry });
  }
  finalized(run, report) {
    if (report.issue !== run.issue || report.runId !== run.runId || report.sessionId !== run.sessionId ||
        report.configuration?.aiContextVersion !== version) { throw Error('Archived report identity mismatch'); }
    return this.transition(run, 'FINALIZED', {
      configuration: report.configuration, executionStatus: report.status, verificationStatus: report.outcome.verificationStatus,
      ...(report.telemetry ? { telemetry: report.telemetry } : {}),
    });
  }
  recoverFinish(run) {
    const key = this.pendingKey(run.runId);
    if (this.store.exists(key)) {
      const { report: frozenReport, eventsText, checksum } = JSON.parse(this.store.read(key));
      const prepared = { report: frozenReport, eventsText };
      if (checksum !== digest(prepared)) { throw Error('Prepared finish integrity mismatch; inspect local evidence'); }
      const report = completePreparedRun(this.store, run.issue, run.runId, prepared);
      return this.finalized(run, report);
    }
    const archived = readArchivedRun(this.store, run.issue, run.runId);
    if (archived) {
      if (this.marker(run.issue)?.runId === run.runId) {
        throw Error('Archive exists without managed finish intent; inspect local state before proceeding');
      }
      return this.finalized(run, archived.report);
    }
    return run;
  }
  intervention(id, input) {
    return this.lock(() => {
      const run = this.read(id);
      this.assertCheckout(run);
      this.assertSession(run);
      if (run.state !== 'RUNNING' || this.store.exists(this.pendingKey(id)) ||
          this.marker(run.issue)?.runId !== id) { throw Error('Intervention requires an active task run'); }
      const event = normalizeIntervention(input);
      const events = mergeEvents(run.interventions ?? [], [event]);
      const next = { ...run, interventions: events, updatedAt: now() };
      if (JSON.stringify(run.interventions ?? []) !== JSON.stringify(events)) {
        this.store.write(this.key(id), json(next));
      }
      return { runId: id, issue: run.issue, coverage: 'partial', events };
    });
  }
  finish(id, { summary, details = {}, status = 'completed' }) {
    return this.lock(() => {
      let run = this.read(id);
      this.assertCheckout(run);
      if (run.state === 'RUNNING') { run = this.recoverFinish(run); }
      // A retry never changes the already finalized report.
      if (['FINALIZED', 'PREVIEWED', 'EXPORTED', 'VALIDATED'].includes(run.state)) {
        return { ...this.summary(run), alreadyFinalized: true };
      }
      if (run.state !== 'RUNNING') { throw Error('Task must be RUNNING before finish; use resume if start was interrupted'); }
      this.assertSession(run);
      const marker = this.marker(run.issue);
      if (!marker?.managed || marker.runId !== id) { throw Error('Matching active marker is missing; inspect or abandon the run'); }
      if (typeof summary !== 'string' || !summary.trim() || !['completed', 'failed', 'cancelled'].includes(status)) {
        throw Error('Finish requires a summary and completed|failed|cancelled execution status');
      }
      validateDetails(details);
      if (run.interventions?.length) {
        const supplied = details.outcome?.interventionTracking;
        const tracked = supplied === undefined ? { coverage: 'partial', events: [] } : normalizeTracking(supplied);
        details = { ...details, outcome: { ...details.outcome, interventionTracking: {
          coverage: tracked.coverage, events: mergeEvents(run.interventions, tracked.events),
        } } };
      }
      normalizeOutcome(run.task, details.outcome);
      const warnings = interventionWarnings(details);
      const report = executeReport(this.project, { action: 'finish', issue: run.issue,
        mode: run.mode, expectedRunId: id, pendingKey: this.pendingKey(id), summary, details, status });
      return { ...this.summary(this.finalized(run, report)), ...(warnings.length ? { warnings } : {}) };
    });
  }
  entries(run) {
    if (!run.shared) { throw Error('Project Storage is disabled for this run; local report is the final artifact'); }
    if (!['FINALIZED', 'PREVIEWED', 'EXPORTED', 'VALIDATED'].includes(run.state)) {
      throw Error('Finalize the task before preview or export');
    }
    return prepareExport(this.project, { ...selection(run.issue), runId: run.runId });
  }
  previewId(entries) {
    return digest(entries.map(({ key, content }) => [key, content]).sort(([a], [b]) => a.localeCompare(b)));
  }
  preview(id) {
    return this.lock(() => {
      let run = this.read(id); this.assertCheckout(run);
      const entries = this.entries(run);
      const previewId = this.previewId(entries);
      if (run.state !== 'PREVIEWED' || run.previewId !== previewId) {
        run = this.transition(run, 'PREVIEWED', { previewId, validationBase: null, exportedPaths: null });
      }
      return { ...this.summary(run), artifacts: entries.map(({ key, entry }) => ({ path: '.ai-context/' + key, ...entry })) };
    });
  }
  export(id, confirmation) {
    return this.lock(() => {
      let run = this.read(id); this.assertCheckout(run);
      if (!['PREVIEWED', 'EXPORTED', 'VALIDATED'].includes(run.state) ||
          !/^[a-f0-9]{64}$/.test(confirmation ?? '') || run.previewId !== confirmation) {
        throw Error('Run task preview and explicitly confirm its exact --preview=SHA256');
      }
      const entries = this.entries(run);
      if (this.previewId(entries) !== confirmation) { throw Error('Artifact content changed; run task preview again'); }
      const paths = new ProjectStorage(this.project).write(entries);
      if (run.state !== 'EXPORTED') {
        run = this.transition(run, 'EXPORTED', { exportedPaths: paths, validationBase: null });
      }
      return { ...this.summary(run), paths };
    });
  }
  validate(id, base) {
    return this.lock(() => {
      let run = this.read(id); this.assertCheckout(run);
      if (!['EXPORTED', 'VALIDATED'].includes(run.state) || !sha.test(base ?? '')) {
        throw Error('Export the task and supply the reviewed PR --base=FULL_COMMIT_SHA');
      }
      const entries = this.entries(run);
      if (this.previewId(entries) !== run.previewId) { throw Error('Artifact content changed; preview and export again'); }
      const storage = new ProjectStorage(this.project);
      const evidence = entries.find(item => item.entry.kind === 'report').entry.record.codeEvidence;
      if (evidence && captureCodeEvidence(this.root)?.treeHash !== evidence.treeHash) {
        throw Error('Code changed after task finish; record a new run for revised code');
      }
      const result = storage.validate({ base, requireReport: true });
      const { contents } = storage.read();
      for (const { key, content } of entries) {
        if (contents.get(key) !== content) { throw Error('Task artifact missing or modified: ' + key); }
      }
      if (!result.added.includes(entries.find(item => item.entry.kind === 'report').key)) {
        throw Error('This run has no new report relative to the specified base');
      }
      run = this.transition(run, 'VALIDATED', { validationBase: base });
      return { ...this.summary(run), validation: result };
    });
  }
  context(id) {
    const run = this.read(id);
    this.assertCheckout(run);
    return { ...this.summary(run), task: run.task, configuration: run.configuration ?? null,
      note: 'Read applicable project instructions; this is frozen task metadata, not loaded history or an LLM-generated context.' };
  }
  status(id) {
    if (id) { return this.summary(this.read(id)); }
    const identity = this.identity;
    return { runs: this.all().filter(run => JSON.stringify(run.checkout) === JSON.stringify(identity))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(run => this.summary(run)) };
  }
  resume(id) {
    return this.lock(() => {
      let run = this.read(id); this.assertCheckout(run);
      if (run.state === 'STARTING') { run = this.startPrepared(run); }
      else if (run.state === 'RUNNING') {
        run = this.recoverFinish(run);
        if (run.state === 'RUNNING') {
          const marker = this.marker(run.issue);
          if (!marker?.managed || marker.runId !== run.runId) { throw Error('Matching active marker is missing; inspect or explicitly abandon'); }
          this.assertSession(run);
        }
      }
      else if (run.state === 'ABANDONING') { run = this.completeAbandon(run); }
      const next = { STARTING: 'resume', RUNNING: 'finish', FINALIZED: run.shared ? 'preview' : 'done',
        PREVIEWED: 'export', EXPORTED: 'validate', VALIDATED: 'done', ABANDONED: 'done' }[run.state];
      return { ...this.summary(run), next };
    });
  }
  completeAbandon(run) {
    const marker = this.marker(run.issue);
    if (this.store.exists(this.pendingKey(run.runId)) || readArchivedRun(this.store, run.issue, run.runId) ||
        this.store.exists('events/issue-' + run.issue + '-run-' + run.runId + '.jsonl')) {
      throw Error('Run has finished evidence; use resume instead of abandon');
    }
    if (marker && (!marker.managed || marker.runId !== run.runId)) {
      throw Error('Another run owns the active marker; no marker was removed');
    }
    if (marker) { this.store.remove(this.markerKey(run.issue)); }
    return this.transition(run, 'ABANDONED');
  }
  abandon(id, reason) {
    return this.lock(() => {
      let run = this.read(id); this.assertCheckout(run);
      if (run.state === 'ABANDONED') { return this.summary(run); }
      if (run.state === 'ABANDONING') { return this.summary(this.completeAbandon(run)); }
      if (!['STARTING', 'RUNNING'].includes(run.state) || typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
        throw Error('Only unfinished runs may be abandoned with an explicit reason');
      }
      if (this.store.exists(this.pendingKey(id)) || readArchivedRun(this.store, run.issue, id) ||
          this.store.exists('events/issue-' + run.issue + '-run-' + id + '.jsonl')) {
        throw Error('Run has finished evidence; use resume instead of abandon');
      }
      const marker = this.marker(run.issue);
      if (marker && (!marker.managed || marker.runId !== id)) { throw Error('Another run owns the active marker'); }
      run = this.transition(run, 'ABANDONING', { abandonedReason: reason });
      return this.summary(this.completeAbandon(run));
    });
  }
}
