import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createRecord, digest, maxRecords, maxStoreBytes, json,
  validateRetrospectiveLinks } from '../storage/project-records.mjs';
import { readCommittedRecords } from '../triggers/base.mjs';
import { localTree, treeHash } from '../feedback/code-evidence.mjs';
import { normalizeTask, normalizeOutcome } from '../reporting/report-v2/index.mjs';
import { committedInstructionsHash, instructionsHashVersion } from '../agents/index.mjs';
import { cliTaskKey } from '../identity.mjs';
import { version } from '../version.mjs';

const sha = /^[a-f0-9]{40}$/;
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const loginPattern = /^[A-Za-z0-9-]+(?:\[bot\])?$/;
const maxRequest = 24 * 1024;
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, GIT_NO_REPLACE_OBJECTS:'1', GIT_NO_LAZY_FETCH:'1',
    GIT_ALLOW_PROTOCOL:'', GIT_TERMINAL_PROMPT:'0' } }).trim();
function keys(value, allowed, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) { throw Error('Invalid ' + name + ' fields'); }
  return value;
}
function positive(value) {
  if (!Number.isSafeInteger(value) || value < 1) { throw Error('Invalid GitHub identifier'); }
  return value;
}
function date(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value) { throw Error('Expected canonical ISO timestamp'); }
  return value;
}
function samePr(pr, repo, number, request) {
  if (pr.number !== number || pr.state !== 'open' || pr.draft !== true ||
      pr.head?.repo?.full_name !== repo || pr.base?.repo?.full_name !== repo ||
      pr.base?.ref !== request.baseBranch || pr.base?.sha !== request.base ||
      pr.head?.sha !== request.head) { throw Error('Draft PR repository, base or exact head changed'); }
}

// Parse the creation event as data. Never execute comment text, PR files or supplied commands.
export function parseComment(event, repository, config) {
  if (!repoPattern.test(repository ?? '') || config.github?.repository !== repository ||
      event.repository?.full_name !== repository || event.action !== 'created' ||
      !event.issue?.pull_request || !event.comment || !loginPattern.test(event.comment.user?.login ?? '')) {
    throw Error('Expected a same-repository GitHub PR comment event');
  }
  const { body, id, created_at: createdAt } = event.comment;
  if (typeof body !== 'string' || Buffer.byteLength(body) > maxRequest ||
      !body.startsWith('/ai-context report\n')) { throw Error('Invalid remote report request'); }
  let payload;
  try { payload = JSON.parse(body.slice('/ai-context report\n'.length)); }
  catch { throw Error('Invalid remote request JSON'); }
  const request = keys(payload,
    ['taskId','base','head','startedAt','task','summary','status','details'], 'request');
  if (typeof request.taskId !== 'string') { throw Error('Invalid task ID'); }
  const issue = cliTaskKey(undefined, request.taskId);
  if (!sha.test(request.base ?? '') || !sha.test(request.head ?? '') || request.base === request.head ||
      !['completed','failed','cancelled'].includes(request.status)) { throw Error('Invalid requested base/head/status'); }
  const recordedAt = new Date(createdAt).toISOString();
  if (Date.parse(date(request.startedAt)) > Date.parse(recordedAt)) { throw Error('Task start follows request'); }
  const task = normalizeTask(keys(request.task,['category','complexity','acceptanceCriteria'],'task'));
  if (!task.category || !task.complexity || !task.acceptanceCriteria.length) {
    throw Error('Remote report requires category, complexity and criteria');
  }
  const details = keys(request.details,['outcome','checks','findings','decisions','delegations'],'details');
  const input = keys(details.outcome,['criteria','revisionCount','humanInterventions','unresolvedFindings','interventionTracking'],'outcome');
  if (!Array.isArray(input.criteria) || input.criteria.some(item => item?.source != null && item.source !== 'agent')) {
    throw Error('Remote request may only claim agent-reported criteria; CI/user/test evidence must be collected separately');
  }
  const outcome = normalizeOutcome(task,input);
  const number=positive(event.issue.number), commentId=positive(id);
  return { ...request, task, outcome, details, issue, repository, number, commentId, recordedAt,
    baseBranch:config.github.baseBranch, actor:event.comment.user.login, requestHash:digest(body) };
}

