import test from 'node:test';
import assert from 'node:assert/strict';
import { blobSha, treeHash } from '../../feedback/code-evidence.mjs';
import { createRecord, digest, parseRecord, validateRetrospectiveLinks } from '../../storage/project-records.mjs';
import { assess } from '../../triggers/engine/index.mjs';
import { triggerPolicy } from '../../triggers/policy.mjs';
import { collectCiAttempt } from './index.mjs';
import { feedbackLinks } from '../../feedback/normalize/index.mjs';
import { notification } from '../automation.mjs';
import { reconcileRecords } from '../reconciliation.mjs';

const repository='fixture/project', head='1'.repeat(40), newer='2'.repeat(40), code='3'.repeat(40),
  treeSha='4'.repeat(40), base='5'.repeat(40), now='2026-01-01T10:00:00.000Z';
const workflow='.github/workflows/ci.yml';
const config={projectId:'fixture',modules:{selfImprovement:true},storage:{project:{enabled:true}},
  feedback:{autoSync:true},github:{repository,baseBranch:'main',workflow,requiredJobs:['code','browser','gate']},
  selfImprovement:{triggers:{enabled:true,baseRef:'refs/remotes/origin/main',taskVolume:{minNewTasks:5},
    qaFailures:{minTasks:3},humanInterventions:{minTasks:3}}}};
