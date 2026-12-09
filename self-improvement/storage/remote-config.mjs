// Remote storage is opt-in. The data ref is intentionally not configurable to a code branch.
export const dataBranch = 'ai-context-data';
export function validateRemote(remote) {
  if (remote === undefined) { return; }
  if (!remote || typeof remote !== 'object' || Array.isArray(remote) ||
      Object.keys(remote).some(key => !['enabled', 'adapter', 'repository', 'branch'].includes(key)) ||
      typeof remote.enabled !== 'boolean') { throw Error('Invalid storage.remote configuration'); }
  if (!remote.enabled && Object.keys(remote).length === 1) { return; }
  if (remote.adapter !== 'github' || typeof remote.repository !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(remote.repository) ||
      remote.repository.split('/')[1] === '.' || remote.repository.split('/')[1] === '..' ||
      (remote.branch !== undefined && remote.branch !== dataBranch)) {
    throw Error('Remote storage requires a GitHub owner/repo and branch ai-context-data');
  }
}
