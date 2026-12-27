import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { localTree, treeHash } from '../feedback/code-evidence.mjs';
import { protectTarget } from '../activation/candidate.mjs';
import { classifyAgentPath } from '../agents/index.mjs';
import { readBaselineConfig } from '../config.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const jsonHash = value => hash(JSON.stringify(value));
export const sessionIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const digestPattern = /^[a-f0-9]{64}$/;
export const qualityMetrics = ['revisionCount','humanInterventions','unresolvedFindings'];
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, stdio: ['ignore','pipe','pipe'], maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' },
});
const gitText = (cwd, ...args) => git(cwd,...args).toString('utf8').trim();
function pathList(raw) {
  const text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) { throw Error('Non-UTF8 trial path'); }
  return text.split('\0').filter(Boolean);
}
function safePath(path) {
  return typeof path === 'string' && /^[a-zA-Z0-9._/-]+$/.test(path) &&
    !path.split('/').some(part => !part || part === '.' || part === '..');
}
export function runtimeFingerprint(cwd) {
  return jsonHash({ node: process.versions.node, platform: process.platform, arch: process.arch,
    git: gitText(cwd, '--version') });
}
export function makeHardening(cwd, baseline, candidate, input, review) {
  const supplied = input.hardening ?? input;
  const metric = supplied.metric ?? 'criteria';
  const minDelta = supplied.minDelta ?? 1;
  if (!['criteria', ...qualityMetrics].includes(metric) || !Number.isSafeInteger(minDelta) ||
      minDelta < 1 || minDelta > 100 || (metric === 'criteria' && minDelta !== 1)) {
    throw Error('Invalid frozen evaluation metric or minimum improvement');
  }
  const preparerRef = supplied.preparerRef;
  if (!sessionIdPattern.test(preparerRef ?? '') || preparerRef === review.reviewerRef) {
    throw Error('Distinct candidate preparer session UUID required');
  }
  const entries = localTree(cwd, baseline);
  const contextFiles = supplied.contextFiles ?? [];
  if (!Array.isArray(contextFiles) || contextFiles.length > 100 ||
      new Set(contextFiles).size !== contextFiles.length || contextFiles.some(path =>
        !safePath(path) || !entries.some(entry => entry.path === path && entry.type === 'blob' &&
          ['100644','100755'].includes(entry.mode)))) { throw Error('Invalid frozen context files'); }
  const runtimeHash = input.hardening?.runtimeHash ?? runtimeFingerprint(cwd);
  if (!digestPattern.test(runtimeHash)) { throw Error('Invalid runtime fingerprint'); }
  return { metric, minDelta, preparerRef, reviewerRef: review.reviewerRef,
    contextFiles: contextFiles.slice().sort(), runtimeHash,
    treeHashes: { baseline: treeHash(entries), candidate: treeHash(localTree(cwd, candidate)) } };
}
function declaredContext(plan, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'environment,settings' ||
      input.settings !== plan.settings || input.environment !== plan.environment) {
    throw Error('Trial context declarations must match frozen settings and environment');
  }
  return jsonHash({ settings: input.settings, environment: input.environment });
}
function assertHead(cwd, plan, arm) {
  if (gitText(cwd, 'rev-parse', 'HEAD') !== plan[arm + 'Commit'] ||
      treeHash(localTree(cwd, plan[arm + 'Commit'])) !== plan.hardening.treeHashes[arm]) {
    throw Error('Trial HEAD or committed tree differs from frozen experiment');
  }
  if (runtimeFingerprint(cwd) !== plan.hardening.runtimeHash) {
    throw Error('Trial runtime differs from frozen experiment');
  }
}
function protectedPath(path, plan, config) {
  if (classifyAgentPath(path, config.agents) || /(^|\/)SKILL\.md$/.test(path) ||
      plan.hardening.contextFiles.includes(path) || path === plan.targetPath) { return true; }
  try { protectTarget(path, config); return false; } catch { return true; }
}
function outputHash(cwd, plan, arm) {
  const config = readBaselineConfig(cwd, plan.baselineCommit);
  // Keep the index unchanged. No staged output, hidden index entries or changed submodules.
  const index = pathList(git(cwd, 'ls-files', '-v', '-z'));
  if (index.some(item => !item.startsWith('H '))) { throw Error('Unsupported trial index state'); }
  if (git(cwd, 'diff', '--cached', '--name-only', '-z', '--no-renames', 'HEAD', '--').length) {
    throw Error('Trial output must be unstaged; do not commit or stage experiment output');
  }
  const paths = [...new Set([
    ...pathList(git(cwd, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', '-z', 'HEAD', '--')),
    ...pathList(git(cwd, 'ls-files', '--others', '--exclude-standard', '-z')),
  ])].sort();
  if (paths.length > 1000) { throw Error('Trial output file limit exceeded'); }
  let bytes = 0;
  const rows = [];
  const root = realpathSync(cwd);
  for (const path of paths) {
    if (!safePath(path) || protectedPath(path, plan, config)) { throw Error('Trial changed protected or unsupported path'); }
    const full = join(root, path);
    let stat;
    try { stat = lstatSync(full); } catch (error) {
      if (error.code !== 'ENOENT') { throw error; }
      rows.push([path,'deleted',null]); continue;
    }
    const canonical = realpathSync(full), rel = relative(root, canonical);
    if (!stat.isFile() || stat.isSymbolicLink() || rel === '..' || rel.startsWith('..' + sep) ||
        isAbsolute(rel) || canonical !== full) { throw Error('Unsupported trial output file'); }
    bytes += stat.size;
    if (bytes > 32 * 1024 * 1024) { throw Error('Trial output byte limit exceeded'); }
    const content = readFileSync(full);
    if (content.length !== stat.size) { throw Error('Trial output changed during capture'); }
    rows.push([path, stat.mode & 0o111 ? '100755' : '100644', hash(content)]);
  }
  return { outputHash: jsonHash(rows), changedFiles: rows.length };
}
export function startTrial(cwd, plan, arm, input) {
  assertHead(cwd, plan, arm);
  const contextHash = declaredContext(plan, input);
  const output = outputHash(cwd, plan, arm);
  if (output.changedFiles) { throw Error('Evaluation trial must start clean'); }
  return { planId: plan.planId, arm, startCommit: plan[arm + 'Commit'],
    treeHash: plan.hardening.treeHashes[arm], runtimeHash: plan.hardening.runtimeHash, contextHash };
}
export function finishTrial(cwd, plan, arm, input, start) {
  const expected = startTrialIdentity(plan, arm);
  if (JSON.stringify(start) !== JSON.stringify(expected)) { throw Error('Evaluation start evidence mismatch'); }
  assertHead(cwd, plan, arm);
  if (declaredContext(plan,input) !== start.contextHash) { throw Error('Trial context changed'); }
  return { ...start, endCommit: plan[arm + 'Commit'], ...outputHash(cwd, plan, arm) };
}
function startTrialIdentity(plan, arm) {
  return { planId: plan.planId, arm, startCommit: plan[arm + 'Commit'],
    treeHash: plan.hardening.treeHashes[arm], runtimeHash: plan.hardening.runtimeHash,
    contextHash: jsonHash({ settings: plan.settings, environment: plan.environment }) };
}
export function validateTrial(plan, arm, evidence) {
  const { outputHash: output, changedFiles, ...identity } = evidence ?? {};
  if (JSON.stringify(identity) !== JSON.stringify({ ...startTrialIdentity(plan, arm),
      endCommit: plan[arm + 'Commit'] }) || !digestPattern.test(output ?? '') ||
      !Number.isSafeInteger(changedFiles) || changedFiles < 0 || changedFiles > 1000) {
    throw Error('Trial integrity evidence missing or mismatched');
  }
  return { outputHash: output, changedFiles };
}


export function verifyTrialOutput(cwd, plan, arm, expected) {
  assertHead(cwd, plan, arm);
  const observed = outputHash(cwd, plan, arm);
  if (observed.outputHash !== expected.outputHash || observed.changedFiles !== expected.changedFiles) {
    throw Error('Preserved trial output no longer matches the archived report');
  }
  return { ...observed, matches: true };
}
