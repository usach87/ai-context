const object = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) { throw Error('Invalid trigger policy fields'); }
};
export const rules = [
  ['TASK_VOLUME', 'taskVolume', 'minNewTasks', 5],
  ['QA_FAILURES', 'qaFailures', 'minTasks', 3],
  ['HUMAN_INTERVENTIONS', 'humanInterventions', 'minTasks', 3],
];
export function triggerPolicy(config) {
  const input = config.selfImprovement?.triggers;
  if (input === undefined) { return { enabled: false }; }
  keys(input, ['enabled', 'baseRef', ...rules.map(rule => rule[1]), 'adoptions']);
  if (typeof input.enabled !== 'boolean') { throw Error('Trigger policy requires boolean enabled'); }
  if (input.baseRef !== undefined && (typeof input.baseRef !== 'string' ||
      !/^refs\/(?:heads|remotes)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(input.baseRef) ||
      input.baseRef.includes('..') || input.baseRef.includes('//') ||
      input.baseRef.split('/').some(part => part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock')) ||
      input.baseRef.endsWith('/'))) { throw Error('Trigger baseRef must be a full local branch or remote-tracking ref'); }
  const policy = { enabled: input.enabled, baseRef: input.baseRef ?? null };
  for (const [, name, field, fallback] of rules) {
    const rule = input[name] === undefined ? {} : input[name];
    keys(rule, ['enabled', field]);
    const enabled = rule.enabled ?? true;
    const threshold = rule[field] ?? fallback;
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(threshold) || threshold < 1 || threshold > 50) {
      throw Error('Invalid trigger threshold (1–50) or enabled flag: ' + name);
    }
    policy[name] = { enabled, [field]: threshold };
  }
  // Present only when configured, so existing policies keep their identity.
  if (input.adoptions !== undefined) {
    keys(input.adoptions, ['enabled']);
    if (typeof input.adoptions.enabled !== 'boolean') { throw Error('Trigger adoptions requires boolean enabled'); }
    policy.adoptions = { enabled: input.adoptions.enabled };
  }
  if (policy.enabled && (!config.modules?.selfImprovement || !config.storage?.project?.enabled || !policy.baseRef)) {
    throw Error('Triggers require enabled Self-Improvement, Project Storage and explicit baseRef');
  }
  return policy;
}
