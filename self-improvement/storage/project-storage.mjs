import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { localTree, treeHash, blobSha } from '../feedback/code-evidence.mjs';
import { LocalStorage } from './index.mjs';
import { projectDirectory, validateProjectStorage } from './project-config.mjs';
import { createRecord, parseRecord, projectId, runId, kinds, digest, json,
  maxArtifactBytes, maxRecords, maxStoreBytes, validateRetrospectiveLinks, validateNewAdoptions } from './project-records.mjs';
import { cliTaskKey } from '../identity.mjs';
import { readFeedback, requireRun } from '../feedback/index.mjs';
import { sharedFeedback } from '../feedback/normalize/index.mjs';

const manifestName = 'manifest.json';
const dirs = new Set(Object.values(kinds).flatMap(({ dir }) => {
  const parts = dir.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}));
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
const artifactName = /^[a-z]+-(?:[a-f0-9-]{36}|[a-f0-9]{64})\.json$/;
function boundedRead(store, key, max = maxArtifactBytes) {
  const stat = lstatSync(store.path(key));
  if (!stat.isFile() || (stat.mode & 0o111) || stat.size > max) { throw Error('Invalid artifact file or size: ' + key); }
  const value = store.read(key);
  if (Buffer.byteLength(value) > max) { throw Error('Artifact size limit exceeded'); }
  return value;
}