const context={config};
const conditionalContext={config:{...config,github:{...config.github,conditionalJobs:['browser'],gateJob:'gate'}}};
function fixture({number=10,attempt=1,conclusion='failure',jobNames=['code','browser','gate'],
  reportPresent=true,association=[],issue='task-browser-fix',project=context,conclusions={}}={}) {
  const substantive=[{path:'app.js',type:'blob',mode:'100644',sha:'6'.repeat(40)}];
  const commentId=42;
  const taskRunId=digest(JSON.stringify([repository,7,commentId,code]));
  const task={category:'fix',complexity:'small',acceptanceCriteria:[{id:'one',description:'Verify change'}]};
  const parent=createRecord(config.projectId,'report',{
    schemaVersion:2,issue,runId:taskRunId,summary:'Fix browser check',status:'completed',recordedAt:now,startedAt:now,source:'manual',
    task,configuration:{baseCommit:base,instructionsHash:null,model:null,aiContextVersion:'0.4.10'},
    usage:null,usageByRole:{root:null,subagents:null},outcome:{verificationStatus:'passed',
      criteria:[{id:'one',status:'passed',source:'agent',evidence:'Inspected change'}],criteriaMet:1,criteriaTotal:1,
      revisionCount:null,humanInterventions:null,unresolvedFindings:null},
    delegations:[],findings:[],checks:[],decisions:[],codeEvidence:{commit:code,treeHash:treeHash(substantive)},
    telemetry:{status:'unavailable',reason:'manual-mode'},
    remote:{provider:'github-actions',repository,pr:7,commentId,requestHash:'a'.repeat(64),timing:'agent-reported'}});
  const path='.ai-context/'+parent.key;
  const blob={path,sha:blobSha(parent.content),size:Buffer.byteLength(parent.content),type:'blob',mode:'100644'};
  const run={id:number,run_attempt:attempt,repository:{full_name:repository},head_repository:{full_name:repository},
    head_sha:head,head_branch:'fix/browser',event:'pull_request',status:'completed',conclusion,path:workflow,pull_requests:association};
  const jobs=jobNames.map(name=>({name,run_id:number,run_attempt:attempt,head_sha:head,status:'completed',completed_at:now,
    conclusion:conclusions[name]??(conclusion==='success'||name==='code'?'success':'failure')}));
  const responses=new Map([
    ['actions/runs/'+number+'/attempts/'+attempt,run],
    ['commits/'+head+'/pulls?per_page=100&page=1',[{number:7}]],
    ['pulls/7',{number:7,base:{ref:'main',repo:{full_name:repository}},head:{ref:'fix/browser',sha:newer,repo:{full_name:repository}}}],
    ['pulls?state=all&head=fixture%3Afix%2Fbrowser&base=main&per_page=100&page=1',[{number:7}]],
    ['pulls/7/commits?per_page=100&page=1',[{sha:head}]],
    ['pulls/7/files?per_page=100&page=1',[{filename:path,status:'added',sha:blob.sha}]],
    ['git/commits/'+head,{sha:head,tree:{sha:treeSha}}],
    ['git/trees/'+treeSha+'?recursive=1',{sha:treeSha,truncated:false,tree:reportPresent?[...substantive,blob]:substantive}],
    ['git/blobs/'+blob.sha,{sha:blob.sha,encoding:'base64',content:Buffer.from(parent.content).toString('base64')}],
    ['actions/runs/'+number+'/attempts/'+attempt+'/jobs?per_page=100&page=1',{total_count:jobs.length,jobs}],
  ]);
  const api=path=>{assert.ok(responses.has(path),'unexpected API '+path);return responses.get(path);};
  return {api,parent,responses,run,jobs,collect:()=>collectCiAttempt(project,repository,number,attempt,api)};
}
const entry=artifact=>parseRecord(config.projectId,artifact.path.slice('.ai-context/'.length),artifact.content);
test('historical failed head is bound to the exact report even when the current PR head changed and run has no PRs',()=>{
  const {collect,parent}=fixture();
  const result=collect();
  assert.equal(result.status,'COLLECTED');assert.equal(result.ciStatus,'failed');assert.equal(result.pr,7);
  const event=entry(result.artifacts[0]);
  assert.equal(event.record.data.pr.headSha,head);
  assert.equal(event.record.schemaVersion,2);
  assert.equal(event.record.data.reports[0].reportChecksum,parent.entry.checksum);
  assert.deepEqual(event.record.data.ciRun,{id:10,attempt:1,workflow});
  assert.deepEqual(event.record.data.checks,[{name:'browser',result:'failed'},{name:'code',result:'passed'},{name:'gate',result:'failed'}]);
  validateRetrospectiveLinks(new Map([[parent.key,parent.entry],[result.artifacts[0].path,event]]));
  assert.deepEqual(collect(),result,'replay must be byte-identical');
});
test('failed attempts and a later successful rerun retain distinct evidence, count one QA task',()=>{
  const failed=fixture(), partial=fixture({attempt:2,jobNames:['browser']}),
    success=fixture({attempt:3,conclusion:'success'});
  const events=[failed,partial,success].map(f=>entry(f.collect().artifacts[0]));
  assert.equal(new Set(events.map(e=>e.record.id)).size,3);
  assert.deepEqual(events.map(e=>e.record.status),['failed','failed','passed']);
  const result=assess(new Map([['report',failed.parent.entry],...events.map(e=>[e.record.id,e])]),triggerPolicy(config));
  assert.equal(result.signals.find(s=>s.type==='QA_FAILURES').actual,1);
  assert.equal(result.newTasks,1);
});
test('cancelled and pre-report workflows do not create fake QA failures',()=>{
  assert.equal(fixture({conclusion:'cancelled'}).collect().status,'IGNORED_CONCLUSION');
  assert.equal(fixture({reportPresent:false}).collect().status,'NO_BOUND_REPORT');
});
test('partial successful rerun cannot falsely claim the full required gate passed',()=>{
  assert.equal(fixture({attempt:2,conclusion:'success',jobNames:['browser']}).collect().status,'UNVERIFIED_REQUIRED_JOBS');
});
test('a skipped conditional job is accepted when the gate job passed and stays skipped in the record',()=>{
  const {collect,parent}=fixture({conclusion:'success',conclusions:{browser:'skipped'},project:conditionalContext});
  const result=collect();
  assert.equal(result.status,'COLLECTED');assert.equal(result.ciStatus,'passed');
  const event=entry(result.artifacts[0]);
  assert.equal(event.record.status,'passed');
  assert.deepEqual(event.record.data.checks,[{name:'browser',result:'skipped'},{name:'code',result:'passed'},{name:'gate',result:'passed'}]);
  validateRetrospectiveLinks(new Map([[parent.key,parent.entry],[result.artifacts[0].path,event]]));
  assert.deepEqual(collect(),result,'replay must be byte-identical');
});
test('a skip without a matching policy, a passed gate or a present job is not a green gate',()=>{
  const status=options=>fixture({conclusion:'success',project:conditionalContext,...options}).collect().status;
  assert.equal(status({project:context,conclusions:{browser:'skipped'}}),'UNVERIFIED_REQUIRED_JOBS','no policy');
  assert.equal(status({conclusions:{code:'skipped'}}),'UNVERIFIED_REQUIRED_JOBS','job is not conditional');
  assert.equal(status({conclusions:{browser:'skipped',gate:'skipped'}}),'UNVERIFIED_REQUIRED_JOBS','gate did not pass');
  assert.equal(status({conclusions:{browser:'neutral'}}),'UNVERIFIED_REQUIRED_JOBS','neutral is not a skip');
  assert.equal(status({jobNames:['code','gate']}),'UNVERIFIED_REQUIRED_JOBS','missing is not skipped');
  assert.equal(status({jobNames:['code','browser'],conclusions:{browser:'skipped'}}),'UNVERIFIED_REQUIRED_JOBS','gate is missing');
});
test('the conditional policy does not change records of failed or fully passed attempts',()=>{
  for(const conclusion of ['failure','success']){
    const result=fixture({conclusion,project:conditionalContext}).collect();
    assert.deepEqual(result,fixture({conclusion}).collect());
    assert.equal(result.ciStatus,conclusion==='failure'?'failed':'passed');
  }
});
test('reject wrong job head, foreign repo, wrong workflow and corrupted report bytes',()=>{
  const wrongHead=fixture();wrongHead.jobs[0].head_sha=newer;
  assert.throws(wrongHead.collect,/exact completed run attempt/);
  const wrongRepo=fixture();wrongRepo.run.head_repository.full_name='other/project';
  assert.throws(wrongRepo.collect,/same-repository/);
  const wrongWorkflow=fixture();wrongWorkflow.run.path='.github/workflows/other.yml';
  assert.throws(wrongWorkflow.collect,/configured/);
  const bad=fixture();const key=[...bad.responses.keys()].find(k=>k.startsWith('git/blobs/'));
  bad.responses.get(key).content=Buffer.from('bad').toString('base64');
  assert.throws(bad.collect,/integrity mismatch/);
});
test('missing or ambiguous same-repository PR fails closed; old report blob must still be immutable',()=>{
  const missing=fixture();missing.responses.set('commits/'+head+'/pulls?per_page=100&page=1',[]);
  missing.responses.set('pulls?state=all&head=fixture%3Afix%2Fbrowser&base=main&per_page=100&page=1',[]);
  assert.throws(missing.collect,/no unique/);
  const changed=fixture();changed.responses.get('pulls/7/files?per_page=100&page=1')[0].sha='f'.repeat(40);
  assert.equal(changed.collect().status,'NO_BOUND_REPORT');
});
test('READY notification is stable, does not trust a PR artifact, and never invokes learning',()=>{
  const result={status:'READY',recommendationId:'a'.repeat(64)};
  const name='ai-context-ready-'+result.recommendationId;
  const artifacts={total_count:1,artifacts:[{name,expired:false,workflow_run:{id:99}}]};
  const run={id:99,repository:{full_name:repository},head_repository:{full_name:repository},
    head_branch:'main',path:'.github/workflows/ai-context-automation.yml',event:'pull_request',status:'completed',conclusion:'success'};
  const api=path=>path.startsWith('actions/artifacts?')?artifacts:run;
  assert.equal(notification(result,api,repository,'main',100).notification,'NEW');
  run.event='push';
  assert.equal(notification(result,api,repository,'main',100).notification,'ALREADY_NOTIFIED');
  assert.equal(notification(result,api,repository,'main',99).notification,'ALREADY_NOTIFIED');
  assert.equal(notification({status:'NOT_READY'},()=>{throw Error('must not fetch')},repository,'main',100).notification,'NONE');
  artifacts.artifacts[0].expired=true;
  assert.equal(notification(result,api,repository,'main',100).notification,'NEW');
});

