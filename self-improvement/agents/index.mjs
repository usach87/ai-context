import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

// The only place that knows agent-specific repository paths. Add a new agent as one entry;
// a project declares other agents in the `agents` list of its config.
// Files and directories are recognized at every level of the repository.
// closed: everything in the directory is protected, including its skills and instruction files.
// Unlisted content of a directory with `settings: true` is treated as protected settings.
export const agentRegistry = [
  { agent: 'shared', instructionFiles: ['AGENTS.md'], settingsFiles: [],
    directory: { name: '.agents', instructions: [], roles: [], skills: ['skills'], settings: false, closed: false } },
  { agent: 'codex', instructionFiles: ['AGENTS.override.md'], settingsFiles: [],
    directory: { name: '.codex', instructions: [], roles: ['agents'], skills: ['skills'], settings: true, closed: true } },
  { agent: 'claude', instructionFiles: ['CLAUDE.md', 'CLAUDE.local.md'], settingsFiles: ['.mcp.json'],
    directory: { name: '.claude', instructions: ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'rules'], roles: ['agents'],
      skills: ['skills', 'commands'], settings: true, closed: false } },
];
const serviceSkill = /^(?:task-reporting|learning-(?:agent|reviewer|evaluator|activator|monitor))(?:\.md)?$/i;
// Names are compared case-insensitively: common file systems open claude.md as CLAUDE.md.
const lower = value => value.toLowerCase();
const directories = new Map(agentRegistry.map(({ directory }) => [lower(directory.name), {
  ...directory, instructions: directory.instructions.map(lower) }]));
const instructionFiles = new Set(agentRegistry.flatMap(entry => entry.instructionFiles.map(lower)));
const settingsFiles = new Set(agentRegistry.flatMap(entry => entry.settingsFiles.map(lower)));
const configName = 'ai-context.config.json';
const pathTypes = { instructions: 'instruction', roles: 'role', skills: 'skill', settings: 'settings' };

export function validateAgents(agents) {
  if (agents === undefined) { return; }
  const names = new Set();
  if (!Array.isArray(agents) || agents.length > 20) { throw Error('agents must be a list of at most 20 entries'); }
  for (const entry of agents) {
    // Unknown keys are refused: a typo must not silently leave files unprotected.
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== 'name' && !Object.hasOwn(pathTypes, key)) ||
        typeof entry.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(entry.name) || names.has(entry.name)) {
      throw Error('Invalid agents entry: use a unique name with instructions, roles, skills or settings');
    }
    names.add(entry.name);
    const lists = Object.keys(pathTypes).filter(key => entry[key] !== undefined).map(key => entry[key]);
    if (!lists.length || lists.some(list => !Array.isArray(list) || !list.length || list.length > 50 ||
        list.some(path => typeof path !== 'string' || !/^[a-zA-Z0-9._/-]{1,250}$/.test(path) ||
          path.replace(/\/$/, '').split('/').some(part => !part || ['.', '..', '.git', '.ai-context', 'node_modules'].includes(part))))) {
      throw Error('Invalid agents paths: use nonempty lists of project-relative files or directories');
    }
  }
}

// Several matches: any protection wins, and a type covered by the fingerprint wins over settings.
function combine(matches) {
  const found = matches.filter(Boolean);
  if (!found.length) { return null; }
  return { type: (found.find(item => item.type !== 'settings') ?? found[0]).type, protected: found.some(item => item.protected) };
}

// A declared file or directory matches at every level; the trailing slash is optional.
// The declared path with the most segments decides.
function classifyDeclared(path, agents) {
  const full = lower('/' + path + '/');
  const matches = [];
  for (const [key, type] of Object.entries(pathTypes)) {
    for (const declared of agents.flatMap(entry => entry[key] ?? [])) {
      const rule = lower('/' + declared.replace(/\/$/, '') + '/');
      const index = full.indexOf(rule);
      if (index < 0) { continue; }
      const child = full.slice(index + rule.length).split('/')[0];
      matches.push({ depth: rule.split('/').length, type,
        protected: ['role', 'settings'].includes(type) || (type === 'skill' && serviceSkill.test(child)) });
    }
  }
  const deepest = Math.max(...matches.map(item => item.depth));
  return combine(matches.filter(item => item.depth === deepest));
}

// Returns null for ordinary files, otherwise { type, protected }.
// type: instruction, role, skill or settings; protected paths cannot be a proposal target.
// Declared agents only add: they never remove built-in protection or fingerprint coverage.
export function classifyAgentPath(path, agents = []) {
  return combine([...classifyBuiltIn(path), classifyDeclared(path, agents)]);
}

function classifyBuiltIn(path) {
  const parts = lower(path).split('/');
  const name = parts.at(-1);
  // Every agent directory in the path counts, for example .codex inside .agents or a skill.
  const matches = parts.map((part, index) => {
    const directory = directories.get(part);
    if (!directory) { return null; }
    const [first, second] = parts.slice(index + 1);
    // The directory itself is tracked only as a symbolic link or submodule.
    if (first === undefined) { return { type: 'instruction', protected: true }; }
    if (directory.roles.includes(first)) { return { type: 'role', protected: true }; }
    if (directory.skills.includes(first)) {
      return { type: 'skill', protected: directory.closed || serviceSkill.test(second ?? '') };
    }
    if (directory.instructions.includes(first)) { return { type: 'instruction', protected: directory.closed }; }
    return directory.settings ? { type: 'settings', protected: true } : null;
  });
  if (instructionFiles.has(name)) { matches.push({ type: 'instruction', protected: false }); }
  if (settingsFiles.has(name)) { matches.push({ type: 'settings', protected: true }); }
  return matches;
}