export class ProjectStorage {
  constructor({ root, config }) {
    validateProjectStorage(config.storage.project);
    if (!config.modules.selfImprovement || !config.storage.project?.enabled) { throw Error('Project Storage is disabled'); }
    this.root = realpathSync(root);
    if (this.root !== realpathSync(git(this.root, ['rev-parse', '--show-toplevel']).trim())) {
      throw Error('Project Storage requires configuration at the Git repository root');
    }
    this.id = projectId(config.projectId);
    this.store = new LocalStorage(join(this.root, projectDirectory));
  }
  manifest() { return json({ schemaVersion: 1, projectId: this.id }); }
  assertNotIgnored(keys) {
    const result = spawnSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
      cwd: this.root, input: keys.map(key => projectDirectory + '/' + key + '\0').join(''),
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.status !== 1) { throw Error('Project Storage paths are ignored or Git check-ignore failed'); }
  }
  init() {
    this.assertNotIgnored([manifestName, ...Object.values(kinds).map(spec => spec.dir + '/' + spec.prefix + '-' + '0'.repeat(64) + '.json')]);
    if (this.store.exists() && this.store.list().length) { this.read(); }
    else {
      this.store.mkdir();
      this.store.writeOnce(manifestName, this.manifest());
    }
    return this.validate();
  }
  read() {
    if (!this.store.exists(manifestName) || boundedRead(this.store, manifestName) !== this.manifest()) {
      throw Error('Project Storage manifest missing or project ID mismatch; run init');
    }
    const records = new Map(), contents = new Map([[manifestName, this.manifest()]]);
    let bytes = Buffer.byteLength(this.manifest());
    const walk = dir => {
      for (const name of this.store.list(dir).sort()) {
        const key = dir ? dir + '/' + name : name;
        if (key === manifestName) { continue; }
        const stat = lstatSync(this.store.path(key));
        if (stat.isDirectory() && dirs.has(key)) { walk(key); continue; }
        if (!stat.isFile() || !artifactName.test(name) || !dirs.has(dir)) {
          throw Error('Unexpected file or directory in Project Storage: ' + key);
        }
        const content = boundedRead(this.store, key);
        records.set(key, parseRecord(this.id, key, content));
        contents.set(key, content);
        bytes += Buffer.byteLength(content);
        if (records.size > maxRecords || bytes > maxStoreBytes) { throw Error('Project Storage size/record limit exceeded'); }
      }
    };
    walk('');
    this.assertNotIgnored([...contents.keys()]);
    const runs = new Set([...records.values()].filter(item => item.kind === 'report')
      .map(item => JSON.stringify([item.record.issue, item.record.runId])));
    for (const record of sharedFeedback(records)) {
      if (!runs.has(JSON.stringify([record.issue, record.runId]))) {
        throw Error('Project feedback has no matching report');
      }
    }
    validateRetrospectiveLinks(records);
    return { records, contents };
  }
  compareTree(base, contents) {
    const added = new Set(contents.keys());
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) ||
        git(this.root, ['cat-file', '-t', base]).trim() !== 'commit') { throw Error('Invalid base commit'); }
    const algorithm = git(this.root, ['rev-parse', '--show-object-format']).trim();
    if (!['sha1', 'sha256'].includes(algorithm)) { throw Error('Unsupported Git object format'); }
    const tree = git(this.root, ['ls-tree', '-r', '-z', base, '--', projectDirectory]);
    for (const line of tree.split('\0').filter(Boolean)) {
      const match = /^(100644) blob ([a-f0-9]+)\t(.+)$/.exec(line);
      if (!match || !match[3].startsWith(projectDirectory + '/')) { throw Error('Invalid baseline Project Storage tree'); }
      const key = match[3].slice(projectDirectory.length + 1);
      const content = contents.get(key);
      if (content === undefined || createHash(algorithm).update('blob ' + Buffer.byteLength(content) + '\0')
        .update(content).digest('hex') !== match[2]) { throw Error('Historical project artifact changed or deleted: ' + key); }
      added.delete(key);
    }
    return added;
  }
  assertCommitted(contents) {
    let head;
    try { head = git(this.root, ['rev-parse', '--verify', 'HEAD']).trim(); }
    catch { throw Error('Commit Project Storage before using shared evidence'); }
    if (this.compareTree(head, contents).size ||
        git(this.root, ['status', '--porcelain', '--untracked-files=all', '--', projectDirectory]).trim()) {
      throw Error('Commit or review Project Storage changes before using shared evidence');
    }
  }
  // A full clone can independently verify the historical head and all parent blobs.
  // Squash merges may make the original commit unavailable: report that limitation
  // explicitly, retaining collector-verified bindings without fetching implicitly.
  verifyFeedbackHeads(records, contents, keys) {
    const heads = new Map(), unavailable = new Set();
    for (const key of keys) {
      const entry = records.get(key);
      if (entry?.kind !== 'feedback' || entry.record.schemaVersion !== 2) continue;
      const {pr, reports} = entry.record.data;
      if (!heads.has(pr.headSha)) {
        const probe = spawnSync('git', ['cat-file', '-t', pr.headSha], {
          cwd: this.root, encoding: 'utf8',
          env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
        });
        if (probe.error) throw probe.error;
        if (probe.status !== 0) { unavailable.add(pr.headSha); heads.set(pr.headSha, null); }
        else {
          if (probe.stdout.trim() !== 'commit') throw Error('Invalid feedback head object');
          const tree = localTree(this.root, pr.headSha);
          heads.set(pr.headSha, { hash: treeHash(tree), files: new Map(tree.map(item => [item.path, item])) });
        }
      }
      const evidence = heads.get(pr.headSha);
      if (!evidence) continue;
      for (const report of reports) {
        const parentKey = 'reports/run-' + report.runId + '.json';
        const blob = evidence.files.get(projectDirectory + '/' + parentKey);
        if (report.codeTreeHash !== evidence.hash || blob?.mode !== '100644' ||
            blob?.sha !== blobSha(contents.get(parentKey))) {
          throw Error('Invalid PR-level feedback binding to exact PR head');
        }
      }
    }
    return [...unavailable].sort();
  }
  validate({ base, requireReport = false, committed = false, head, requireBoundReport = false } = {}) {
    const { records, contents } = this.read();
    const counts = Object.fromEntries(Object.keys(kinds).map(kind => [kind, 0]));
    for (const { kind } of records.values()) { counts[kind]++; }
    if (requireReport && !base) { throw Error('--require-report needs --base=FULL_COMMIT_SHA'); }
    if (committed) { this.assertCommitted(contents); }
    const added = base ? this.compareTree(base, contents) : new Set(contents.keys());
    if (base) { validateNewAdoptions(records, added); }
    const unverifiedFeedbackHeads = this.verifyFeedbackHeads(records, contents, added);
    const newReports = [...added].filter(key => records.get(key)?.kind === 'report').length;
    if (requireReport && !newReports) { throw Error('At least one new task report is required for this PR'); }
    if (requireBoundReport) {
      if (!base || !head || !committed) { throw Error('--require-bound-report requires --base, --head and --committed'); }
      const tree = localTree(this.root, head), expected = treeHash(tree);
      const files = new Map(tree.map(item => [item.path, item]));
      const matching = [...added].some(key => records.get(key)?.kind === 'report' &&
        records.get(key).record.codeEvidence?.treeHash === expected &&
        files.get(projectDirectory + '/' + key)?.mode === '100644' &&
        files.get(projectDirectory + '/' + key)?.sha === blobSha(contents.get(key)));
      if (!matching) { throw Error('No new report matches exact PR head code tree'); }
    }
    return { projectId: this.id, directory: projectDirectory, total: records.size, counts,
      ...(unverifiedFeedbackHeads.length ? { unverifiedFeedbackHeads } : {}),
      ...(base ? { base, added: [...added], newReports } : {}) };
  }
  write(entries) {
    const { contents } = this.read();
    const added = entries.map(item => item.key).filter(key => !contents.has(key));
    for (const { key, content } of entries) {
      parseRecord(this.id, key, content);
      if (contents.has(key) && contents.get(key) !== content) { throw Error('Immutable project artifact conflict: ' + key); }
      contents.set(key, content);
    }
    this.assertNotIgnored(entries.map(item => item.key));
    if (contents.size - 1 > maxRecords ||
        [...contents.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0) > maxStoreBytes) {
      throw Error('Project Storage size/record limit exceeded');
    }
    const runs = new Set([...contents].filter(([key]) => key.startsWith('reports/'))
      .map(([key, text]) => { const { record } = parseRecord(this.id, key, text); return JSON.stringify([record.issue, record.runId]); }));
    for (const record of sharedFeedback(new Map(entries.map(({ key, content }) => [key, parseRecord(this.id, key, content)])))) {
      if (!runs.has(JSON.stringify([record.issue, record.runId]))) {
        throw Error('Project feedback has no matching report');
      }
    }
    const records = new Map([...contents].filter(([key]) => key !== manifestName)
      .map(([key, text]) => [key, parseRecord(this.id, key, text)]));
    validateRetrospectiveLinks(records);
    validateNewAdoptions(records, added);
    this.verifyFeedbackHeads(records, contents, entries.map(item => item.key));
    for (const { key, content } of entries) {
      this.store.mkdir(posix.dirname(key));
      this.store.writeOnce(key, content);
    }
    return entries.map(item => projectDirectory + '/' + item.key);
  }
  evidence() {
    const { records, contents } = this.read();
    // Check actual bytes against HEAD as well as status (which can omit skip-worktree files).
    this.assertCommitted(contents);
    const reports = [], feedback = sharedFeedback(records);
    for (const [key, entry] of records) {
      if (entry.kind === 'report') {
        reports.push({ report: entry.record, digest: digest(json(entry)), provenance: 'project-reported' });
      }
    }
    feedback.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.id.localeCompare(b.id));
    return { reports, legacy: 0, feedback };
  }
}

