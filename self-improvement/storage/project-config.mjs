// An explicit opt-in acknowledges that every exported artifact becomes Git history.
export const projectDirectory = '.ai-context';
export function validateProjectStorage(config) {
  if (config === undefined) { return; }
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.keys(config).some(key => !['enabled', 'acknowledgeGitHistory'].includes(key)) ||
      typeof config.enabled !== 'boolean' ||
      (config.acknowledgeGitHistory !== undefined && typeof config.acknowledgeGitHistory !== 'boolean') ||
      (config.enabled && config.acknowledgeGitHistory !== true)) {
    throw Error('Project Storage requires explicit storage.project.enabled and acknowledgeGitHistory=true');
  }
}
