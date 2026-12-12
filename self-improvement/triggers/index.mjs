import { readFileSync } from 'node:fs';
import { check, history, prepareRetrospective, recordRetrospective } from './engine/index.mjs';

const actions = { check: [], status: [], explain: [], history: ['limit'],
  prepare: ['recommendation', 'limit'], record: ['preparation', 'result'] };
export function runCli(project) {
  const [action, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(actions, action)) { throw Error('Use trigger check|status|explain|history|prepare|record'); }
  const opts = Object.create(null);
  for (const arg of args) {
    const match = /^--([a-z]+)=(.+)$/.exec(arg);
    if (!match || !actions[action].includes(match[1]) || Object.hasOwn(opts, match[1])) {
      throw Error('Invalid or duplicate trigger option');
    }
    opts[match[1]] = match[2];
  }
  let result;
  if (action === 'prepare') {
    result = prepareRetrospective(project, opts.recommendation, opts.limit === undefined ? 50 : Number(opts.limit));
  } else if (action === 'record') {
    if (!opts.result) { throw Error('Use --result=/path/to/retrospective-result.json'); }
    result = recordRetrospective(project, opts.preparation, JSON.parse(readFileSync(opts.result, 'utf8')));
  } else { result = action === 'history' ? history(project, opts.limit === undefined ? 20 : Number(opts.limit)) : check(project); }
  console.log(JSON.stringify(result, null, 2));
}
export { check, history, prepareRetrospective, recordRetrospective };