const localArtifacts = [
  ['snapshot', /^learning\/snapshot-recipes\/([a-f0-9]{64})\.json$/, 'recipeId'],
  ['retrospective', /^learning\/retrospectives\/([a-f0-9]{64})\.json$/, 'retrospectiveId'],
  ['proposal', /^learning\/proposals\/([a-f0-9]{64})\.json$/, 'proposalId'],
  ['review', /^learning\/reviews\/([a-f0-9]{64})-([a-f0-9]{40})\.json$/, 'reviewId'],
  ['adoption', /^learning\/adoptions\/([a-f0-9]{64})\.json$/, 'adoptionId'],
  ['adoption-result', /^learning\/adoption-results\/([a-f0-9]{64})\.json$/, 'resultId'],
  ['evaluation-plan', /^learning\/evaluations\/plans\/([a-f0-9]{64})-([a-f0-9]{40})\.json$/, 'planId'],
  ['evaluation', /^learning\/evaluations\/results\/([a-f0-9]{64})-([a-f0-9]{40})\.json$/, 'evaluationId'],
  ['activation', /^learning\/activation\/([a-f0-9]{64})-([a-f0-9]{40})-(decision|cancelled|pr|ready-[0-9]+-[0-9]+|activated|rollback-plan-[a-f0-9]{40}|rollback-decision-[a-f0-9]{40}|rollback-ready-[a-f0-9]{40}-[0-9]+-[0-9]+|rolled-back)\.json$/, 'eventId'],
  ['monitoring-plan', /^learning\/monitoring\/plans\/([a-f0-9]{64})\.json$/, 'planId'],
  ['monitoring', /^learning\/monitoring\/results\/([a-f0-9]{64})\.json$/, 'resultId'],
];
export function prepareExport(project, options) {
  const { config, store } = project;
  if (options.artifact !== undefined) {
    if (options.issue !== undefined || options.taskId !== undefined || options.runId !== undefined) {
      throw Error('Choose a task run or one learning artifact, not both');
    }
    const spec = localArtifacts.find(([, pattern]) => pattern.test(options.artifact));
    if (!spec) { throw Error('Unsupported local learning artifact path'); }
    const [kind, pattern, idKey] = spec;
    const match = pattern.exec(options.artifact);
    const value = JSON.parse(boundedRead(store, options.artifact, 2 * 1024 * 1024));
    const { [idKey]: id, ...payload } = value;
    if (digest(JSON.stringify(payload)) !== id ||
        (['snapshot', 'proposal', 'monitoring', 'retrospective', 'adoption', 'adoption-result'].includes(kind) ? id !== match[1] :
          kind === 'monitoring-plan' ? value.activationId !== match[1] :
          kind === 'activation' ? value.identity?.proposalId !== match[1] ||
            value.identity?.baselineCommit !== match[2] || value.stage !== match[3] :
          value.proposalId !== match[1] || value.baselineCommit !== match[2])) {
      throw Error('Local learning artifact identity/integrity mismatch');
    }
    return [createRecord(config.projectId, kind, value)];
  }
  const issue = cliTaskKey(options.issue, options.taskId);
  const id = runId(options.runId);
  const report = requireRun(store, issue, id);
  const feedback = readFeedback(store).filter(event => event.issue === issue && event.runId === id);
  return [createRecord(config.projectId, 'report', report),
    ...feedback.map(event => createRecord(config.projectId, 'feedback', event))];
}
function parseArgs(args) {
  const options = {};
  const mapping = { issue: 'issue', 'task-id': 'taskId', 'run-id': 'runId', artifact: 'artifact', base: 'base', head: 'head' };
  for (const arg of args) {
    if (['--require-report', '--committed', '--require-bound-report'].includes(arg)) {
      const key = arg === '--require-report' ? 'requireReport' : arg === '--require-bound-report' ? 'requireBoundReport' : 'committed';
      if (options[key]) { throw Error('Duplicate storage flag'); }
      options[key] = true; continue;
    }
    const match = /^--([a-z-]+)=(.+)$/.exec(arg);
    if (!match || !Object.hasOwn(mapping, match[1]) || Object.hasOwn(options, mapping[match[1]])) {
      throw Error('Unsupported or duplicate storage option');
    }
    options[mapping[match[1]]] = match[2];
  }
  return options;
}
export function runCli(project) {
  const [action, ...args] = process.argv.slice(2);
  const options = parseArgs(args);
  const storage = new ProjectStorage(project);
  let result;
  if (['init', 'status'].includes(action) && !args.length) {
    result = action === 'init' ? storage.init() : storage.validate();
  } else if (action === 'validate' && Object.keys(options).every(key => ['base', 'requireReport', 'committed', 'head', 'requireBoundReport'].includes(key))) {
    result = storage.validate(options);
  } else if (['preview', 'export'].includes(action) && !options.base && !options.requireReport && !options.committed && !options.head && !options.requireBoundReport) {
    const entries = prepareExport(project, options);
    result = action === 'preview' ? { artifacts: entries.map(item => ({ path: projectDirectory + '/' + item.key, ...item.entry })) } :
      { written: storage.write(entries) };
  } else { throw Error('Use storage init|status|validate [--base=SHA --require-report --committed --head=SHA --require-bound-report] or preview|export --task-id=ID|--issue=N --run-id=ID (or --artifact=LOCAL_KEY)'); }
  console.log(JSON.stringify(result, null, 2));
}
