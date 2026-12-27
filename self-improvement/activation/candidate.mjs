import { execFileSync } from 'node:child_process';
import { readBaselineConfig } from '../config.mjs';
import { classifyAgentPath } from '../agents/index.mjs';
import { localTree, treeHash, isEvidencePath } from '../feedback/code-evidence.mjs';
import { feedbackLinks } from '../feedback/normalize/index.mjs';
import { readCommittedRecords } from '../triggers/base.mjs';

const sha = /^[a-f0-9]{40}$/;
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
}).trim();
function commit(value) {
  if (!sha.test(value ?? '')) { throw Error('Expected full candidate commit SHA'); }
  return value;
}
function parent(cwd, head) {
  const parts = git(cwd, 'rev-list', '--parents', '-n', '1', commit(head)).split(' ');
  if (parts.length !== 2 || parts[0] !== head) { throw Error('Candidate must have a single direct parent'); }
  return commit(parts[1]);
}
function map(cwd, head) { return new Map(localTree(cwd, head).map(entry => [entry.path, entry])); }
function same(a,b) { return a?.sha === b?.sha && a?.mode === b?.mode && a?.type === b?.type; }
function changed(a,b) { return [...new Set([...a.keys(), ...b.keys()])].filter(path => !same(a.get(path), b.get(path))); }

// Deliberately narrow pilot: no infrastructure, workflow, dependency or guard changes.
// Project-specific harnesses outside these known paths still need independent review.
export function protectTarget(target, config) {
  if (typeof target !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(target) ||
      target.split('/').some(part => !part || part === '.' || part === '..') ||
      /(^|\/)(?:node_modules|\.git|\.ai-context|self-improvement)(?:\/|$)/.test(target) ||
      /^(?:\.github\/|scripts\/(?:validation|local-codex)\/|evaluation-controls\/|bin\/ai-context\.mjs$|ai-context(?:\.|-))/.test(target) ||
      classifyAgentPath(target, config.agents)?.protected ||
      /(^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|(?:vitest|jest|playwright|eslint|next|vite|tsconfig|prettier)[^/]*\.(?:js|mjs|cjs|ts|json)|\.prettierignore|\.gitignore|\.vercelignore|\.gitattributes)$/.test(target) ||
      target === config.evaluation?.controlsPath) {
    throw Error('Protected learning or quality infrastructure target; use separate manual review');
  }
}
export function validateCandidate(cwd, baseline, head, target, { restoreFrom } = {}) {
  commit(baseline); commit(head);
  const config = readBaselineConfig(cwd, baseline);
  // A rollback restores a target approved under the original list of declared agents.
  protectTarget(target, restoreFrom ? { ...config, agents: readBaselineConfig(cwd, commit(restoreFrom)).agents } : config);
  const shared = config.storage.project?.enabled === true;
  const code = shared ? parent(cwd, head) : head;
  if (parent(cwd, code) !== baseline) { throw Error('Candidate must be a single direct child of reviewed baseline (plus one evidence commit for shared storage)'); }
  const before = map(cwd, baseline), content = map(cwd, code), final = shared ? map(cwd, head) : content;
  const paths = changed(before, content);
  if (paths.length !== 1 || paths[0] !== target) { throw Error('Candidate may change only the reviewed target in its code commit'); }
  const old = before.get(target), next = content.get(target);
  if (restoreFrom) {
    const original = map(cwd, commit(restoreFrom)).get(target);
    if (!same(next, original) || (next && !['100644','100755'].includes(next.mode))) {
      throw Error('Rollback must restore only the original target');
    }
  } else if (!next || !['100644','100755'].includes(next.mode) ||
      (old ? old.mode !== next.mode : next.mode !== '100644')) {
    throw Error('Candidate must add or edit a regular file without changing mode');
  }
  if (!shared) { return { baseline, code, head, shared, reports: [], added: [] }; }
  const additions = changed(content, final);
  if (!additions.length || additions.some(path => !isEvidencePath(path) || content.has(path) ||
      final.get(path)?.mode !== '100644' || final.get(path)?.type !== 'blob')) {
    throw Error('Evidence commit may only add new regular Project Storage artifacts');
  }
  const previous = readCommittedRecords(cwd, config.projectId, baseline).records;
  const records = readCommittedRecords(cwd, config.projectId, head).records;
  const digest = treeHash([...content.values()]);
  const reports = [];
  for (const path of additions) {
    const key = path.slice('.ai-context/'.length);
    const entry = records.get(key);
    if (previous.has(key) || !entry || !['report','feedback'].includes(entry.kind)) {
      throw Error('Only new task report and prior-task feedback artifacts may accompany a candidate');
    }
    if (entry.kind === 'report') {
      const r = entry.record;
      if (r.codeEvidence?.commit !== code || r.codeEvidence.treeHash !== digest ||
          r.configuration.baseCommit !== baseline || r.status !== 'completed' ||
          r.outcome.verificationStatus !== 'passed' || !r.outcome.criteria.some(c => c.source === 'test' || c.source === 'ci' || c.source === 'user')) {
        throw Error('New report must match candidate code and baseline with completed verified preparation evidence');
      }
      reports.push({ runId: r.runId, checksum: entry.checksum, path });
    } else {
      for (const r of feedbackLinks(entry.record)) {
        const prior = previous.get('reports/run-' + r.runId + '.json');
        if (!prior || prior.record.issue !== r.issue) { throw Error('Candidate feedback must refer to a previously committed task'); }
      }
    }
  }
  if (reports.length !== 1) { throw Error('Candidate requires exactly one new bound preparation report'); }
  return { baseline, code, head, shared, codeTreeHash: digest, reports, added: additions.sort() };
}