test('closed or merged PR is discovered by branch fallback but verified by historical commit',()=>{
  const f=fixture();
  f.responses.set('commits/'+head+'/pulls?per_page=100&page=1',[]);
  f.responses.get('pulls/7').state='closed';
  f.responses.get('pulls/7').merged=true;
  assert.equal(f.collect().pr,7);
  f.responses.set('pulls/7/commits?per_page=100&page=1',[{sha:newer}]);
  assert.throws(f.collect,/no unique/);
});
test('reused branch with another PR cannot steal historical feedback',()=>{
  const f=fixture();
  f.responses.set('pulls?state=all&head=fixture%3Afix%2Fbrowser&base=main&per_page=100&page=1',[{number:7},{number:8}]);
  f.responses.set('pulls/8',{...f.responses.get('pulls/7'),number:8});
  f.responses.set('pulls/8/commits?per_page=100&page=1',[{sha:newer}]);
  assert.equal(f.collect().pr,7);
  f.responses.set('pulls/8/commits?per_page=100&page=1',[{sha:head}]);
  assert.throws(f.collect,/no unique/);
});

function reconciliationFixture({captured=true, prior=[], missingParent=false, more=false, pending=false, brokenAttempt=false}={}){
  const failed=fixture(), passed=fixture({attempt:2,conclusion:'success'});
  const run={...passed.run,run_attempt:2,status:pending?'in_progress':'completed'};
  const records=new Map(missingParent?[]:[[failed.parent.key,failed.parent.entry]]);
  for(const artifact of prior)records.set(artifact.path.slice('.ai-context/'.length),entry(artifact));
  const inventory='actions/workflows/ci.yml/runs?event=pull_request&per_page=20&page=1';
  const api=path=>{
    if(path===inventory)return {total_count:more?21:1,workflow_runs:[run]};
    if(path.startsWith('actions/artifacts?name=')){
      const name=path.split('name=')[1].split('&')[0];
      return {total_count:captured?1:0,artifacts:captured?[{name,expired:false,workflow_run:{id:99}}]:[]};
    }
    if(path==='actions/runs/99')return {id:99,path:'.github/workflows/ai-context-automation.yml',repository:{full_name:repository},
      head_repository:{full_name:repository},head_branch:'main',event:'workflow_run',status:'completed',conclusion:'success'};
    if(failed.responses.has(path))return failed.responses.get(path);
    if(passed.responses.has(path))return passed.responses.get(path);
    throw Error('unexpected '+path);
  };
  const collect=(project,repo,id,attempt)=>{
    if(brokenAttempt&&attempt===1)throw Error('expired');
    return collectCiAttempt(project,repo,id,attempt,attempt===1?failed.api:passed.api);
  };
  const reconcile=()=>reconcileRecords(context,repository,records,{},api,collect);
  return {failed,passed,records,reconcile};
}
test('reconciliation finds collected but unimported feedback and reconstructs exact original failed attempt',()=>{
  const {failed,passed,reconcile}=reconciliationFixture();
  const result=reconcile();
  assert.equal(result.status,'IMPORT_REQUIRED');
  assert.equal(result.scanned,2);
  assert.equal(result.coverage.missingArtifacts,2);
  assert.equal(result.coverage.reportsWithoutCommittedExactCI,1);
  assert.deepEqual(result.observations.map(x=>[x.ciStatus,x.status]),[
    ['failed','CAPTURED_NOT_IMPORTED'],['passed','CAPTURED_NOT_IMPORTED']]);
  assert.deepEqual(result.artifacts.map(a=>a.content).sort(),[failed.collect().artifacts[0].content,passed.collect().artifacts[0].content].sort());
  assert.deepEqual(reconcile(),result);
});
test('historical backfill reconstructs missing artifacts after expiry, even when success already imported',()=>{
  const passed=fixture({attempt:2,conclusion:'success'}).collect().artifacts;
  const {failed,records,reconcile}=reconciliationFixture({captured:false,prior:passed});
  const result=reconcile();
  assert.equal(result.status,'IMPORT_REQUIRED');
  assert.deepEqual(result.observations.map(x=>x.status),['RECOVERED_NOT_IMPORTED','IMPORTED']);
  assert.deepEqual(result.artifacts,failed.collect().artifacts);
  const a=result.artifacts[0];records.set(a.path.slice('.ai-context/'.length),entry(a));
  const after=reconcile();assert.equal(after.status,'CHECKED_WINDOW');assert.equal(after.artifacts.length,0);
  assert.equal(after.coverage.committedExactAttempts,2);
  assert.equal(assess(records,triggerPolicy(config)).signals.find(x=>x.type==='QA_FAILURES').actual,1);
});
test('reconciliation reports missing parents and unavailable old attempts rather than false completeness',()=>{
  const missing=reconciliationFixture({missingParent:true}).reconcile();
  assert.equal(missing.status,'INCOMPLETE');assert.equal(missing.artifacts.length,0);
  assert.equal(missing.gaps[0].reason,'PARENT_NOT_MERGED');
  const broken=reconciliationFixture({brokenAttempt:true}).reconcile();
  assert.equal(broken.gaps[0].reason,'CI_OR_PR_EVIDENCE_UNAVAILABLE');
  assert.equal(broken.observations[0].status,'UNAVAILABLE');
});
test('bounded scan never claims global completeness and pending attempts are not invented',()=>{
  const failed=fixture().collect().artifacts,passed=fixture({attempt:2,conclusion:'success'}).collect().artifacts;
  const more=reconciliationFixture({prior:[...failed,...passed],more:true}).reconcile();
  assert.equal(more.status,'INCOMPLETE');assert.equal(more.window.nextPage,2);
  const pending=reconciliationFixture({prior:failed,pending:true}).reconcile();
  assert.equal(pending.status,'INCOMPLETE');assert.equal(pending.observations[1].status,'PENDING_CI');
});
test('unbound legacy aggregate feedback cannot suppress exact attempt recovery',()=>{
  const {failed,records,reconcile}=reconciliationFixture({captured:false});
  const r=feedbackLinks(entry(failed.collect().artifacts[0]).record)[0];
  const {ciRun,...data}=r.data;
  const {id,recordedAt,...payload}={...r,data};
  const item=createRecord(config.projectId,'feedback',{...payload,id:digest(JSON.stringify(payload)),recordedAt});
  records.set(item.key,item.entry);
  assert.equal(reconcile().coverage.missingArtifacts,2);
});

