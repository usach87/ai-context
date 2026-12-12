import test from 'node:test';
import assert from 'node:assert/strict';
import { blobSha, treeHash } from '../feedback/code-evidence.mjs';
import { createRecord, digest, parseRecord, validateRetrospectiveLinks } from '../storage/project-records.mjs';
import { assess } from '../triggers/engine.mjs';
import { triggerPolicy } from '../triggers/policy.mjs';
import { collectCiAttempt } from './ci-feedback.mjs';
import { notification } from './automation.mjs';

const repository='fixture/project', head='1'.repeat(40), newer='2'.repeat(40), code='3'.repeat(40),
  treeSha='4'.repeat(40), base='5'.repeat(40), now='2026-01-01T10:00:00.000Z';
const workflow='.github/workflows/ci.yml';
const config={projectId:'fixture',modules:{selfImprovement:true},storage:{project:{enabled:true}},
  feedback:{autoSync:true},github:{repository,baseBranch:'main',workflow,requiredJobs:['code','browser','gate']},
  selfImprovement:{triggers:{enabled:true,baseRef:'refs/remotes/origin/main',taskVolume:{minNewTasks:5},
    qaFailures:{minTasks:3},humanInterventions:{minTasks:3}}}};
const context={config};
function fixture({number=10,attempt=1,conclusion='failure',jobNames=['code','browser','gate'],
  reportPresent=true,association=[],issue='task-browser-fix'}={}) {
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
    conclusion:conclusion==='success'||name==='code'?'success':'failure'}));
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
  return {api,parent,responses,run,jobs,collect:()=>collectCiAttempt(context,repository,number,attempt,api)};
}
const entry=artifact=>parseRecord(config.projectId,artifact.path.slice('.ai-context/'.length),artifact.content);
test('historical failed head is bound to the exact report even when the current PR head changed and run has no PRs',()=>{
  const {collect,parent}=fixture();
  const result=collect();
  assert.equal(result.status,'COLLECTED');assert.equal(result.ciStatus,'failed');assert.equal(result.pr,7);
  const event=entry(result.artifacts[0]);
  assert.equal(event.record.data.pr.headSha,head);
  assert.equal(event.record.data.pr.reportChecksum,parent.entry.checksum);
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
