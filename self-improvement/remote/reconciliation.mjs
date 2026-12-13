import { collectCiAttempt, githubApi } from './ci-feedback/index.mjs';
import { parseRecord, validateRetrospectiveLinks, json } from '../storage/project-records.mjs';
import { feedbackLinks, sharedFeedback } from '../feedback/normalize/index.mjs';
import { readCommittedRecords } from '../triggers/base.mjs';

const sha=/^[a-f0-9]{40}$/;
const maxAttempts=50, maxEnvelopeBytes=2*1024*1024;
const keyOf=(id,attempt)=>id+':'+attempt;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const relevant=r=>r.kind==='feedback'&&r.record.type==='ci'&&r.record.source==='github'&&r.record.data.ciRun;
function parentKey(r) { return 'reports/run-'+r.runId+'.json'; }
function pageList(api,path,key,page,limit) {
  const response=api(path+(path.includes('?')?'&':'?')+'per_page='+limit+'&page='+page);
  if (!Array.isArray(response[key]) || response[key].length>limit ||
      !Number.isSafeInteger(response.total_count) || response.total_count<response[key].length) throw Error('Incomplete GitHub list');
  return {items:response[key],total:response.total_count,more:response.total_count>page*limit};
}
function verifiedCapture(api,repository,branch,id,attempt) {
  const name='ai-context-feedback-'+id+'-'+attempt;
  const {items,more}=pageList(api,'actions/artifacts?name='+name,'artifacts',1,100);
  if (more) throw Error('Artifact lookup exceeds bound');
  for (const item of items) {
    if (item.name!==name || item.expired || !positive(item.workflow_run?.id)) continue;
    const run=api('actions/runs/'+item.workflow_run.id);
    if (run.id===item.workflow_run.id && run.path==='.github/workflows/ai-context-automation.yml' &&
        run.repository?.full_name===repository && run.head_repository?.full_name===repository &&
        run.head_branch===branch && ['workflow_run','workflow_dispatch'].includes(run.event) &&
        run.status==='completed' && run.conclusion==='success') return true;
  }
  return false;
}
function inventory(api,repository,config,options) {
  const workflow=encodeURIComponent(config.github.workflow.split('/').at(-1));
  const {items,total,more}=pageList(api,'actions/workflows/'+workflow+'/runs?event=pull_request'+
    (options.created?'&created='+encodeURIComponent(options.created):''),'workflow_runs',options.page,options.limit);
  const runs=items.filter(run=>run.event==='pull_request' && run.path===config.github.workflow &&
    run.repository?.full_name===repository && run.head_repository?.full_name===repository);
  if (runs.some(run=>!positive(run.id)||!positive(run.run_attempt)||!sha.test(run.head_sha??''))) throw Error('Invalid CI inventory');
  return {runs,total,more};
}
export function reconcileRecords(project,repository,records,options={},api=githubApi(repository),collect=collectCiAttempt) {
  const {config}=project;
  if (config.github?.repository!==repository) throw Error('Reconciliation repository mismatch');
  if (!config.modules?.selfImprovement || !config.storage?.project?.enabled || config.feedback?.autoSync!==true)
    return {schemaVersion:1,repository,status:'DISABLED',artifacts:[]};
  const page=options.page??1, limit=options.limit??20, created=options.created??'';
  if (!positive(page)||page>1000||!positive(limit)||limit>50||
      (created&&!/^\d{4}-\d\d-\d\d\.\.\d{4}-\d\d-\d\d$/.test(created))) throw Error('Invalid reconciliation range');
  const {runs,total,more}=inventory(api,repository,config,{page,limit,created});
  const links=sharedFeedback(records);
  const merged=links.filter(r=>relevant({kind:'feedback',record:r}) &&
    r.data.pr?.repository===repository && r.data.ciRun.workflow===config.github.workflow);
  const known=new Map(merged.map(r=>[r.id,r]));
  const byAttempt=new Set(merged.map(r=>keyOf(r.data.ciRun.id,r.data.ciRun.attempt)));
  const artifacts=new Map(), observations=[], committedCovered=new Set(merged.map(parentKey));
  const covered=new Set(committedCovered);
  const gaps=[];
  let scanned=0, deferredAttempts=0, bytes=0;
  for (const run of runs) {
    // All attempts, not the latest conclusion. A successful rerun must never hide an earlier failure.
    for(let attempt=1;attempt<=run.run_attempt;attempt++) {
      if (scanned>=maxAttempts) {deferredAttempts+=run.run_attempt-attempt+1;break;}
      scanned++;
      const identity={runId:run.id,attempt,head:run.head_sha};
      if (attempt===run.run_attempt && run.status!=='completed') {
        observations.push({...identity,status:'PENDING_CI'});continue;
      }
      let result;
      try {result=collect(project,repository,run.id,attempt,api);}
      catch {observations.push({...identity,status:'UNAVAILABLE'});gaps.push({...identity,reason:'CI_OR_PR_EVIDENCE_UNAVAILABLE'});continue;}
      if(result.head!==run.head_sha || result.runId!==run.id || result.attempt!==attempt || result.repository!==repository)
        throw Error('Reconciliation attempt identity mismatch');
      if(result.status!=='COLLECTED'){
        observations.push({...identity,status:result.status});
        if(result.status!=='IGNORED_CONCLUSION')gaps.push({...identity,pr:result.pr??null,reason:result.status});
        continue;
      }
      let captured=false, captureLookup='VERIFIED';
      try {captured=verifiedCapture(api,repository,config.github.baseBranch,run.id,attempt);}
      catch {captureLookup='UNAVAILABLE';}
      const counts={imported:0,missing:0,waitingParent:0};
      for(const artifact of result.artifacts){
        if (!artifact.path.startsWith('.ai-context/feedback/event-')) throw Error('Invalid reconciliation feedback path');
        const key=artifact.path.slice('.ai-context/'.length);
        const entry=parseRecord(config.projectId,key,artifact.content), r=entry.record;
        if(!relevant(entry)||entry.checksum!==artifact.checksum||r.data.ciRun.id!==run.id||
           r.data.ciRun.attempt!==attempt||r.data.pr.headSha!==run.head_sha||r.data.pr.repository!==repository||
           r.data.ciRun.workflow!==config.github.workflow||r.data.pr.number!==result.pr) throw Error('Invalid reconciliation feedback');
        const projected=feedbackLinks(r);
        const prior=records.get(key);
        if(prior && prior.checksum!==entry.checksum)throw Error('Immutable feedback conflict');
        if(projected.some(link=>!records.has(parentKey(link)))){
          counts.waitingParent++;continue;
        }
        validateRetrospectiveLinks(new Map([...projected.map(link=>[parentKey(link),records.get(parentKey(link))]),[key,entry]]));
        // Compare bindings against both legacy and grouped committed observations.
        for(const link of projected){
          for(const existing of links){
            if(existing.runId===link.runId&&existing.data?.pr?.reportChecksum&&
              (existing.data.pr.number!==link.data.pr.number||existing.data.pr.repository!==link.data.pr.repository))
              throw Error('Conflicting PR binding in merged storage');
          }
        }
        if(prior || projected.every(link=>known.has(link.id))){
          counts.imported++;for(const link of projected)covered.add(parentKey(link));continue;
        }
        if(!artifacts.has(key)){
          bytes+=Buffer.byteLength(artifact.content);
          if(bytes>maxEnvelopeBytes)throw Error('Reconciliation envelope exceeds limit; reduce page size');
          artifacts.set(key,artifact);
        }
        counts.missing++;for(const link of projected)covered.add(parentKey(link));
      }
      const status=counts.missing?(captured?'CAPTURED_NOT_IMPORTED':'RECOVERED_NOT_IMPORTED'):
        counts.waitingParent?'WAITING_FOR_PARENT':'IMPORTED';
      observations.push({...identity,pr:result.pr,ciStatus:result.ciStatus,status,captureLookup,...counts});
      if(counts.waitingParent)gaps.push({...identity,pr:result.pr,reason:'PARENT_NOT_MERGED'});
    }
  }
  const reports=[...records].filter(([,r])=>r.kind==='report'&&r.record.codeEvidence);
  // A legacy aggregate CI observation does not establish exact attempt coverage.
  const withoutExactCI=reports.filter(([key])=>!covered.has(key)).map(([,entry])=>({issue:entry.record.issue,runId:entry.record.runId}));
  const unmerged=[...artifacts.values()].sort((a,b)=>a.path.localeCompare(b.path));
  const pending=observations.some(item=>item.status==='PENDING_CI');
  const status=unmerged.length?'IMPORT_REQUIRED':gaps.length||withoutExactCI.length||more||deferredAttempts||pending?'INCOMPLETE':'CHECKED_WINDOW';
  return {schemaVersion:1,repository,status,window:{page,limit,created:created||null,total,more,deferredAttempts,
    nextPage:more?page+1:null},scanned,observations,gaps,coverage:{boundReports:reports.length,
      reportsWithoutExactCI:withoutExactCI.length,missingReports:withoutExactCI.slice(0,100),
      reportsWithoutCommittedExactCI:reports.filter(([key])=>!committedCovered.has(key)).length,committedExactAttempts:byAttempt.size,
      missingArtifacts:unmerged.length},artifacts:unmerged};
}
export function reconcileMerged(project,repository,commit,options={},api=githubApi(repository)){
  if(!sha.test(commit??''))throw Error('Expected exact merged commit');
  const {records}=readCommittedRecords(project.root,project.config.projectId,commit);
  return {...reconcileRecords(project,repository,records,options,api),baseCommit:commit};
}