test('remote collector groups multiple bound reports and deterministic replay preserves all links',()=>{
  const f=fixture();
  const extra=createRecord(config.projectId,'report',{
    ...f.parent.entry.record, issue:'task-second', runId:'00000001-1111-4111-8111-111111111111',
    remote:undefined,
  });
  const path='.ai-context/'+extra.key;
  const blob={path,sha:blobSha(extra.content),size:Buffer.byteLength(extra.content),type:'blob',mode:'100644'};
  f.responses.get('pulls/7/files?per_page=100&page=1').push({filename:path,status:'added',sha:blob.sha});
  f.responses.get('git/trees/'+treeSha+'?recursive=1').tree.push(blob);
  f.responses.set('git/blobs/'+blob.sha,{sha:blob.sha,encoding:'base64',content:Buffer.from(extra.content).toString('base64')});
  const result=f.collect();
  assert.equal(result.artifacts.length,1);
  const grouped=entry(result.artifacts[0]);
  assert.equal(grouped.record.data.reports.length,2);
  assert.deepEqual(f.collect(),result);
  const parents=[[f.parent.key,f.parent.entry],[extra.key,extra.entry]];
  validateRetrospectiveLinks(new Map([...parents,[result.artifacts[0].path,grouped]]));
  assert.throws(()=>validateRetrospectiveLinks(new Map([[f.parent.key,f.parent.entry],[result.artifacts[0].path,grouped]])),/binding/);
  const r=assess(new Map([...parents,[result.artifacts[0].path,grouped]]),triggerPolicy(config));
  assert.equal(r.signals.find(s=>s.type==='QA_FAILURES').actual,2);
});
test('legacy exact attempt suppresses equivalent v2 reconstruction without rewriting records',()=>{
  const old=fixture().collect().artifacts[0];
  const legacy=createRecord(config.projectId,'feedback',feedbackLinks(entry(old).record)[0]);
  const result=reconciliationFixture({prior:[{path:'.ai-context/'+legacy.key,checksum:legacy.entry.checksum,content:legacy.content}]}).reconcile();
  assert.equal(result.observations[0].status,'IMPORTED');
  assert.equal(result.coverage.missingArtifacts,1);
});

