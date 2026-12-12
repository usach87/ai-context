import { readFileSync } from 'node:fs';
import { cliTaskKey } from '../identity.mjs';
import { LifecycleManager } from './manager/index.mjs';

const optionsFor = {
  start: ['issue', 'task-id', 'mode', 'task'],
  finish: ['run-id', 'summary', 'details', 'status'],
  intervention: ['run-id', 'event'],
  context: ['run-id'],
  preview: ['run-id'],
  export: ['run-id', 'preview'],
  validate: ['run-id', 'base'],
  status: ['run-id'],
  resume: ['run-id'],
  abandon: ['run-id', 'reason'],
};
function parse(action, args) {
  if (!Object.hasOwn(optionsFor, action)) { throw Error('Use task start|context|intervention|finish|preview|export|validate|status|resume|abandon'); }
  const options = Object.create(null);
  for (const arg of args) {
    const match = /^--([a-z-]+)=(.+)$/s.exec(arg);
    if (!match || !optionsFor[action].includes(match[1]) || Object.hasOwn(options, match[1])) {
      throw Error('Unsupported or duplicate task option');
    }
    options[match[1]] = match[2];
  }
  if (action !== 'start' && action !== 'status' && !options['run-id']) {
    throw Error('Specify the exact --run-id=UUID from task start or task status');
  }
  return options;
}
const readJson = path => path ? JSON.parse(readFileSync(path, 'utf8')) : {};
export function runCli(project) {
  const [action, ...args] = process.argv.slice(2);
  const options = parse(action, args);
  const manager = new LifecycleManager(project);
  const id = options['run-id'];
  let result;
  switch (action) {
    case 'start': result = manager.start({ issue: cliTaskKey(options.issue, options['task-id']),
      mode: options.mode, task: readJson(options.task) }); break;
    case 'finish': result = manager.finish(id, { summary: options.summary, details: readJson(options.details),
      status: options.status }); break;
    case 'intervention': {
      if (!options.event) { throw Error('Specify --event=/path/to/intervention.json'); }
      result = manager.intervention(id, readJson(options.event)); break;
    }
    case 'export': result = manager.export(id, options.preview); break;
    case 'validate': result = manager.validate(id, options.base); break;
    case 'abandon': result = manager.abandon(id, options.reason); break;
    default: result = manager[action](id);
  }
  console.log(JSON.stringify(result, null, 2));
}
export { LifecycleManager };