export function prepareRemoteReport({root,config}, request) {
  if (!config.modules.selfImprovement || !config.storage.project?.enabled ||
      config.github?.repository !== request.repository || config.github.baseBranch !== request.baseBranch) {
    throw Error('Remote report requires matching enabled project/GitHub policy');
  }
  if (git(root,['rev-parse','HEAD']) !== request.base) { throw Error('Trusted checkout must match PR base'); }
  if (git(root,['merge-base',request.base,request.head]) !== request.base) { throw Error('PR head must descend from base'); }
  const baseTree=localTree(root,request.base), headTree=localTree(root,request.head);
  const hash=treeHash(headTree);
  if (hash === treeHash(baseTree)) { throw Error('Remote report requires substantive code/config changes'); }
  const configBlob = tree => tree.find(item => item.path === 'ai-context.config.json')?.sha;
  if (!configBlob(baseTree) || configBlob(baseTree) !== configBlob(headTree)) {
    throw Error('Remote report cannot change ai-context.config.json; use a local managed task');
  }
  const previous=readCommittedRecords(root,config.projectId,request.base).records;
  const current=readCommittedRecords(root,config.projectId,request.head).records;
  for (const [key,entry] of previous) {
    if (current.get(key)?.checksum !== entry.checksum) { throw Error('Historical evidence changed or deleted'); }
  }
  if ([...current].some(([key,entry]) => !previous.has(key) && entry.kind === 'report' &&
      entry.record.codeEvidence?.treeHash === hash)) { throw Error('PR already has a new bound report for this code tree'); }
  const runId=digest(JSON.stringify([request.repository,request.number,request.commentId,request.head]));
  const observations=request.details.checks ?? [];
  if (!Array.isArray(observations)) { throw Error('Invalid remote checks'); }
  const checks=observations.map(item=>{
    keys(item,['name','result'],'check');
    if (typeof item.name !== 'string' || typeof item.result !== 'string' || !item.result.trim()) {
      throw Error('Invalid remote check observation');
    }
    return {name:item.name,result:'Agent-reported: '+item.result};
  });
  const instructionsHash=committedInstructionsHash(root,request.base);
  const report=createRecord(config.projectId,'report',{
    schemaVersion:2, issue:request.issue, runId, source:'manual', startedAt:request.startedAt,
    recordedAt:request.recordedAt, summary:request.summary, status:request.status, task:request.task,
    configuration:{baseCommit:request.base,instructionsHash,
      ...(instructionsHash ? {instructionsHashVersion} : {}),
      model:null,aiContextVersion:version},
    usage:null,usageByRole:{root:null,subagents:null},telemetry:{status:'unavailable',reason:'manual-mode'},
    outcome:request.outcome,checks,findings:request.details.findings??[],decisions:request.details.decisions??[],
    delegations:request.details.delegations??[],codeEvidence:{commit:request.head,treeHash:hash},
    remote:{provider:'github-actions',repository:request.repository,pr:request.number,
      commentId:request.commentId,requestHash:request.requestHash,timing:'agent-reported'},
  });
  if (current.has(report.key)) { throw Error('Remote report already exists'); }
  current.set(report.key,report.entry);
  if (current.size>maxRecords ||
      [...current.values()].reduce((sum,entry)=>sum+Buffer.byteLength(json(entry)),0)>maxStoreBytes-1024) {
    throw Error('Project Storage size limit exceeded');
  }
  validateRetrospectiveLinks(current);
  return {schemaVersion:1,repository:request.repository,pr:request.number,commentId:request.commentId,
    base:request.base,head:request.head,path:'.ai-context/'+report.key,checksum:report.entry.checksum,
    content:report.content};
}

export function githubReport(project,event,repository,execute=execFileSync) {
  const request=parseComment(event,repository,project.config);
  const api=path=>JSON.parse(execute('gh',['api','--hostname','github.com','repos/'+repository+'/'+path],
    {encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:2*1024*1024}));
  // Association alone is not write permission; query actual collaborator permission.
  const permission=api('collaborators/'+encodeURIComponent(request.actor)+'/permission');
  if (!['admin','maintain','write'].includes(permission.permission)) { throw Error('Remote report requires repository write permission'); }
  const path='pulls/'+request.number;
  samePr(api(path),repository,request.number,request);
  const result=prepareRemoteReport(project,request);
  samePr(api(path),repository,request.number,request);
  return result;
}

export async function runCli(project) {
  if (process.argv.length===3 && ['feedback','trigger','reconcile'].includes(process.argv[2])) {
    const { runAutomation } = await import('./automation.mjs');
    return runAutomation(project,process.argv[2]);
  }
  if (process.argv.length!==3 || process.argv[2]!=='github' ||
      process.env.GITHUB_ACTIONS!=='true' || process.env.GITHUB_EVENT_NAME!=='issue_comment') {
    throw Error('Use remote github only in the trusted issue_comment workflow');
  }
  const file=process.env.GITHUB_EVENT_PATH;
  if (!file || statSync(file).size>512*1024) { throw Error('Invalid GitHub event file'); }
  const event=JSON.parse(readFileSync(file,'utf8'));
  process.stdout.write(JSON.stringify(githubReport(project,event,process.env.GITHUB_REPOSITORY))+'\n');
}