test('an attempt whose failed jobs never started is a gap, not a QA failure or a green gate',()=>{
  const unstarted={steps:[],runner_id:0,runner_name:''}, started={steps:[{name:'Run'}],runner_id:9,runner_name:'hosted'};
  const f=fixture();
  for(const job of f.jobs)Object.assign(job,job.conclusion==='failure'?unstarted:started);
  const result=f.collect();
  assert.equal(result.status,'NOT_STARTED');assert.equal(result.artifacts.length,0);
  const list=f.responses.get('actions/runs/10/attempts/1/jobs?per_page=100&page=1');
  f.jobs.push({...f.jobs[0],name:'optional',conclusion:'failure',...started});list.total_count=4;
  assert.equal(f.collect().ciStatus,'failed','a real failure of another job is not hidden');
  f.jobs.pop();list.total_count=3;
  Object.assign(f.jobs.at(-1),started);
  const mixed=f.collect();
  assert.equal(mixed.ciStatus,'failed');
  assert.deepEqual(mixed.artifacts,fixture().collect().artifacts,'the record of an attempt must not change');
  const {failed,reconcile}=reconciliationFixture({captured:false});
  for(const job of failed.jobs)if(job.conclusion==='failure')Object.assign(job,unstarted);
  const reconciled=reconcile();
  assert.equal(reconciled.observations[0].status,'NOT_STARTED');
  assert.equal(reconciled.gaps[0].reason,'NOT_STARTED');
  assert.equal(reconciled.coverage.missingArtifacts,1);
});
