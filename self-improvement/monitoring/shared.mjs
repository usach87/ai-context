import { execFileSync } from 'node:child_process';
import { readCommittedRecords } from '../triggers/base.mjs';
import { triggerPolicy } from '../triggers/policy.mjs';
import { readBaselineConfig } from '../config.mjs';
import { hash } from '../learning/index.mjs';
import { sharedFeedback } from '../feedback/normalize/index.mjs';
import { json } from '../storage/project-records.mjs';

const sha = /^[a-f0-9]{40}$/;
const hex = /^[a-f0-9]{64}$/;
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
}).trim();
function ancestor(cwd, base, head) {
  if (!sha.test(base ?? '') || !sha.test(head ?? '')) { return false; }
  try { git(cwd, 'merge-base', '--is-ancestor', base, head); return true; }
  catch (error) { if (error.status === 1) return false; throw error; }
}
export function sourcePolicy(config) {
  if (!config.storage.project?.enabled) { return null; }
  const policy = triggerPolicy(config);
  const branch = config.github?.baseBranch;
  const baseRef = policy.enabled ? policy.baseRef : branch && 'refs/remotes/origin/' + branch;
  if (!baseRef || !/^refs\/(?:heads|remotes)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(baseRef) ||
      baseRef.includes('..') || baseRef.includes('//') ||
      baseRef.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) {
    throw Error('Shared monitoring requires configured merged base ref or GitHub base branch');
  }
  return { mode: 'project-git-reported', baseRef };
}
export function readSource(cwd, config, source, { activation, rollback, preparedCommit } = {}) {
  if (JSON.stringify(sourcePolicy(config)) !== JSON.stringify(source)) {
    throw Error('Monitoring evidence source differs from frozen policy');
  }
  let commit;
  try { commit = git(cwd, 'show-ref', '--verify', '--hash', source.baseRef); }
  catch { throw Error('Monitoring base ref unavailable; fetch normal Git history first'); }
  if (!sha.test(commit) || (activation && !ancestor(cwd, activation, commit)) ||
      (rollback && !ancestor(cwd, rollback, commit)) ||
      (preparedCommit && !ancestor(cwd, preparedCommit, commit))) {
    throw Error('Monitoring base does not contain verified activation/rollback');
  }
  const current = readBaselineConfig(cwd,commit);
  if (current.projectId !== config.projectId || !current.modules.selfImprovement ||
      JSON.stringify(sourcePolicy(current)) !== JSON.stringify(source) ||
      current.github?.repository !== config.github?.repository ||
      JSON.stringify(current.github) !== JSON.stringify(config.github)) {
    throw Error('Monitoring project or base policy changed; review separately');
  }
  return readCommittedRecords(cwd,config.projectId,commit);
}
export function sharedEvidence(cwd,config,source,context) {
  const { commit,records } = readSource(cwd,config,source,context);
  const results = [], feedback = [];
  const excluded = { sourceAncestry: 0, unboundGithubFeedback: 0 };
  for (const entry of records.values()) {
    if (entry.kind === 'report') {
      const report = entry.record;
      // A claimed task base must actually belong to the committed observation history.
      let belongs = false;
      try { belongs = ancestor(cwd,report.configuration?.baseCommit,commit); } catch { /* missing task base is unknown exposure */ }
      if (!belongs) { excluded.sourceAncestry++; continue; }
      results.push({ report, reportSha256: hash(json(entry)) });
    }
  }
  for (const event of sharedFeedback(records)) {
    // All projected links have been validated by readCommittedRecords.
    if (event.source === 'github' && (!event.data?.pr?.reportChecksum ||
        event.data.pr.repository !== config.github?.repository)) { excluded.unboundGithubFeedback++; continue; }
    feedback.push(event);
  }
  return { commit, results, feedback, legacy: 0, excluded };
}
export function reportedTokens(report) {
  // These are reported observations, NOT locally verified raw trace totals.
  const total = report.telemetry?.status === 'observed' ? report.usage?.total_tokens : null;
  return { tokens: Number.isSafeInteger(total) && total >= 0 ? total : null, eventsHash: null };
}
export function selectionEvidence(source, commit, selected) {
  const sample = arm => selected[arm].slice(0,20).map(row => 'run:' + row.issue + ':' + row.runId);
  return { ...source, commit, tokenProvenance: 'project-reported',
    selectionHash: hash(selected), sample: { baseline: sample('baseline'), post: sample('post') } };
}
export function monitoringHistory(project, proposalId, limit = 20) {
  if (proposalId !== undefined && !hex.test(proposalId)) { throw Error('Invalid proposal ID'); }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) { throw Error('Monitoring history limit must be 1–100'); }
  const source = sourcePolicy(project.config);
  if (!source) { throw Error('Shared monitoring history requires Project Storage'); }
  const { commit,records } = readSource(project.root,project.config,source);
  const plans = new Map([...records.values()].filter(entry => entry.kind === 'monitoring-plan')
    .map(entry => [entry.record.planId,entry.record]));
  const results = [...records.values()].filter(entry => entry.kind === 'monitoring')
    .map(entry => ({ plan: plans.get(entry.record.planId) ?? null, result: entry.record }))
    .filter(item => proposalId === undefined || item.plan?.proposalId === proposalId)
    .sort((a,b) => Date.parse(b.result.asOf) - Date.parse(a.result.asOf) || a.result.resultId.localeCompare(b.result.resultId));
  return { source, commit, total: results.length, observations: results.slice(0,limit),
    authorizationImported: false };
}
