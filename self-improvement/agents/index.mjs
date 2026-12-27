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
const serviceSkill = /^(?:task-reporting|learning-(?:agent|reviewer|evaluator|activator|monitor))(?:\.md)?$/;
const directories = new Map(agentRegistry.map(entry => [entry.directory.name, entry.directory]));
const instructionFiles = new Set(agentRegistry.flatMap(entry => entry.instructionFiles));
const settingsFiles = new Set(agentRegistry.flatMap(entry => entry.settingsFiles));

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

// A declared file or directory matches at every level; the trailing slash is optional.
function classifyDeclared(path, agents) {
  const full = '/' + path + '/';
  for (const [key, type] of Object.entries(pathTypes)) {
    for (const declared of agents.flatMap(entry => entry[key] ?? [])) {
      const rule = '/' + declared.replace(/\/$/, '') + '/';
      const index = full.indexOf(rule);
      if (index < 0) { continue; }
      const child = full.slice(index + rule.length).split('/')[0];
      return { type, protected: ['role', 'settings'].includes(type) || (type === 'skill' && serviceSkill.test(child)) };
    }
  }
  return null;
}

// Returns null for ordinary files, otherwise { type, protected }.
// type: instruction, role, skill or settings; protected paths cannot be a proposal target.
// Declared agents only add: they never remove built-in protection or fingerprint coverage.
export function classifyAgentPath(path, agents = []) {
  const known = classifyBuiltIn(path);
  const declared = classifyDeclared(path, agents);
  if (!known || !declared) { return known ?? declared; }
  return { type: known.type === 'settings' ? declared.type : known.type, protected: known.protected || declared.protected };
}

function classifyBuiltIn(path) {
  const parts = path.split('/');
  const name = parts.at(-1);
  // The outermost agent directory decides, for example for templates stored inside a skill.
  const index = parts.findIndex(part => directories.has(part));
  if (index >= 0) {
    const directory = directories.get(parts[index]);
    const [first, second] = parts.slice(index + 1);
    if (directory.roles.includes(first)) { return { type: 'role', protected: true }; }
    if (directory.skills.includes(first)) {
      return { type: 'skill', protected: directory.closed || serviceSkill.test(second ?? '') };
    }
    if (directory.instructions.includes(first)) { return { type: 'instruction', protected: directory.closed }; }
    if (directory.settings) {
      return { type: instructionFiles.has(name) ? 'instruction' : 'settings', protected: true };
    }
  }
  if (instructionFiles.has(name)) { return { type: 'instruction', protected: false }; }
  if (settingsFiles.has(name)) { return { type: 'settings', protected: true }; }
  return null;
}

// Version 1 (records without instructionsHashVersion): AGENTS.md and SKILL.md of .agents and .codex.
// Version 2: instructions, roles and all skill files of every registered agent.
export const instructionsHashVersion = 2;
export const instructionsHashVersions = [1, 2];
const legacyInstruction = path => /(^|\/)AGENTS\.md$/.test(path) ||
  /(^|\/)(?:\.agents|\.codex)\/skills\/.*\/SKILL\.md$/.test(path);
const included = (version, agents) => {
  if (version === 1) { return legacyInstruction; }
  if (version === 2) { return path => ['instruction', 'role', 'skill'].includes(classifyAgentPath(path, agents)?.type); }
  throw Error('Unsupported instruction fingerprint version; use the package version that created the record');
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const git = (cwd, args, input) => execFileSync('git', args, { cwd, input, maxBuffer: 256 * 1024 * 1024,
  stdio: ['pipe', 'pipe', 'ignore'],
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });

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

export function committedInstructionsHash(cwd, commit, version = instructionsHashVersion) {
  if (!/^[a-f0-9]{40}$/.test(commit)) { throw Error('Invalid commit'); }
  const config = version === 1 ? '' : git(cwd, ['ls-tree', '--full-tree', commit, '--', configName]).toString('utf8');
  const agents = declaredAgents(config ? git(cwd, ['show', commit + ':' + configName]).toString('utf8') : null);
  const matches = included(version, agents);
  // Submodules (160000) have no content in this repository; symbolic links are hashed by their target path.
  const entries = git(cwd, ['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8').split('\0').filter(Boolean)
    .map(line => {
      const [meta, path] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)];
      const [mode, , id] = meta.split(' ');
      return { mode, id, path };
    }).filter(entry => entry.mode !== '160000' && matches(entry.path));
  const contents = blobs(cwd, entries.map(entry => entry.id));
  return digest(entries.map((entry, index) => [entry.path, sha256(contents[index])]), version, agents);
}

// Includes uncommitted and untracked files; ignored files stay invisible.
export function workingInstructionsHash(root, version = instructionsHashVersion) {
  const config = join(root, configName);
  const agents = declaredAgents(version > 1 && existsSync(config) ? readFileSync(config, 'utf8') : null);
  const matches = included(version, agents);
  const paths = [...new Set(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
    .toString('utf8').split('\0'))].filter(path => path && matches(path));
  const rows = [];
  for (const path of paths) {
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (stat?.isDirectory()) { continue; }
    if (stat?.isSymbolicLink()) {
      rows.push([path, sha256(readlinkSync(full, { encoding: 'buffer' }))]);
    } else { rows.push([path, existsSync(full) ? sha256(readFileSync(full)) : null]); }
  }
  return digest(rows, version, agents);
}
