import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openProject } from '../config.mjs';
import { ProjectStorage } from '../storage/project-storage.mjs';
import { parseRecord } from '../storage/project-records.mjs';
import { check } from '../triggers/engine/index.mjs';
import { githubReport } from './index.mjs';

function fixture(t) {
  const temp=mkdtempSync(join(tmpdir(),'remote-report-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const root=join(temp,'repo');mkdirSync(root);
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const commit=message=>{git('add','.');git('commit','-qm',message);return git('rev-parse','HEAD');};
  git('init','-q','-b','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const repository='fixture/project';
  const config={projectId:'fixture',modules:{selfImprovement:true},
    storage:{local:{path:join(temp,'state')},project:{enabled:true,acknowledgeGitHistory:true}},
    github:{repository,baseBranch:'main',workflow:'.github/workflows/ci.yml',requiredJobs:['test']},
    selfImprovement:{triggers:{enabled:true,baseRef:'refs/heads/main',taskVolume:{minNewTasks:1}}}};
  writeFileSync(join(root,'ai-context.config.json'),JSON.stringify(config));
  writeFileSync(join(root,'AGENTS.md'),'Trusted baseline\n');
  const project=openProject(root), storage=new ProjectStorage(project);
  storage.init();const base=commit('baseline');git('checkout','-qb','feature');
  writeFileSync(join(root,'feature.mjs'),'throw Error("Never execute PR code");\n');
  const head=commit('feature');git('checkout','main');
  const request={taskId:'remote-test',base,head,startedAt:'2026-01-01T10:00:00.000Z',
    task:{category:'maintenance',complexity:'small',acceptanceCriteria:[{id:'review',description:'Inspect change'}]},
    summary:'Inspected fixture patch',status:'completed',details:{
      outcome:{criteria:[{id:'review',status:'passed',source:'agent',evidence:'Inspected fixture'}]},
      checks:[{name:'Static inspection',result:'Inspected change'}]}};
  const event={repository:{full_name:repository},action:'created',issue:{number:42,pull_request:{}},
    comment:{id:123,user:{login:'fixture-user'},created_at:'2026-01-01T11:00:00Z'}};
  const update=()=>{event.comment.body='/ai-context report\n'+JSON.stringify(request);};update();
  const pr={number:42,state:'open',draft:true,head:{sha:head,repo:{full_name:repository}},
    base:{sha:base,ref:'main',repo:{full_name:repository}}};
  let permission='write',reads=0,afterRead;
  const execute=(bin,args)=>{
    assert.equal(bin,'gh');assert.ok(!args.includes('--method'));
    const path=args.at(-1);
    if(path.endsWith('/collaborators/fixture-user/permission'))return JSON.stringify({permission});
    assert.ok(path.endsWith('/pulls/42'));
    reads++;if(afterRead)afterRead(reads);
    return JSON.stringify(pr);
  };
  return {root,project,storage,git,commit,base,head,event,request,update,pr,
    permission:value=>permission=value,afterRead:fn=>afterRead=fn,
    run:()=>githubReport(project,event,repository,execute)};
}

test('remote comment generates repeatable canonical bound evidence without checking out or executing candidate',t=>{
  const f=fixture(t);
  const result=f.run();assert.deepEqual(f.run(),result);
  assert.equal(f.git('rev-parse','HEAD'),f.base);
  const record=parseRecord('fixture',result.path.slice('.ai-context/'.length),result.content).record;
  assert.equal(record.remote.commentId,123);assert.equal(record.remote.timing,'agent-reported');
  assert.equal(record.source,'manual');assert.equal(record.usage,null);assert.equal(record.configuration.model,null);
  assert.equal(record.codeEvidence.commit,f.head);assert.equal(record.outcome.criteria[0].source,'agent');
  assert.equal(record.checks[0].result,'Agent-reported: Inspected change');
  assert.equal(check(f.project).status,'NOT_READY');
  f.git('checkout','feature');mkdirSync(join(f.root,'.ai-context/reports'),{recursive:true});
  writeFileSync(join(f.root,result.path),result.content);
  const evidence=f.commit('remote evidence');
  assert.equal(f.storage.validate({base:f.base,head:evidence,committed:true,requireBoundReport:true}).newReports,1);
  assert.equal(check(f.project).status,'NOT_READY');
  f.git('checkout','main');f.git('merge','--ff-only','feature');
  assert.equal(check(f.project).status,'READY');
  assert.equal(readFileSync(join(f.root,result.path),'utf8'),result.content);
});

test('rejects unauthorized actors, forks, non-draft, stale head/base and changes during generation',t=>{
  const f=fixture(t);f.permission('read');assert.throws(f.run,/write permission/);f.permission('write');
  f.pr.draft=false;assert.throws(f.run,/Draft PR/);f.pr.draft=true;
  f.pr.head.repo.full_name='other/fork';assert.throws(f.run,/Draft PR/);f.pr.head.repo.full_name='fixture/project';
  f.pr.head.sha=f.base;assert.throws(f.run,/Draft PR/);f.pr.head.sha=f.head;
  f.pr.base.sha=f.head;assert.throws(f.run,/Draft PR/);f.pr.base.sha=f.base;
  let count=0;f.afterRead(()=>{if(++count===2)f.pr.head.sha=f.base;});
  assert.throws(f.run,/Draft PR/);
});

test('rejects fabricated CI/user/test claims, telemetry, secrets and oversized requests',t=>{
  const f=fixture(t);
  for(const source of ['test','ci','user']){
    f.request.details.outcome.criteria[0].source=source;f.update();assert.throws(f.run,/agent-reported/);
  }
  f.request.details.outcome.criteria[0].source='agent';
  f.request.usage={total_tokens:1};f.update();assert.throws(f.run,/Invalid request fields/);delete f.request.usage;
  f.request.summary='Contact private@example.invalid';f.update();assert.throws(f.run,/Potential secret/);
  f.request.summary='x'.repeat(25000);f.update();assert.throws(f.run,/Invalid remote report request/);
});

test('rejects changed project policy and report-only retries',t=>{
  const f=fixture(t);const result=f.run();
  f.git('checkout','feature');
  mkdirSync(join(f.root,'.ai-context/reports'),{recursive:true});writeFileSync(join(f.root,result.path),result.content);
  f.request.head=f.commit('report');f.pr.head.sha=f.request.head;f.update();f.git('checkout','main');
  assert.throws(f.run,/already has a new bound report/);
  f.git('checkout','feature');writeFileSync(join(f.root,'ai-context.config.json'),JSON.stringify({...f.project.config,telemetry:{enabled:false}}));
  f.request.head=f.commit('changed config');f.pr.head.sha=f.request.head;f.update();f.git('checkout','main');
  assert.throws(f.run,/cannot change ai-context.config.json/);
});

test('CLI emits exact report envelope in the GitHub comment environment; other invocations fail closed',
  { skip: process.platform === 'win32' }, t=>{
  const f=fixture(t);
  const eventPath=join(f.root,'..','event.json'), fakeBin=join(f.root,'..','bin');
  mkdirSync(fakeBin);
  writeFileSync(eventPath,JSON.stringify(f.event));
  const responses={
    'repos/fixture/project/collaborators/fixture-user/permission':{permission:'write'},
    'repos/fixture/project/pulls/42':f.pr,
  };
  writeFileSync(join(fakeBin,'gh'),'#!/usr/bin/env node\nconst fixtures='+JSON.stringify(responses)+
    ';\nconst result=fixtures[process.argv.at(-1)]; if (!result) process.exit(1); console.log(JSON.stringify(result));\n',
    {mode:0o755});
  const cli=fileURLToPath(new URL('../../bin/ai-context.mjs',import.meta.url));
  const env={...process.env,GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'issue_comment',
    GITHUB_EVENT_PATH:eventPath,GITHUB_REPOSITORY:'fixture/project',PATH:fakeBin+delimiter+process.env.PATH};
  const run=overrides=>execFileSync(process.execPath,[cli,'remote','github'],{
    cwd:f.root,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...env,...overrides}});
  assert.deepEqual(JSON.parse(run({})),f.run());
  assert.throws(()=>run({GITHUB_EVENT_NAME:'pull_request'}),/trusted issue_comment workflow/);
  f.event.comment.body='/ai-context report\n{"secret":"invalid JSON"';
  writeFileSync(eventPath,JSON.stringify(f.event));
  assert.throws(()=>run({}),error=>error.stderr.includes('Invalid remote request JSON')&&!error.stderr.includes('secret'));
});

test('remote runner canonicalizes agent-reported intervention coverage, rejects contradictory counts and raw fields', t => {
  const f = fixture(t);
  const event = { eventId: 'a'.repeat(64), category: 'ci-failure' };
  f.request.details.outcome.interventionTracking = { coverage: 'complete', events: [event, event] };
  f.update();
  const result = f.run();
  const record = parseRecord('fixture',result.path.slice('.ai-context/'.length),result.content).record;
  assert.equal(record.outcome.humanInterventions,1);
  assert.deepEqual(record.outcome.interventionTracking,{coverage:'complete',events:[event]});
  f.request.details.outcome.humanInterventions = 0;
  f.update(); assert.throws(f.run,/count must match/);
  delete f.request.details.outcome.humanInterventions;
  f.request.details.outcome.interventionTracking = {coverage:'partial',events:[event]};
  f.update();
  const partial = f.run();
  assert.equal(parseRecord('fixture',partial.path.slice('.ai-context/'.length),partial.content).record.outcome.humanInterventions,null);
  f.request.details.outcome.interventionTracking.events[0] = {...event,message:'raw private message'};
  f.update(); assert.throws(f.run,/Invalid intervention fields/);
});