// Version 1 (records without instructionsHashVersion): AGENTS.md and SKILL.md of .agents and .codex.
// Version 2: instructions, roles and all skill files of every registered agent.
export const instructionsHashVersion = 2;
export const instructionsHashVersions = [1, 2];
const legacyInstruction = path => /(^|\/)AGENTS\.md$/.test(path) ||
  /(^|\/)(?:\.agents|\.codex)\/skills\/.*\/SKILL\.md$/.test(path);
// Targets refused before this registry existed; stored records with them are still invalid.
export const legacyProtected = path => /^\.codex\/(?:config|agents)/.test(path) ||
  /^\.agents\/skills\/(?:learning-(?:agent|reviewer|evaluator|activator|monitor)|task-reporting)\//.test(path);
const included = (version, agents) => {
  if (version === 1) { return legacyInstruction; }
  if (version === 2) { return path => ['instruction', 'role', 'skill'].includes(classifyAgentPath(path, agents)?.type); }
  throw Error('Unsupported instruction fingerprint version; use the package version that created the record');
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const git = (cwd, args, input) => execFileSync('git', args, { cwd, input, maxBuffer: 256 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'ignore'],
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_OPTIONAL_LOCKS: '0' } });

// The declared list belongs to the fingerprinted state itself.
function declaredAgents(text) {
  const agents = text === null ? undefined : JSON.parse(text).agents;
  validateAgents(agents);
  return agents ?? [];
}

function digest(rows, version, agents) {
  if (!rows.length) { return null; }
  const result = createHash('sha256');
  if (version > 1) { result.update('instructions-v' + version + (agents.length ? JSON.stringify(agents) : '')); }
  // Code unit order, independent of locale and Git path quoting.
  for (const row of rows.sort((a, b) => a[0] < b[0] ? -1 : Number(a[0] > b[0]))) { result.update(JSON.stringify(row)); }
  return result.digest('hex');
}

function blobs(cwd, ids) {
  if (!ids.length) { return []; }
  const output = git(cwd, ['cat-file', '--batch'], ids.join('\n') + '\n');
  let offset = 0;
  return ids.map(id => {
    const end = output.indexOf(10, offset);
    const [found, type, size] = output.subarray(offset, end).toString('utf8').split(' ');
    if (found !== id || type !== 'blob') { throw Error('Instruction object unavailable'); }
    offset = end + 1 + Number(size) + 1;
    return output.subarray(end + 1, offset - 1);
  });
}
const records = output => output.toString('utf8').split('\0').filter(Boolean);

// Version 2 hashes Git object IDs, so line ending and clean filters do not distinguish a clean checkout
// from its commit. A submodule is represented by its commit, a symbolic link by its target path.
export function committedInstructionsHash(cwd, commit, version = instructionsHashVersion) {
  if (!/^[a-f0-9]{40}$/.test(commit)) { throw Error('Invalid commit'); }
  const config = version === 1 ? '' : git(cwd, ['ls-tree', '--full-tree', commit, '--', configName]).toString('utf8');
  const agents = declaredAgents(config ? git(cwd, ['show', commit + ':' + configName]).toString('utf8') : null);
  const matches = included(version, agents);
  const entries = records(git(cwd, ['ls-tree', '-r', '-z', '--full-tree', commit])).map(line => {
    const tab = line.indexOf('\t');
    return { id: line.slice(0, tab).split(' ')[2], path: line.slice(tab + 1) };
  }).filter(entry => matches(entry.path));
  if (version > 1) { return digest(entries.map(entry => [entry.path, entry.id]), version, agents); }
  const contents = blobs(cwd, entries.map(entry => entry.id));
  return digest(entries.map((entry, index) => [entry.path, sha256(contents[index])]), version, agents);
}

function workingId(root, path) {
  const full = join(root, path);
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) { return null; }
  if (stat.isDirectory()) {
    // Only a submodule root has its own commit; another directory replaced the tracked entry.
    const [prefix, head] = git(full, ['rev-parse', '--show-prefix', 'HEAD']).toString('utf8').split('\n');
    return prefix ? null : head;
  }
  const args = stat.isSymbolicLink() ? ['hash-object', '--stdin', '--no-filters'] : ['hash-object', '--', path];
  return git(root, args, stat.isSymbolicLink() ? readlinkSync(full, { encoding: 'buffer' }) : undefined)
    .toString('utf8').trim();
}

// Current version only. Includes uncommitted and untracked files; ignored files stay invisible.
export function workingInstructionsHash(root) {
  const config = join(root, configName);
  const agents = declaredAgents(existsSync(config) ? readFileSync(config, 'utf8') : null);
  const matches = included(instructionsHashVersion, agents);
  const ids = new Map();
  for (const line of records(git(root, ['ls-files', '--stage', '-z']))) {
    const tab = line.indexOf('\t');
    const path = line.slice(tab + 1);
    if (matches(path)) { ids.set(path, line.slice(0, tab).split(' ')[1]); }
  }
  const changed = [...records(git(root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '--ignore-submodules=dirty', '-z'])),
    ...records(git(root, ['ls-files', '--others', '--exclude-standard', '-z']))];
  // git diff skips entries marked skip-worktree (S) or assume-unchanged (lower case); read those present on disk.
  for (const line of records(git(root, ['ls-files', '-v', '-z']))) {
    const path = line.slice(2);
    if (/^[Sa-z]/.test(line) && matches(path) &&
        lstatSync(join(root, path), { throwIfNoEntry: false })?.isDirectory() === false) { changed.push(path); }
  }
  // An untracked nested repository is listed with a trailing slash and cannot be committed as files.
  for (const path of new Set(changed)) {
    if (matches(path) && !path.endsWith('/')) { ids.set(path, workingId(root, path)); }
  }
  return digest([...ids], instructionsHashVersion, agents);
}
