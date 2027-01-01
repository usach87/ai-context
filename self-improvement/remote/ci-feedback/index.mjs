import { execFileSync } from 'node:child_process';
import { feedbackId, groupFeedback, reportBinding } from '../../feedback/normalize/index.mjs';
import { notStarted } from '../../feedback/github.mjs';
import { blobSha, treeHash } from '../../feedback/code-evidence.mjs';
import { createRecord, maxArtifactBytes, parseRecord, validateRetrospectiveLinks } from '../../storage/project-records.mjs';

const sha = /^[a-f0-9]{40}$/;
const reportPath = /^\.ai-context\/reports\/run-(?:[a-f0-9-]{36}|[a-f0-9]{64})\.json$/;
const failures = new Set(['failure','timed_out','action_required','startup_failure','stale']);
const positive = value => Number.isSafeInteger(value) && value > 0;
const date = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw Error('Missing CI completion time');
  return new Date(value).toISOString();
};
export function githubApi(repository, execute = execFileSync) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw Error('Invalid GitHub repository');
  return path => JSON.parse(execute('gh', ['api','--hostname','github.com','repos/'+repository+'/'+path],
    { encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:30000, maxBuffer:16*1024*1024 }));
}
function listPages(api, path, key) {
  const values = [];
  for (let page=1; page<=3; page++) {
    const response = api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page);
    const items = key ? response[key] : response;
    if (!Array.isArray(items) || items.length>100) throw Error('Incomplete GitHub list');
    values.push(...items);
    if (items.length<100) {
      if (key && response.total_count!==values.length) throw Error('Incomplete GitHub page count');
      return values;
    }
  }
  throw Error('GitHub list exceeds bounded collection limit');
}
function readTree(api, commit) {
  if (!sha.test(commit ?? '')) throw Error('Invalid CI head');
  const ref = api('git/commits/'+commit);
  if (ref.sha!==commit || !sha.test(ref.tree?.sha ?? '')) throw Error('CI commit mismatch');
  const tree = api('git/trees/'+ref.tree.sha+'?recursive=1');
  if (tree.sha!==ref.tree.sha || tree.truncated!==false || !Array.isArray(tree.tree)) throw Error('Incomplete CI tree');
  return tree.tree;
}
function readReport(api, config, file) {
  if (file.type!=='blob' || file.mode!=='100644' || !positive(file.size) || file.size>maxArtifactBytes) {
    throw Error('Invalid CI report blob');
  }
  const blob = api('git/blobs/'+file.sha);
  if (blob.sha!==file.sha || blob.encoding!=='base64' || typeof blob.content!=='string') throw Error('Invalid CI blob response');
  const bytes = Buffer.from(blob.content,'base64');
  const content = bytes.toString('utf8');
  if (bytes.length!==file.size || !Buffer.from(content).equals(bytes) || blobSha(content)!==file.sha) throw Error('CI report blob integrity mismatch');
  const entry = parseRecord(config.projectId,file.path.slice('.ai-context/'.length),content);
  if (entry.kind!=='report') throw Error('Expected Task Report');
  return entry;
}
export function findPr(api, run, repository, branch) {
  // Branch names are discovery hints, not identity. GitHub may omit PR associations
  // immediately after merge or return a PR associated with another branch.
  const numbers = new Set();
  const add = rows => {
    if (!Array.isArray(rows) || rows.some(item=>!positive(item.number))) throw Error('Invalid PR association');
    for (const item of rows) numbers.add(item.number);
    if (numbers.size>100) throw Error('Too many PR associations');
  };
  add(run.pull_requests ?? []);
  add(listPages(api,'commits/'+run.head_sha+'/pulls'));
  const scope = 'pulls?state=all&head='+encodeURIComponent(repository.split('/')[0]+':'+run.head_branch)+
    '&base='+encodeURIComponent(branch);
  // Search closed as well as open PRs, even if the source ref was deleted.
  add(listPages(api,scope));
  const matches = [];
  for (const number of numbers) {
    const pr=api('pulls/'+number);
    if (pr.number!==number || pr.base?.repo?.full_name!==repository || pr.base.ref!==branch ||
        pr.head?.repo?.full_name!==repository || pr.head.ref!==run.head_branch) continue;
    if (pr.head.sha===run.head_sha ||
        listPages(api,'pulls/'+number+'/commits').some(commit=>commit.sha===run.head_sha)) matches.push(number);
  }
  if (matches.length!==1) throw Error('CI head has no unique same-repository PR association');
  return matches[0];
}
function normalizedJobs(jobs, run, {requiredJobs:required, conditionalJobs:conditional=[], gateJob}) {
  if (!Array.isArray(required) || !required.length || required.length>50 || new Set(required).size!==required.length) {
    throw Error('Invalid required CI jobs');
  }
  const selected = required.flatMap(name=>{
    const candidates = jobs.filter(job=>job.name===name);
    if (!candidates.length) return []; // Partial reruns need not repeat jobs which previously succeeded.
    if (candidates.length!==1) throw Error('Required CI job ambiguous');
    const job = candidates[0];
    if (job.run_id!==run.id || job.run_attempt!==run.run_attempt || job.head_sha!==run.head_sha || job.status!=='completed') {
      throw Error('CI job does not match exact completed run attempt');
    }
    const result = job.conclusion==='success'?'passed':failures.has(job.conclusion)?'failed':
      ['skipped','neutral'].includes(job.conclusion)?'skipped':'unknown';
    return [{name,result,conclusion:job.conclusion,completedAt:date(job.completed_at)}];
  });
  const failed = selected.filter(job=>job.result==='failed');
  // The gate job of the same attempt confirms that the plan allowed the skip. The check itself stays skipped.
  const gatePassed = selected.some(job=>job.name===gateJob && job.result==='passed');
  const accepted = job=>job.result==='passed' ||
    gatePassed && job.conclusion==='skipped' && conditional.includes(job.name);
  // The record of an attempt keeps GitHub's job results, so replaying an earlier attempt stays byte-identical.
  const status = failures.has(run.conclusion) && failed.length?(jobs.some(job=>failures.has(job.conclusion) && !notStarted(job))?'failed':'not_started'):
    run.conclusion==='success' && selected.length===required.length && selected.every(accepted)?'passed':'unknown';
  return {status,observedAt:selected.map(job=>job.completedAt).sort().at(-1),
    checks:selected.map(({name,result})=>({name,result})).sort((a,b)=>a.name.localeCompare(b.name))};
}
export function collectCiAttempt({config}, repository, runId, attempt, api = githubApi(repository)) {
  if (config.github?.repository!==repository) throw Error('CI repository mismatch');
  if (!config.modules?.selfImprovement || !config.storage?.project?.enabled || config.feedback?.autoSync!==true) {
    return {schemaVersion:1,status:'DISABLED',repository,artifacts:[]};
  }
  if (!positive(runId) || !positive(attempt)) throw Error('Expected exact workflow run ID and attempt');
  const endpoint = 'actions/runs/'+runId+'/attempts/'+attempt;
  const run = api(endpoint);
  if (run.id!==runId || run.run_attempt!==attempt || run.repository?.full_name!==repository ||
      run.head_repository?.full_name!==repository || run.event!=='pull_request' ||
      run.path!==config.github.workflow || run.status!=='completed' || !sha.test(run.head_sha ?? '')) {
    throw Error('CI run is not a completed configured same-repository PR workflow attempt');
  }
  const result = {schemaVersion:1,repository,runId,attempt,head:run.head_sha,artifacts:[]};
  // Superseded/cancelled runs are not QA failures. Do not feed skipped pre-report gates back into learning.
  if (!failures.has(run.conclusion) && run.conclusion!=='success') return {...result,status:'IGNORED_CONCLUSION'};
  const pr = findPr(api,run,repository,config.github.baseBranch);
  const added = new Map(listPages(api,'pulls/'+pr+'/files').filter(file=>
    file.status==='added' && reportPath.test(file.filename)).map(file=>[file.filename,file.sha]));
  const tree = readTree(api,run.head_sha);
  const codeTreeHash = treeHash(tree);
  const entries = [];
  for (const file of tree) {
    if (!reportPath.test(file.path) || added.get(file.path)!==file.sha) continue;
    const entry = readReport(api,config,file);
    const report = entry.record;
    if (report.codeEvidence?.treeHash!==codeTreeHash) continue;
    if (report.remote && (report.remote.repository!==repository || report.remote.pr!==pr)) throw Error('Remote report PR mismatch');
    // Match the exact code tree, not the current PR head. A later correction must not erase a failure.
    entries.push(entry);
  }
  if (!entries.length) return {...result,pr,status:'NO_BOUND_REPORT'};
  const {status,observedAt,checks} = normalizedJobs(listPages(api,endpoint+'/jobs','jobs'),run,config.github);
  if (status==='unknown') return {...result,pr,status:'UNVERIFIED_REQUIRED_JOBS'};
  // No code was checked. This is neither a QA failure nor a verified gate.
  if (status==='not_started') return {...result,pr,status:'NOT_STARTED'};
  const payload = groupFeedback({type:'ci',status,observedAt,
    data:{pr:{number:pr,headSha:run.head_sha,repository},checks,ciRun:{id:runId,attempt,workflow:run.path}}},
    entries.map(reportBinding));
  const normalized = createRecord(config.projectId,'feedback',{...payload,id:'0'.repeat(64),recordedAt:observedAt}).entry.record;
  const item = createRecord(config.projectId,'feedback',{...normalized,id:feedbackId(normalized)});
  validateRetrospectiveLinks(new Map([...entries.map(parent=>['reports/run-'+parent.record.runId+'.json',parent]),[item.key,item.entry]]));
  result.artifacts.push({path:'.ai-context/'+item.key,checksum:item.entry.checksum,content:item.content});
  result.artifacts.sort((a,b)=>a.path.localeCompare(b.path));
  return {...result,pr,status:'COLLECTED',ciStatus:status};
}
