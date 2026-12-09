import { execFileSync } from 'node:child_process';
const shaPattern = /^[a-f0-9]{40}$/;
function sha(value) {
  if (typeof value !== 'string' || !shaPattern.test(value)) { throw Error('Invalid commit SHA'); }
  return value;
}

function positive(value) {
  if (!Number.isSafeInteger(value) || value < 1) { throw Error('Invalid PR or CI number'); }
  return value;
}

function date(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) { throw Error('Invalid event timestamp'); }
  return value;
}


export function githubVerifier(policy) {
  if (!policy) { throw Error('Configure GitHub activation policy in reviewed baseline'); }
  const { repository: repo, baseBranch, workflow, requiredJobs } = policy;
  function api(path, execute = execFileSync) {
    try {
      return JSON.parse(execute('gh', ['api', '--hostname', 'github.com', 'repos/' + repo + '/' + path],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 8 * 1024 * 1024 }));
    } catch {
      throw Error('GitHub verification unavailable; check gh authentication and repository access');
    }
  }

  function mainHead(execute) {
    const ref = api('git/ref/heads/' + baseBranch, execute);
    if (ref.ref !== 'refs/heads/' + baseBranch || ref.object?.type !== 'commit') { throw Error('Invalid remote base ref'); }
    return sha(ref.object.sha);
  }

  function pull(number, expectedHead, execute) {
    const pr = api('pulls/' + positive(number), execute);
    if (pr.number !== number || pr.head?.sha !== expectedHead || pr.head?.repo?.full_name !== repo ||
        pr.base?.repo?.full_name !== repo || pr.base?.ref !== baseBranch ||
        pr.html_url !== 'https://github.com/' + repo + '/pull/' + number || pr.draft !== false) {
      throw Error('PR repository, branch or evaluated head mismatch');
    }
    return pr;
  }

  function successfulCi(pr, head, baseline, execute) {
    const number = pr.number;
    const path = 'actions/runs?head_sha=' + sha(head) + '&event=pull_request&per_page=100';
    const data = api(path, execute);
    if (!Array.isArray(data.workflow_runs) || data.total_count !== data.workflow_runs.length ||
        data.workflow_runs.length > 100) { throw Error('Incomplete CI run list'); }
    const runs = data.workflow_runs.filter(run => run.path === workflow && run.event === 'pull_request')
      .filter(run => run.head_sha === head && run.pull_requests?.some(pr => pr.number === number))
      .sort((a, b) => b.run_number - a.run_number);
    const run = runs[0];
    if (!run || !Number.isSafeInteger(run.run_number) || run.status !== 'completed' || run.conclusion !== 'success') {
      throw Error('Latest matching CI workflow is not successful');
    }
    const association = run.pull_requests.filter(item => item.number === number);
    if (association.length !== 1 || association[0].base?.ref !== baseBranch ||
        association[0].base?.sha !== baseline || association[0].head?.sha !== head ||
        association[0].base?.repo?.id !== positive(pr.base.repo.id) ||
        association[0].head?.repo?.id !== positive(pr.head.repo.id)) {
      throw Error('CI was not run against exact PR head and baseline');
    }
    const runId = positive(run.id);
    const attempt = positive(run.run_attempt);
    const jobs = api('actions/runs/' + runId + '/attempts/' + attempt + '/jobs?per_page=100', execute);
    if (!Array.isArray(jobs.jobs) || jobs.total_count !== jobs.jobs.length ||
        jobs.jobs.length !== requiredJobs.length ||
        requiredJobs.some(name => jobs.jobs.filter(job => job.name === name).length !== 1) ||
        jobs.jobs.some(job => job.status !== 'completed' || job.conclusion !== 'success')) {
      throw Error('Required CI jobs did not all succeed');
    }
    return { runId, attempt, completedAt: date(run.updated_at) };
  }

  return { mainHead, pull, successfulCi };
}
