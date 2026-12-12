import { readFileSync, statSync } from 'node:fs';
import { check } from '../triggers/engine/index.mjs';
import { collectCiAttempt, githubApi } from './ci-feedback/index.mjs';
import { reconcileMerged } from './reconciliation.mjs';

const hex = /^[a-f0-9]{64}$/;
export function notification(result, api, repository, branch, currentRun) {
  if (result.status!=='READY') return {...result,notification:'NONE'};
  if (!hex.test(result.recommendationId ?? '')) throw Error('Invalid trigger recommendation');
  const name = 'ai-context-ready-'+result.recommendationId;
  // A PR workflow may upload arbitrary artifacts. Only our trusted default-branch automation
  // can suppress a duplicate notice. Artifacts are temporary; expiry may cause a reminder.
  const previous = api('actions/artifacts?name='+name+'&per_page=100');
  if (!Array.isArray(previous.artifacts) || previous.total_count!==previous.artifacts.length) throw Error('Incomplete READY artifact lookup');
  for (const item of previous.artifacts) {
    const id = item.workflow_run?.id;
    if (item.expired || item.name!==name || !Number.isSafeInteger(id)) continue;
    if (id===currentRun) return {...result,notification:'ALREADY_NOTIFIED'}; // Previous attempt of this trusted run.
    const run = api('actions/runs/'+id);
    if (run.id===id && run.repository?.full_name===repository && run.head_repository?.full_name===repository &&
        run.head_branch===branch && run.path==='.github/workflows/ai-context-automation.yml' &&
        ['push','workflow_dispatch'].includes(run.event) && run.status==='completed' && run.conclusion==='success') {
      return {...result,notification:'ALREADY_NOTIFIED'};
    }
  }
  return {...result,notification:'NEW'};
}
function readEvent(env) {
  if (env.GITHUB_ACTIONS!=='true' || !env.GITHUB_EVENT_PATH || statSync(env.GITHUB_EVENT_PATH).size>512*1024) {
    throw Error('Use remote automation only in GitHub Actions');
  }
  return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
}
export function runAutomation(project, action, env=process.env) {
  const event = readEvent(env);
  const repository = env.GITHUB_REPOSITORY;
  const branch = project.config.github?.baseBranch;
  if (repository!==project.config.github?.repository || event.repository?.full_name!==repository ||
      event.repository.default_branch!==branch) throw Error('Automation requires configured default branch repository');
  const api = githubApi(repository);
  const dispatch = env.GITHUB_EVENT_NAME==='workflow_dispatch' && env.GITHUB_REF==='refs/heads/'+branch;
  let result;
  if (action==='feedback') {
    const run = env.GITHUB_EVENT_NAME==='workflow_run' && event.action==='completed' ? event.workflow_run :
      dispatch ? {id:Number(event.inputs?.run_id),run_attempt:Number(event.inputs?.attempt)} : null;
    if (!run) throw Error('Expected completed workflow_run or trusted manual replay');
    result = collectCiAttempt(project,repository,run.id,run.run_attempt,api);
    if (env.GITHUB_EVENT_NAME==='workflow_run' && result.head && result.head!==run.head_sha) throw Error('Event head mismatch');
  } else if (action==='reconcile') {
    if (!(dispatch || (env.GITHUB_EVENT_NAME==='push' && env.GITHUB_REF==='refs/heads/'+branch && event.after===env.GITHUB_SHA))) {
      throw Error('Reconciliation requires default-branch push or manual dispatch');
    }
    result=reconcileMerged(project,repository,env.GITHUB_SHA,{
      page:Number(event.inputs?.page||1),limit:Number(event.inputs?.limit||20),created:event.inputs?.created||''
    },api);
  } else if (action==='trigger') {
    if (!(dispatch || (env.GITHUB_EVENT_NAME==='push' && env.GITHUB_REF==='refs/heads/'+branch && event.after===env.GITHUB_SHA))) {
      throw Error('Trigger check requires default-branch push or manual dispatch');
    }
    const checked = check(project);
    if (checked.status!=='DISABLED' && checked.baseCommit!==env.GITHUB_SHA) throw Error('Trigger check must use exact merged commit');
    result = notification(checked,api,repository,branch,Number(env.GITHUB_RUN_ID));
  } else throw Error('Unknown remote automation action');
  process.stdout.write(JSON.stringify(result)+'\n');
}
