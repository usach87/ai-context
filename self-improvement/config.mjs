import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { LocalStorage } from './storage/index.mjs';
import { triggerPolicy } from './triggers/policy.mjs';
import { validateAgents } from './agents/index.mjs';
import { validateProjectStorage } from './storage/project-config.mjs';

export const configName = 'ai-context.config.json';
export const controlsName = 'ai-context.controls.json';
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return !rel || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
};
export function projectRoot(cwd = process.cwd()) {
  let here = realpathSync(cwd);
  let nearestPackage;
  while (true) {
    if (existsSync(join(here, configName))) { return here; }
    if (existsSync(join(here, '.git'))) { return here; }
    if (!nearestPackage && existsSync(join(here, 'package.json'))) { nearestPackage = here; }
    const parent = dirname(here);
    if (parent === here) { return nearestPackage ?? realpathSync(cwd); }
    here = parent;
  }
}
function canonicalMissing(path) {
  if (existsSync(path)) { return realpathSync(path); }
  const parent = dirname(path);
  return parent === path ? path : join(canonicalMissing(parent), basename(path));
}
export function defaultConfig(root) {
  const name = basename(root).replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^[^a-zA-Z0-9]+/, '').slice(0, 60) || 'project';
  const suffix = createHash('sha256').update(root).digest('hex').slice(0, 12);
  return { projectId: name + '-' + suffix, modules: { selfImprovement: true },
    storage: { local: { path: '~/.local/state/ai-context/' + name + '-' + suffix } },
    telemetry: { enabled: true },
    evaluation: { controlsPath: controlsName } };
}
export function validateConfig(config) {
  if (!config || typeof config.projectId !== 'string' || !slug.test(config.projectId) || typeof config.modules?.selfImprovement !== 'boolean' ||
      typeof config.storage?.local?.path !== 'string' || !config.storage.local.path.trim()) {
    throw Error('Invalid projectId, modules.selfImprovement or storage.local.path');
  }
  if (config.storage.remote !== undefined) { throw Error('Remote Storage configuration is unsupported; use opt-in storage.project'); }
  validateProjectStorage(config.storage.project);
  triggerPolicy(config);
  validateAgents(config.agents);
  if (config.evaluation && !safeRelative(config.evaluation.controlsPath)) {
    throw Error('evaluation.controlsPath must be a safe project-relative file');
  }
  if (config.telemetry?.enabled !== undefined && typeof config.telemetry.enabled !== 'boolean') {
    throw Error('Invalid telemetry.enabled');
  }
  if (config.telemetry?.codex && typeof config.telemetry.codex.sessionsPath !== 'string') {
    throw Error('Invalid telemetry.codex.sessionsPath');
  }
  if (config.telemetry?.claude && typeof config.telemetry.claude.projectsPath !== 'string') {
    throw Error('Invalid telemetry.claude.projectsPath');
  }
  if (config.feedback !== undefined && (!config.feedback || typeof config.feedback !== 'object' ||
      Array.isArray(config.feedback) || Object.keys(config.feedback).some(key => key !== 'autoSync') ||
      typeof config.feedback.autoSync !== 'boolean' ||
      (config.feedback.autoSync && (!config.github || !config.storage.project?.enabled)))) {
    throw Error('feedback.autoSync requires explicit boolean, GitHub policy and Project Storage');
  }
  if (config.github) {
    const { repository, baseBranch, workflow, requiredJobs } = config.github;
    if (typeof repository !== 'string' || typeof baseBranch !== 'string' ||
        !/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[\w./-]+$/.test(baseBranch) ||
        baseBranch.includes('..') || baseBranch.startsWith('-') || !safeRelative(workflow) ||
        !workflow.startsWith('.github/workflows/') || !Array.isArray(requiredJobs) || !requiredJobs.length ||
        requiredJobs.some(x => typeof x !== 'string' || !x.trim()) || new Set(requiredJobs).size !== requiredJobs.length) {
      throw Error('Invalid GitHub repository, base branch, workflow or nonempty requiredJobs');
    }
    validateConditionalJobs(config.github);
  }
  return config;
}
// A skipped job is accepted only when a required job which always runs vouches for the skip.
function validateConditionalJobs({ requiredJobs, conditionalJobs, gateJob }) {
  if (conditionalJobs === undefined && gateJob === undefined) { return; }
  if (!Array.isArray(conditionalJobs) || !conditionalJobs.length ||
      new Set(conditionalJobs).size !== conditionalJobs.length ||
      conditionalJobs.some(name => !requiredJobs.includes(name)) ||
      !requiredJobs.includes(gateJob) || conditionalJobs.includes(gateJob)) {
    throw Error('github.conditionalJobs must be a nonempty subset of requiredJobs; github.gateJob must be another required job');
  }
}
export function safeRelative(path) {
  return typeof path === 'string' && /^[a-zA-Z0-9._/-]+$/.test(path) && !path.startsWith('/') &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}
export function expandPath(path, root) {
  return resolve(root, path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
}
export function readConfig(root) {
  const path = join(root, configName);
  if (lstatSync(path).isSymbolicLink()) { throw Error('Config must not be a symlink'); }
  return validateConfig(JSON.parse(readFileSync(path, 'utf8')));
}
export function readBaselineConfig(cwd, baseline) {
  const text = execFileSync('git', ['show', baseline + ':' + configName], { cwd, encoding: 'utf8' });
  return validateConfig(JSON.parse(text));
}
function projectIdentity(root) {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const canonical = realpathSync(common);
    return basename(canonical) === '.git' ? dirname(canonical) : canonical;
  } catch { return root; }
}
export function openProject(cwd = process.cwd(), { requireEnabled = true } = {}) {
  const root = projectRoot(cwd);
  const config = readConfig(root);
  if (requireEnabled && !config.modules.selfImprovement) { throw Error('Self-improvement is disabled'); }
  const path = expandPath(config.storage.local.path, root);
  const actual = canonicalMissing(path);
  let sourceRoot = root;
  try {
    sourceRoot = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch { /* Non-Git project. */ }
  if (inside(root, actual) || inside(actual, root) || inside(sourceRoot, actual) || inside(actual, sourceRoot)) {
    throw Error('Storage must be outside the project tree');
  }
  for (let parent = dirname(actual); parent !== dirname(parent); parent = dirname(parent)) {
    if (existsSync(join(parent, '.project.json'))) { throw Error('Storage cannot nest in another project store'); }
  }
  const store = new LocalStorage(actual);
  store.mkdir();
  const marker = '.project.json';
  store.writeOnce(marker, JSON.stringify({ projectId: config.projectId, projectIdentity: projectIdentity(root) }) + '\n');
  return { root, config, store };
}
